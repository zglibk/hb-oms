import { spawn } from 'node:child_process';
import { createGzip } from 'node:zlib';
import { createWriteStream } from 'node:fs';
import {
  chmod,
  mkdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { businessDateTime } from '../../common/utils/date-range.util';
import { inspectGzipSqlDump, writeSignedBackupPackage } from './database-backup-format';
import { DATABASE_AUTO_BACKUP_LOCK_DIR } from './database-auto-backup.constants';

export interface FullBackupOptions {
  databaseName: string;
  signingKey: string;
  credentialPath: string;
  outputDir: string;
  mysqldumpPath?: string;
  includeSourceData?: boolean;
  recoveryChainId?: string;
}

export interface FullBackupResult {
  filename: string;
  filePath: string;
  size: number;
  backupStartedAt: string;
  backupCompletedAt: string;
  binlogFile?: string;
  binlogPosition?: number;
  recoveryChainId?: string;
}

/**
 * mysqldump 的原生 `-- Dump completed on ...` 属于注释输出，可能被客户端选项关闭。
 * 只有子进程成功退出且 stdout 已完整读完后才追加 OMS 完成标记，作为流式转储的确定性尾哨兵。
 */
function appendManagedCompletionMarker(exited: Promise<void>): Transform {
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      callback(null, chunk);
    },
    flush(callback) {
      void exited.then(
        () => callback(null, Buffer.from(
          `\n-- HB OMS mysqldump completed on ${businessDateTime(new Date())}\n`,
          'utf8',
        )),
        (error) => callback(error as Error),
      );
    },
  });
}

/**
 * 跨 Nest 手工备份与 systemd 自动备份共用的目录锁。目录创建在同一文件系统中，
 * mkdir 原子性保证两个进程不会同时跑 mysqldump；异常退出留下的锁超过六小时可自愈。
 */
export async function acquireDatabaseBackupLock(owner: string): Promise<() => Promise<void>> {
  const lockDir = process.platform === 'linux'
    ? DATABASE_AUTO_BACKUP_LOCK_DIR
    : join(tmpdir(), 'hb-oms-database-backup.lock');
  const acquire = async () => {
    await mkdir(lockDir, { mode: 0o700 });
    await writeFile(
      join(lockDir, 'owner.json'),
      JSON.stringify({ owner, pid: process.pid, startedAt: businessDateTime(new Date()) }),
      { encoding: 'utf8', mode: 0o600 },
    );
  };

  try {
    await acquire();
  } catch (error: any) {
    if (error?.code !== 'EEXIST') throw error;
    const info = await stat(lockDir).catch(() => null);
    if (!info || Date.now() - info.mtimeMs <= 6 * 60 * 60 * 1000) {
      throw new Error('已有数据库备份任务正在执行');
    }
    await rm(lockDir, { recursive: true, force: true });
    await acquire();
  }

  return () => rm(lockDir, { recursive: true, force: true });
}

/** 流式生成可由现有灾备还原入口直接校验的签名全量备份包。 */
export async function createSignedFullBackup(options: FullBackupOptions): Promise<FullBackupResult> {
  await mkdir(options.outputDir, { recursive: true, mode: 0o700 });
  await chmod(options.outputDir, 0o700);
  const backupStartedAt = businessDateTime(new Date());
  const stamp = backupStartedAt.replace(/[-: ]/g, '');
  const filename = `${options.databaseName}_full_${stamp}.hbomsbak`;
  const unique = `${process.pid}-${Date.now()}`;
  const dumpPartPath = join(options.outputDir, `.database-${unique}.sql.gz.part`);
  const dumpPath = join(options.outputDir, `.database-${unique}.sql.gz`);
  const packagePartPath = join(options.outputDir, `.${filename}.${unique}.part`);
  const filePath = join(options.outputDir, filename);

  try {
    const args = [
      `--defaults-extra-file=${options.credentialPath}`,
      '--single-transaction',
      '--quick',
      '--routines',
      '--triggers',
      '--events',
      '--hex-blob',
      '--no-tablespaces',
      '--set-gtid-purged=OFF',
      '--default-character-set=utf8mb4',
      // 显式覆盖服务器 mysqldump 选项文件中的 skip-comments / skip-dump-date。
      '--comments',
      '--dump-date',
      ...(options.includeSourceData ? ['--source-data=2'] : []),
      '--add-drop-database',
      '--databases',
      options.databaseName,
    ];
    const child = spawn(options.mysqldumpPath || 'mysqldump', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-16_000);
    });
    const exited = new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(stderr.trim() || `mysqldump 退出码 ${code}`));
      });
    });
    try {
      await Promise.all([
        pipeline(
          child.stdout!,
          appendManagedCompletionMarker(exited),
          createGzip({ level: 6 }),
          createWriteStream(dumpPartPath, { mode: 0o600 }),
        ),
        exited,
      ]);
    } catch (error) {
      child.kill('SIGTERM');
      throw error;
    }
    await rename(dumpPartPath, dumpPath);
    const backupCompletedAt = businessDateTime(new Date());
    const dumpInspection = await inspectGzipSqlDump(dumpPath, options.databaseName);
    if (options.includeSourceData && (!dumpInspection.binlogFile || !dumpInspection.binlogPosition)) {
      throw new Error('自动全量备份缺少可验证的 binlog 起始坐标');
    }
    if (options.includeSourceData && !/^[a-f0-9-]{36}$/i.test(options.recoveryChainId || '')) {
      throw new Error('自动全量备份缺少有效的恢复链标识');
    }
    await writeSignedBackupPackage(
      dumpPath,
      packagePartPath,
      {
        formatVersion: 2,
        system: 'hb-oms',
        databaseName: options.databaseName,
        timezone: 'Asia/Shanghai',
        backupStartedAt,
        backupCompletedAt,
        backupKind: options.includeSourceData ? 'automatic' : 'manual',
        ...(options.includeSourceData ? {
          binlogFile: dumpInspection.binlogFile,
          binlogPosition: dumpInspection.binlogPosition,
          recoveryChainId: options.recoveryChainId,
        } : {}),
      },
      options.signingKey,
    );
    await rename(packagePartPath, filePath);
    const info = await stat(filePath);
    if (info.size <= 0) throw new Error('备份文件为空');
    return {
      filename: basename(filename),
      filePath,
      size: info.size,
      backupStartedAt,
      backupCompletedAt,
      binlogFile: dumpInspection.binlogFile,
      binlogPosition: dumpInspection.binlogPosition,
      recoveryChainId: options.recoveryChainId,
    };
  } finally {
    await Promise.all([
      rm(dumpPartPath, { force: true }),
      rm(dumpPath, { force: true }),
      rm(packagePartPath, { force: true }),
    ]);
  }
}
