import { execFile } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { businessDateTime } from '../../common/utils/date-range.util';
import {
  DATABASE_AUTO_BACKUP_CONFIG_PATH,
  DATABASE_AUTO_BACKUP_CREDENTIAL_PATH,
  DATABASE_AUTO_BACKUP_FULL_DIR,
  DATABASE_AUTO_BACKUP_INCREMENTAL_DIR,
  DATABASE_AUTO_BACKUP_MARKER,
  DATABASE_AUTO_BACKUP_MIN_FULL_FILES,
  DATABASE_AUTO_BACKUP_STATE_PATH,
  type DatabaseAutoBackupConfigFile,
  type DatabaseAutoBackupStateFile,
} from './database-auto-backup.constants';
import { DATABASE_RESTORE_MAINTENANCE_PATH } from './database-restore.constants';
import { acquireDatabaseBackupLock, createSignedFullBackup } from './database-full-backup';
import { readAndVerifySignedBackupManifest } from './database-backup-format';
import { parseBinlogName } from './database-recovery-chain';

const execFileAsync = promisify(execFile);

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

async function readState(): Promise<DatabaseAutoBackupStateFile> {
  try {
    return await readJson<DatabaseAutoBackupStateFile>(DATABASE_AUTO_BACKUP_STATE_PATH);
  } catch (error: any) {
    if (error?.code === 'ENOENT') return {};
    throw error;
  }
}

