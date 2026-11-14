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
      lastArchived = logName;
      continue;
    }

    const tempPath = `${destinationPath}.${process.pid}.part`;
    await copyFile(sourcePath, tempPath);
    await chmod(tempPath, 0o600);
    await rename(tempPath, destinationPath);
    const copiedAt = businessDateTime(new Date());
    const sha256 = await sha256File(destinationPath);
    const metadata = state.recoveryChainId ? {
      formatVersion: 2,
      databaseName: config.databaseName,
      recoveryChainId: state.recoveryChainId,
      baselineFile,
      binlogName: logName,
      copiedAt,
      size: sourceInfo.size,
      sha256,
    } : {
      formatVersion: 1,
      databaseName: config.databaseName,
      binlogName: logName,
      copiedAt,
      size: sourceInfo.size,
      sha256,
    };
    const signature = createHmac('sha256', config.signingKey)
      .update(state.recoveryChainId ? 'hb-oms-binlog-backup-v2\0' : 'hb-oms-binlog-backup-v1\0')
      .update(state.recoveryChainId
        ? JSON.stringify([
          metadata.databaseName,
          metadata.recoveryChainId,
          metadata.baselineFile,
          metadata.binlogName,
          metadata.copiedAt,
          metadata.size,
          metadata.sha256,
        ])
        : JSON.stringify([
          metadata.databaseName,
          metadata.binlogName,
          metadata.copiedAt,
          metadata.size,
          metadata.sha256,
        ]))
      .digest('hex');
    await writeFile(`${destinationPath}.json`, JSON.stringify({
      ...metadata,
      signatureAlgorithm: 'HMAC-SHA256',
      signature,
    }), { encoding: 'utf8', mode: 0o600 });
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
  const incrementalFiles = await storedFiles(DATABASE_AUTO_BACKUP_INCREMENTAL_DIR, /^(?!.*\.json$)(?!.*\.part$).+$/);
  for (const file of incrementalFiles) {
    if (file.mtimeMs >= cutoff) continue;
    await Promise.all([rm(file.path, { force: true }), rm(`${file.path}.json`, { force: true })]);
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
