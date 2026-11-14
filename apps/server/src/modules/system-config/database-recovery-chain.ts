import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DATABASE_AUTO_BACKUP_INCREMENTAL_DIR } from './database-auto-backup.constants';

export interface ArchivedBinlogMetadata {
  formatVersion?: 1 | 2;
  databaseName: string;
  recoveryChainId?: string;
  baselineFile?: string;
  binlogName: string;
  copiedAt: string;
  size: number;
  sha256: string;
  signatureAlgorithm: 'HMAC-SHA256';
  signature: string;
}

export interface ArchivedBinlogEntry {
  filename: string;
  path: string;
  prefix: string;
  sequence: number;
  size: number;
  metadata?: ArchivedBinlogMetadata;
  error?: string;
}

export interface ContinuousBinlogChain {
  status: 'complete' | 'full-only' | 'broken';
  message: string;
  entries: ArchivedBinlogEntry[];
}

interface ParsedBinlogName {
  prefix: string;
  sequence: number;
}

export function parseBinlogName(value: string): ParsedBinlogName | null {
  const match = /^(.*\.)(\d{6,})$/.exec(value);
  if (!match || !/^[A-Za-z0-9._-]+$/.test(value)) return null;
  const sequence = Number(match[2]);
  return Number.isSafeInteger(sequence) ? { prefix: match[1], sequence } : null;
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function expectedBinlogSignature(metadata: ArchivedBinlogMetadata, signingKey: string): string {
  const v2 = metadata.formatVersion === 2;
  const canonical = v2
    ? [
      metadata.databaseName,
      metadata.recoveryChainId,
      metadata.baselineFile,
      metadata.binlogName,
      metadata.copiedAt,
      metadata.size,
      metadata.sha256,
    ]
    : [
      metadata.databaseName,
      metadata.binlogName,
      metadata.copiedAt,
      metadata.size,
      metadata.sha256,
    ];
  return createHmac('sha256', signingKey)
    .update(v2 ? 'hb-oms-binlog-backup-v2\0' : 'hb-oms-binlog-backup-v1\0')
    .update(JSON.stringify(canonical))
    .digest('hex');
}

function assertMetadata(
  value: unknown,
  filename: string,
  databaseName: string,
  signingKey: string,
): ArchivedBinlogMetadata {
  const item = value as Partial<ArchivedBinlogMetadata> | null;
  const v2 = item?.formatVersion === 2;
  if (
    !item || ![undefined, 1, 2].includes(item.formatVersion) ||
    item.databaseName !== databaseName || item.binlogName !== filename ||
    typeof item.copiedAt !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(item.copiedAt) ||
    typeof item.size !== 'number' || !Number.isSafeInteger(item.size) || item.size <= 0 ||
    typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256) ||
    item.signatureAlgorithm !== 'HMAC-SHA256' ||
    typeof item.signature !== 'string' || !/^[a-f0-9]{64}$/.test(item.signature) ||
    (v2 && (
      typeof item.recoveryChainId !== 'string' || !/^[a-f0-9-]{36}$/i.test(item.recoveryChainId) ||
      typeof item.baselineFile !== 'string' || !parseBinlogName(item.baselineFile)
    ))
  ) {
    throw new Error('增量日志元数据格式无效');
  }
  const metadata = item as ArchivedBinlogMetadata;
  const expected = Buffer.from(expectedBinlogSignature(metadata, signingKey), 'hex');
  const actual = Buffer.from(metadata.signature, 'hex');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new Error('增量日志签名校验失败');
  }
  return metadata;
}

/** 读取固定归档目录；错误保留在对应条目上，由恢复链决定是否必须拒绝。 */
export async function readArchivedBinlogs(
  databaseName: string,
  signingKey: string,
  verifyHash = false,
): Promise<ArchivedBinlogEntry[]> {
  const dirents = await readdir(DATABASE_AUTO_BACKUP_INCREMENTAL_DIR, { withFileTypes: true }).catch((error: any) => {
    if (error?.code === 'ENOENT') return [];
    throw error;
  });
  const entries: ArchivedBinlogEntry[] = [];
  for (const dirent of dirents) {
    if (!dirent.isFile() || dirent.name.endsWith('.json') || dirent.name.endsWith('.part')) continue;
    const parsed = parseBinlogName(dirent.name);
    if (!parsed) continue;
    const path = join(DATABASE_AUTO_BACKUP_INCREMENTAL_DIR, dirent.name);
    const entry: ArchivedBinlogEntry = {
      filename: dirent.name,
      path,
      prefix: parsed.prefix,
      sequence: parsed.sequence,
      size: 0,
    };
    try {
      const info = await stat(path);
      const metadata = assertMetadata(
        JSON.parse(await readFile(`${path}.json`, 'utf8')),
        dirent.name,
        databaseName,
        signingKey,
      );
      if (!info.isFile() || info.size !== metadata.size) throw new Error('增量日志大小与签名元数据不一致');
      if (verifyHash && await sha256File(path) !== metadata.sha256) throw new Error('增量日志 SHA-256 摘要校验失败');
      entry.size = info.size;
      entry.metadata = metadata;
    } catch (error: any) {
      entry.error = String(error?.message || error).slice(0, 200);
    }
    entries.push(entry);
  }
  return entries.sort((a, b) => a.prefix.localeCompare(b.prefix) || a.sequence - b.sequence);
}

export function continuousBinlogChain(
  baselineFile: string,
  recoveryChainId: string | undefined,
  archived: ArchivedBinlogEntry[],
): ContinuousBinlogChain {
  const baseline = parseBinlogName(baselineFile);
  if (!baseline) return { status: 'broken', message: '全量备份中的 binlog 起点无效', entries: [] };
  const relevant = archived.filter((item) => item.prefix === baseline.prefix && item.sequence >= baseline.sequence);
  if (!relevant.length) {
    return { status: 'full-only', message: '尚无可接续的已归档增量日志', entries: [] };
  }

  const entries: ArchivedBinlogEntry[] = [];
  let expected = baseline.sequence;
  for (const item of relevant) {
    const itemChainId = item.metadata?.formatVersion === 2 ? item.metadata.recoveryChainId : undefined;
    if (itemChainId !== recoveryChainId) {
      if (entries.length) break;
      if (item.sequence === expected) {
        return { status: 'broken', message: '全量与增量日志的恢复链标识不一致', entries: [] };
      }
      continue;
    }
    if (item.sequence !== expected) {
      return {
        status: 'broken',
        message: `增量日志链不连续，缺少序号 ${String(expected).padStart(6, '0')}`,
        entries,
      };
    }
    if (item.error || !item.metadata) {
      return { status: 'broken', message: `${item.filename}：${item.error || '元数据不可用'}`, entries };
    }
    if (item.metadata.formatVersion === 2 && item.metadata.baselineFile !== baselineFile) {
      return { status: 'broken', message: `${item.filename} 的全量基线不匹配`, entries };
    }
    entries.push(item);
    expected += 1;
  }
  if (!entries.length) return { status: 'full-only', message: '尚无可接续的已归档增量日志', entries: [] };
  return { status: 'complete', message: `连续增量日志 ${entries.length} 份`, entries };
}