async function writeState(state: DatabaseAutoBackupStateFile): Promise<void> {
  await mkdir(dirname(DATABASE_AUTO_BACKUP_STATE_PATH), { recursive: true, mode: 0o700 });
  const temp = `${DATABASE_AUTO_BACKUP_STATE_PATH}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
  await rename(temp, DATABASE_AUTO_BACKUP_STATE_PATH);
}

async function mysqlQuery(config: DatabaseAutoBackupConfigFile, sql: string): Promise<string> {
  const { stdout } = await execFileAsync(config.mysqlPath, [
    `--defaults-extra-file=${DATABASE_AUTO_BACKUP_CREDENTIAL_PATH}`,
    '--batch',
    '--raw',
    '--skip-column-names',
    '--execute',
    sql,
  ], { timeout: 120_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  return String(stdout || '').trim();
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function safeErrorText(error: unknown): string {
  return String((error as { message?: string })?.message || error)
    .replace(/--defaults-extra-file=\S+/gi, '--defaults-extra-file=[已隐藏]')
    .replace(/\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+/g, '[服务器路径]')
    .slice(0, 500);
}

/**
 * 为 dataPath 上的日志内容生成签名元数据，原子写到 metadataPath。
 * 签名口径必须与 database-recovery-chain.ts 的 expectedBinlogSignature 保持一致。
 */
async function writeBinlogMetadata(
  config: DatabaseAutoBackupConfigFile,
  state: DatabaseAutoBackupStateFile,
  baselineFile: string,
  logName: string,
  dataPath: string,
  metadataPath: string,
  /** 该日志覆盖到的时间；恢复按它选取日志，补写元数据时必须用日志关闭时间而不是当前时间。 */
  coveredAt: Date,
): Promise<void> {
  const { size } = await stat(dataPath);
  const copiedAt = businessDateTime(coveredAt);
  const sha256 = await sha256File(dataPath);
  const v2 = Boolean(state.recoveryChainId);
  const metadata = v2 ? {
    formatVersion: 2,
    databaseName: config.databaseName,
    recoveryChainId: state.recoveryChainId,
    baselineFile,
    binlogName: logName,
    copiedAt,
    size,
    sha256,
  } : {
    formatVersion: 1,
    databaseName: config.databaseName,
    binlogName: logName,
    copiedAt,
    size,
    sha256,
  };
  const canonical = v2
    ? [config.databaseName, state.recoveryChainId, baselineFile, logName, copiedAt, size, sha256]
    : [config.databaseName, logName, copiedAt, size, sha256];
  const signature = createHmac('sha256', config.signingKey)
    .update(v2 ? 'hb-oms-binlog-backup-v2\0' : 'hb-oms-binlog-backup-v1\0')
    .update(JSON.stringify(canonical))
    .digest('hex');
  // .part 后缀：增量扫描会跳过它，残留时由 cleanupAndMeasure 的过期 .part 清理回收。
  const temp = `${metadataPath}.${process.pid}.part`;
  await writeFile(temp, JSON.stringify({
    ...metadata,
    signatureAlgorithm: 'HMAC-SHA256',
    signature,
  }), { encoding: 'utf8', mode: 0o600 });
  await rename(temp, metadataPath);
}

async function archiveClosedBinaryLogs(
  config: DatabaseAutoBackupConfigFile,
  state: DatabaseAutoBackupStateFile,
  baselineFile: string,
): Promise<DatabaseAutoBackupStateFile> {
  const variables = (await mysqlQuery(config, 'SELECT @@GLOBAL.log_bin, @@GLOBAL.log_bin_basename;'))
    .split(/\r?\n/)[0]?.split('\t') ?? [];
  if (variables[0] !== '1' || !variables[1]) {
    throw new Error('MySQL 二进制日志尚未启用，无法执行增量日志备份');
  }
  const binlogBase = variables[1];
  const sourceDir = dirname(binlogBase);
  await mkdir(DATABASE_AUTO_BACKUP_INCREMENTAL_DIR, { recursive: true, mode: 0o700 });
  await chmod(DATABASE_AUTO_BACKUP_INCREMENTAL_DIR, 0o700);

  // 先轮转日志，只归档已经关闭的文件；最后一项是当前仍在写入的活动日志，绝不复制。
  const rows = (await mysqlQuery(config, 'FLUSH BINARY LOGS; SHOW BINARY LOGS;'))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split('\t'))
    .filter((parts) => parts.length >= 2 && /^[A-Za-z0-9._-]+$/.test(parts[0]));
  if (rows.length < 2) throw new Error('MySQL 未返回可归档的已关闭二进制日志');

  let lastArchived = '';
  for (const [logName] of rows.slice(0, -1).filter(([name]) => name >= baselineFile)) {
    const sourcePath = resolve(sourceDir, logName);
    if (dirname(sourcePath) !== resolve(sourceDir)) throw new Error('MySQL 二进制日志文件名越界');
    const sourceInfo = await stat(sourcePath);
    if (!sourceInfo.isFile() || sourceInfo.size <= 0) continue;
    const destinationPath = join(DATABASE_AUTO_BACKUP_INCREMENTAL_DIR, logName);
    const existing = await stat(destinationPath).catch((error: any) => {
      if (error?.code === 'ENOENT') return null;
      throw error;
    });
    if (existing) {
      if (existing.size !== sourceInfo.size) throw new Error(`已归档日志 ${logName} 大小与源文件不一致`);
      // 修复旧版写入顺序留下的「有日志、无元数据」：否则恢复链会一直断在这里，直到下一次全量。
      const hasMetadata = await stat(`${destinationPath}.json`).then(() => true).catch((error: any) => {
        if (error?.code === 'ENOENT') return false;
        throw error;
      });
      if (!hasMetadata) {
        await writeBinlogMetadata(
          config, state, baselineFile, logName, destinationPath, `${destinationPath}.json`, sourceInfo.mtime,
        );
      }
      lastArchived = logName;
      continue;
    }

    // 顺序是关键：先在 .part 上算摘要并写好元数据，最后才 rename 成正式文件名。
    // 中途被杀时只会留下 .part 与孤立 .json（下一轮重新复制并覆盖），不会出现缺元数据的正式日志。
    const tempPath = `${destinationPath}.${process.pid}.part`;
    await copyFile(sourcePath, tempPath);
    await chmod(tempPath, 0o600);
    const tempInfo = await stat(tempPath);
    if (tempInfo.size !== sourceInfo.size) throw new Error(`复制日志 ${logName} 时大小发生变化`);
    await writeBinlogMetadata(
      config, state, baselineFile, logName, tempPath, `${destinationPath}.json`, new Date(),
    );
    await rename(tempPath, destinationPath);
    lastArchived = logName;
  }

  if (!lastArchived) return state;
  return {
    ...state,
    lastIncrementalBackupAt: businessDateTime(new Date()),
    lastIncrementalFilename: lastArchived,
  };
}

interface StoredFile { path: string; name: string; mtimeMs: number; size: number }

async function storedFiles(dir: string, pattern: RegExp): Promise<StoredFile[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error: any) => {
    if (error?.code === 'ENOENT') return [];
    throw error;
  });
  const files: StoredFile[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !pattern.test(entry.name)) continue;
    const path = join(dir, entry.name);
    const info = await stat(path);
    files.push({ path, name: entry.name, mtimeMs: info.mtimeMs, size: info.size });
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/**
 * 仍保留在磁盘上的全量备份各自的 binlog 起点。起点及其之后的同前缀日志是这些全量做时间点恢复
 * 的必需品，清理时不得删除。签名校验失败的全量不会作为恢复点暴露，也就不需要保护。
 */
async function retainedBaselines(
  config: DatabaseAutoBackupConfigFile,
  state: DatabaseAutoBackupStateFile,
): Promise<Array<{ prefix: string; sequence: number }>> {
  const names = new Set<string>();
  // V1 全量的起点只登记在状态文件里；当前链的起点也以此为准。
  if (state.binlogBaselineFile) names.add(state.binlogBaselineFile);
  for (const file of await storedFiles(DATABASE_AUTO_BACKUP_FULL_DIR, /\.hbomsbak$/)) {
    try {
      const manifest = await readAndVerifySignedBackupManifest(file.path, config.signingKey, config.databaseName);
      if (manifest.formatVersion === 2 && manifest.backupKind === 'automatic' && manifest.binlogFile) {
        names.add(manifest.binlogFile);
      }
    } catch {
      // 无法验证的全量不可用于恢复，跳过即可。
    }
  }
  return [...names].map(parseBinlogName).filter((item): item is NonNullable<typeof item> => Boolean(item));
}

async function cleanupAndMeasure(
  config: DatabaseAutoBackupConfigFile,
  state: DatabaseAutoBackupStateFile,
): Promise<DatabaseAutoBackupStateFile> {
  const cutoff = Date.now() - config.retentionHours * 60 * 60 * 1000;
  const stalePartialCutoff = Date.now() - 6 * 60 * 60 * 1000;
  for (const file of await storedFiles(DATABASE_AUTO_BACKUP_FULL_DIR, /^\./)) {
    if (file.mtimeMs < stalePartialCutoff) await rm(file.path, { force: true });
  }
  for (const file of await storedFiles(DATABASE_AUTO_BACKUP_INCREMENTAL_DIR, /\.part$/)) {
    if (file.mtimeMs < stalePartialCutoff) await rm(file.path, { force: true });
  }
  const fullFiles = await storedFiles(DATABASE_AUTO_BACKUP_FULL_DIR, /\.hbomsbak$/);
  for (const [index, file] of fullFiles.entries()) {
    if (index >= DATABASE_AUTO_BACKUP_MIN_FULL_FILES && file.mtimeMs < cutoff) {
      await rm(file.path, { force: true });
    }
  }
  // 增量日志按「是否仍被保留的全量依赖」清理，而不是只看文件时间：每日全量连续失败超过保留期时，
  // 纯按时间删会把最近那份全量的接续日志删掉，使它只能恢复到全量时刻。
  const protectedFrom = await retainedBaselines(config, state);
  const incrementalFiles = await storedFiles(DATABASE_AUTO_BACKUP_INCREMENTAL_DIR, /^(?!.*\.json$)(?!.*\.part$).+$/);
  for (const file of incrementalFiles) {
    if (file.mtimeMs >= cutoff) continue;
    const parsed = parseBinlogName(file.name);
    const needed = parsed && protectedFrom.some(
      (baseline) => baseline.prefix === parsed.prefix && parsed.sequence >= baseline.sequence,
    );
    if (needed) continue;
    await Promise.all([rm(file.path, { force: true }), rm(`${file.path}.json`, { force: true })]);
  }
  // 孤立元数据（对应日志已不存在，如复制中途被杀留下的 .json）一并回收。
  for (const file of await storedFiles(DATABASE_AUTO_BACKUP_INCREMENTAL_DIR, /\.json$/)) {
    if (file.mtimeMs >= stalePartialCutoff) continue;
    const dataExists = await stat(file.path.slice(0, -'.json'.length)).then(() => true).catch(() => false);
    if (!dataExists) await rm(file.path, { force: true });
  }

  const keptFull = await storedFiles(DATABASE_AUTO_BACKUP_FULL_DIR, /\.hbomsbak$/);
  const keptIncremental = await storedFiles(DATABASE_AUTO_BACKUP_INCREMENTAL_DIR, /^(?!.*\.json$)(?!.*\.part$).+$/);
  return {
    ...state,
    lastCleanupAt: businessDateTime(new Date()),
    fullBackupCount: keptFull.length,
    incrementalBackupCount: keptIncremental.length,
    storageBytes: [...keptFull, ...keptIncremental].reduce((sum, file) => sum + file.size, 0),
  };
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (!['full', 'incremental', 'cleanup'].includes(mode)) throw new Error('自动备份任务类型无效');
  const config = await readJson<DatabaseAutoBackupConfigFile>(DATABASE_AUTO_BACKUP_CONFIG_PATH);
  if (
    config.managedBy !== DATABASE_AUTO_BACKUP_MARKER || config.version !== 1 ||
    !/^[A-Za-z0-9_$-]+$/.test(config.databaseName) || config.retentionHours < 1
  ) {
    throw new Error('自动备份配置无效');
  }
  if (await stat(DATABASE_RESTORE_MAINTENANCE_PATH).then(() => true).catch(() => false)) return;

  let state = await readState();
  let release: (() => Promise<void>) | undefined;
  try {
    release = await acquireDatabaseBackupLock(`automatic-${mode}`);
  } catch (error: any) {
    // 手动下载或另一类定时备份正在运行时，本轮正常让位，避免并发占用磁盘与内存。
    if (String(error?.message || error).includes('已有数据库备份任务')) return;
    throw error;
  }
  try {
    if (mode === 'full') {
      const recoveryChainId = randomUUID();
      const result = await createSignedFullBackup({
        databaseName: config.databaseName,
        signingKey: config.signingKey,
        credentialPath: DATABASE_AUTO_BACKUP_CREDENTIAL_PATH,
        outputDir: DATABASE_AUTO_BACKUP_FULL_DIR,
        mysqldumpPath: config.mysqldumpPath,
        includeSourceData: true,
        recoveryChainId,
      });
      const baselineFile = result.binlogFile;
      if (!baselineFile || !result.binlogPosition) throw new Error('自动全量备份未生成恢复链起点');
      state = {
        ...state,
        binlogBaselineFile: baselineFile,
        recoveryChainId,
        lastFullBackupAt: result.backupCompletedAt,
        lastFullFilename: result.filename,
        lastError: undefined,
        lastErrorAt: undefined,
        lastErrorType: undefined,
      };
      // 全量包一旦生成即先成为事实基线；即便紧随其后的日志轮转失败，也不能让旧 V1 全量误接新链。
      await writeState(state);
      state = await archiveClosedBinaryLogs(config, state, baselineFile);
    } else if (mode === 'incremental') {
      // 没有成功全量时不存在可恢复的增量基线；等待首次全量完成，避免复制无用历史日志。
      if (state.binlogBaselineFile) {
        state = await archiveClosedBinaryLogs(config, state, state.binlogBaselineFile);
      }
      if (state.lastErrorType === 'incremental') {
        state = { ...state, lastError: undefined, lastErrorAt: undefined, lastErrorType: undefined };
      }
    }
    state = await cleanupAndMeasure(config, state);
    await writeState(state);
  } catch (error: any) {
    state = await cleanupAndMeasure(config, {
      ...state,
      lastErrorAt: businessDateTime(new Date()),
      lastError: safeErrorText(error),
      lastErrorType: mode as 'full' | 'incremental' | 'cleanup',
    }).catch(() => ({
      ...state,
      lastErrorAt: businessDateTime(new Date()),
      lastError: safeErrorText(error),
      lastErrorType: mode as 'full' | 'incremental' | 'cleanup',
    }));
    await writeState(state);
    throw error;
  } finally {
    await release?.();
  }
}

void main().catch((error) => {
  process.stderr.write(`${String(error?.stack || error)}\n`);
  process.exitCode = 1;
});
