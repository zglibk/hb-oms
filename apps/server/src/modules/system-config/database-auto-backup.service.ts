import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { Response } from 'express';
import type { UpdateDatabaseAutoBackupDto } from './dto/database-ops.dto';
import { DatabaseOpsService, type DatabaseOpsItemStatus } from './database-ops.service';
import { DATABASE_RESTORE_MAINTENANCE_PATH } from './database-restore.constants';
import {
  DATABASE_AUTO_BACKUP_CONFIG_PATH,
  DATABASE_AUTO_BACKUP_CREDENTIAL_PATH,
  DATABASE_AUTO_BACKUP_FULL_SERVICE,
  DATABASE_AUTO_BACKUP_FULL_DIR,
  DATABASE_AUTO_BACKUP_FULL_SERVICE_PATH,
  DATABASE_AUTO_BACKUP_FULL_TIMER,
  DATABASE_AUTO_BACKUP_FULL_TIMER_PATH,
  DATABASE_AUTO_BACKUP_INCREMENTAL_SERVICE,
  DATABASE_AUTO_BACKUP_INCREMENTAL_SERVICE_PATH,
  DATABASE_AUTO_BACKUP_INCREMENTAL_TIMER,
  DATABASE_AUTO_BACKUP_INCREMENTAL_TIMER_PATH,
  DATABASE_AUTO_BACKUP_MARKER,
  DATABASE_AUTO_BACKUP_MYSQL_PATH,
  DATABASE_AUTO_BACKUP_RETENTION_HOURS,
  DATABASE_AUTO_BACKUP_ROOT,
  DATABASE_AUTO_BACKUP_STATE_PATH,
  type DatabaseAutoBackupConfigFile,
  type DatabaseAutoBackupStateFile,
} from './database-auto-backup.constants';

const execFileAsync = promisify(execFile);

export interface DatabaseAutoBackupStatus extends DatabaseOpsItemStatus {
  supported: boolean;
  enabled: boolean;
  fullBackupTime: string;
  incrementalIntervalMinutes: number;
  retentionHours: number;
  binaryLogEnabled: boolean;
  fullTimerActive: boolean;
  incrementalTimerActive: boolean;
  nextFullRun: string;
  nextIncrementalRun: string;
  lastFullBackupAt: string;
  lastFullFilename: string;
  lastIncrementalBackupAt: string;
  lastIncrementalFilename: string;
  lastErrorAt: string;
  lastError: string;
  fullBackupCount: number;
  incrementalBackupCount: number;
  storageBytes: number;
}

@Injectable()
export class DatabaseAutoBackupService {
  constructor(
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
    private readonly databaseOps: DatabaseOpsService,
  ) {}

  private canManageSystem(): boolean {
    return process.platform === 'linux' && (typeof process.getuid !== 'function' || process.getuid() === 0);
  }

  private safeErrorText(error: any): string {
    return String(error?.stderr || error?.message || error)
      .replace(/--defaults-extra-file=\S+/gi, '--defaults-extra-file=[已隐藏]')
      .replace(/\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+/g, '[服务器路径]')
      .slice(0, 300);
  }

  private async run(command: string, args: string[], timeout = 30_000): Promise<string> {
    const { stdout } = await execFileAsync(command, args, {
      timeout,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    return String(stdout || '').trim();
  }

  private async findCommand(command: string): Promise<string> {
    const path = await this.run('which', [command], 8_000).catch(() => '');
    if (!path.startsWith('/')) throw new BadRequestException(`服务器未安装 ${command}，无法启用自动备份`);
    return path;
  }

  private async readText(path: string): Promise<string> {
    try {
      return await readFile(path, 'utf8');
    } catch (error: any) {
      if (error?.code === 'ENOENT') return '';
      throw error;
    }
  }

  private async fileExists(path: string): Promise<boolean> {
    return stat(path).then(() => true).catch((error: any) => {
      if (error?.code === 'ENOENT') return false;
      throw error;
    });
  }

  private async managedFileApplied(path: string): Promise<boolean> {
    return (await this.readText(path)).includes(DATABASE_AUTO_BACKUP_MARKER);
  }

  private async assertManagedOrMissing(paths: string[], label: string): Promise<void> {
    for (const path of paths) {
      if (!(await this.fileExists(path))) continue;
      if (!(await this.managedFileApplied(path))) {
        throw new ConflictException(`检测到同名的非 OMS 托管${label}，为避免覆盖或误删已拒绝操作`);
      }
    }
  }

  private async writeManagedFile(path: string, content: string, mode: number): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    const temp = `${path}.hb-oms-${process.pid}.tmp`;
    await writeFile(temp, content, { encoding: 'utf8', mode });
    await chmod(temp, mode);
    await rename(temp, path);
  }

  private async readConfig(): Promise<DatabaseAutoBackupConfigFile | null> {
    const text = await this.readText(DATABASE_AUTO_BACKUP_CONFIG_PATH);
    if (!text) return null;
    try {
      const value = JSON.parse(text) as DatabaseAutoBackupConfigFile;
      return value.managedBy === DATABASE_AUTO_BACKUP_MARKER && value.version === 1 ? value : null;
    } catch {
      return null;
    }
  }

  private async readState(): Promise<DatabaseAutoBackupStateFile> {
    const text = await this.readText(DATABASE_AUTO_BACKUP_STATE_PATH);
    if (!text) return {};
    try { return JSON.parse(text) as DatabaseAutoBackupStateFile; } catch { return {}; }
  }

  private async timerActive(timer: string): Promise<boolean> {
    return (await this.run('systemctl', ['is-active', timer]).catch(() => '')) === 'active';
  }

  private async timerEnabled(timer: string): Promise<boolean> {
    return (await this.run('systemctl', ['is-enabled', timer]).catch(() => '')) === 'enabled';
  }

  private async nextTimerRun(timer: string): Promise<string> {
    const output = await this.run('systemctl', [
      'list-timers', timer, '--all', '--no-pager', '--output=json',
    ]).catch(() => '');
    if (!output) return '';
    try {
      const rows = JSON.parse(output) as Array<{ unit?: string; next?: number | string | null }>;
      const row = rows.find((item) => item.unit === timer) ?? rows[0];
      const nextMicros = Number(row?.next ?? 0);
      if (!Number.isFinite(nextMicros) || nextMicros <= 0) return '';
      const next = new Date(Math.floor(nextMicros / 1000));
      return Number.isNaN(next.getTime()) ? '' : next.toISOString();
    } catch {
      return '';
    }
  }

  private async binaryLogStatus(): Promise<{ enabled: boolean; serverId: number; basename: string }> {
    try {
      const rows = await this.dataSource.query(
        'SELECT @@GLOBAL.log_bin AS enabled, @@GLOBAL.server_id AS serverId, @@GLOBAL.log_bin_basename AS basename',
      );
      return {
        enabled: Number(rows?.[0]?.enabled ?? 0) === 1,
        serverId: Number(rows?.[0]?.serverId ?? 0),
        basename: String(rows?.[0]?.basename ?? ''),
      };
    } catch {
      return { enabled: false, serverId: 0, basename: '' };
    }
  }

  private async assertBackupPrivileges(): Promise<void> {
    const rows = await this.dataSource.query('SHOW GRANTS');
    const grants = rows
      .flatMap((row: Record<string, unknown>) => Object.values(row))
      .map(String)
      .join('\n')
      .toUpperCase();
    const allGlobal = grants.includes('ALL PRIVILEGES ON *.*');
    const hasReload = allGlobal || /\bRELOAD\b/.test(grants);
    const hasReplicationClient = allGlobal || /\bREPLICATION CLIENT\b/.test(grants);
    if (!hasReload || !hasReplicationClient) {
      throw new BadRequestException(
        '当前数据库账号缺少自动增量备份所需的 RELOAD / REPLICATION CLIENT 权限，已拒绝启用',
      );
    }
  }

  async getStatus(): Promise<DatabaseAutoBackupStatus> {
    const supported = this.canManageSystem();
    const config = await this.readConfig();
    const state = await this.readState();
    const defaults = {
      fullBackupTime: config?.fullBackupTime || '06:00',
      incrementalIntervalMinutes: config?.incrementalIntervalMinutes || 30,
      retentionHours: config?.retentionHours || DATABASE_AUTO_BACKUP_RETENTION_HOURS,
    };
    if (!supported) {
      return {
        applied: false,
        healthy: false,
        supported: false,
        enabled: false,
        summary: '自动备份需要 Linux/systemd 且服务进程具备系统管理权限',
        details: ['当前环境只可使用手动备份到本机'],
        ...defaults,
        binaryLogEnabled: false,
        fullTimerActive: false,
        incrementalTimerActive: false,
        nextFullRun: '', nextIncrementalRun: '',
        lastFullBackupAt: '', lastFullFilename: '',
        lastIncrementalBackupAt: '', lastIncrementalFilename: '',
        lastErrorAt: '', lastError: '',
        fullBackupCount: 0, incrementalBackupCount: 0, storageBytes: 0,
      };
    }

    const managedPaths = [
      DATABASE_AUTO_BACKUP_CONFIG_PATH,
      DATABASE_AUTO_BACKUP_CREDENTIAL_PATH,
      DATABASE_AUTO_BACKUP_MYSQL_PATH,
      DATABASE_AUTO_BACKUP_FULL_SERVICE_PATH,
      DATABASE_AUTO_BACKUP_FULL_TIMER_PATH,
      DATABASE_AUTO_BACKUP_INCREMENTAL_SERVICE_PATH,
      DATABASE_AUTO_BACKUP_INCREMENTAL_TIMER_PATH,
    ];
    const appliedFlags = await Promise.all(managedPaths.map((path) => this.managedFileApplied(path)));
    const applied = appliedFlags.some(Boolean);
    const complete = appliedFlags.every(Boolean);
    const [fullActive, incrementalActive, fullEnabled, incrementalEnabled, binlog] = await Promise.all([
      this.timerActive(DATABASE_AUTO_BACKUP_FULL_TIMER),
      this.timerActive(DATABASE_AUTO_BACKUP_INCREMENTAL_TIMER),
      this.timerEnabled(DATABASE_AUTO_BACKUP_FULL_TIMER),
      this.timerEnabled(DATABASE_AUTO_BACKUP_INCREMENTAL_TIMER),
      this.binaryLogStatus(),
    ]);
    const healthy = complete && fullActive && incrementalActive
      && fullEnabled && incrementalEnabled && binlog.enabled && !state.lastError;
    const details = [
      `每日 ${defaults.fullBackupTime} 生成签名全量备份；每 ${defaults.incrementalIntervalMinutes} 分钟轮转并归档 binlog`,
      `服务器固定保留约 ${defaults.retentionHours} 小时，且至少保留最近 2 份成功全量备份`,
      `当前服务器备份：全量 ${state.fullBackupCount ?? 0} 份，增量日志 ${state.incrementalBackupCount ?? 0} 份`,
    ];
    if (state.lastError) details.push(`最近异常（${state.lastErrorAt || '时间未知'}）：${state.lastError}`);

    return {
      applied,
      healthy,
      supported: true,
      enabled: complete,
      summary: healthy
        ? '每日全量与增量日志自动备份运行中'
        : applied ? (binlog.enabled ? '自动备份配置不完整或定时器未运行' : '自动备份已配置，等待 MySQL 重启启用二进制日志')
          : '尚未启用自动备份到服务器',
      details,
      ...defaults,
      binaryLogEnabled: binlog.enabled,
      fullTimerActive: fullActive,
      incrementalTimerActive: incrementalActive,
      nextFullRun: complete ? await this.nextTimerRun(DATABASE_AUTO_BACKUP_FULL_TIMER) : '',
      nextIncrementalRun: complete ? await this.nextTimerRun(DATABASE_AUTO_BACKUP_INCREMENTAL_TIMER) : '',
      lastFullBackupAt: state.lastFullBackupAt || '',
      lastFullFilename: state.lastFullFilename || '',
      lastIncrementalBackupAt: state.lastIncrementalBackupAt || '',
      lastIncrementalFilename: state.lastIncrementalFilename || '',
      lastErrorAt: state.lastErrorAt || '',
      lastError: state.lastError || '',
      fullBackupCount: state.fullBackupCount ?? 0,
      incrementalBackupCount: state.incrementalBackupCount ?? 0,
      storageBytes: state.storageBytes ?? 0,
    };
  }

  private mysqlConfigContent(managesBinaryLog: boolean, managedServerId: number | null): string {
    const lines = [
      `# ${DATABASE_AUTO_BACKUP_MARKER}`,
      '[mysqld]',
      `binlog_expire_logs_seconds=${DATABASE_AUTO_BACKUP_RETENTION_HOURS * 60 * 60}`,
      'max_binlog_size=100M',
    ];
    if (managesBinaryLog) {
      if (managedServerId) lines.push(`server-id=${managedServerId}`);
      lines.push('log-bin=hb-oms-binlog', 'binlog-format=ROW', 'binlog-row-image=FULL');
    }
    return `${lines.join('\n')}\n`;
  }

  private serviceContent(description: string, workerPath: string, mode: 'full' | 'incremental'): string {
    return `# ${DATABASE_AUTO_BACKUP_MARKER}
[Unit]
Description=${description}
After=mysql.service
Requires=mysql.service

[Service]
Type=oneshot
ExecStart="${process.execPath}" "${workerPath}" ${mode}
User=root
Group=root
UMask=0077
Nice=10
IOSchedulingClass=best-effort
IOSchedulingPriority=7
NoNewPrivileges=true
PrivateTmp=true
MemoryAccounting=true
MemoryHigh=256M
MemoryMax=384M
TimeoutStartSec=4h
`;
  }

  private fullTimerContent(time: string): string {
    return `# ${DATABASE_AUTO_BACKUP_MARKER}
[Unit]
Description=HB OMS daily signed full database backup

[Timer]
OnCalendar=*-*-* ${time}:00
AccuracySec=1min
Persistent=true
Unit=${DATABASE_AUTO_BACKUP_FULL_SERVICE}

[Install]
WantedBy=timers.target
`;
  }

  private incrementalTimerContent(minutes: number): string {
    return `# ${DATABASE_AUTO_BACKUP_MARKER}
[Unit]
Description=HB OMS incremental binary log backup

[Timer]
OnBootSec=10min
OnUnitActiveSec=${minutes}min
AccuracySec=1min
Persistent=true
Unit=${DATABASE_AUTO_BACKUP_INCREMENTAL_SERVICE}

[Install]
WantedBy=timers.target
`;
  }

  async configure(dto: UpdateDatabaseAutoBackupDto): Promise<{ message: string; restartScheduled?: boolean }> {
    if (!this.canManageSystem()) {
      throw new BadRequestException('自动备份需要 Linux/systemd 且服务进程具备系统管理权限');
    }
    if (await this.fileExists(DATABASE_RESTORE_MAINTENANCE_PATH)) {
      throw new ConflictException('已有数据库维护任务正在执行，暂不能修改自动备份配置');
    }
    if (!dto.enabled) return this.disable();

    // 自动增量要读取本机 MySQL binlog；不接受 localhost 的不确定 IPv4/IPv6 解析。
    const host = (this.config.get<string>('DB_HOST') || '').trim().toLowerCase();
    if (!['127.0.0.1', '::1'].includes(host)) {
      throw new BadRequestException('自动增量备份要求 DB_HOST 明确配置为 127.0.0.1 或 ::1');
    }
    const signingKey = this.config.get<string>('DB_BACKUP_SIGNING_KEY')?.trim() || '';
    if (signingKey.length < 32) throw new BadRequestException('数据库备份签名密钥未配置或长度不足');
    await this.assertBackupPrivileges();

    const [mysqlPath, mysqldumpPath, mysqldPath] = await Promise.all([
      this.findCommand('mysql'),
      this.findCommand('mysqldump'),
      this.findCommand('mysqld'),
      this.findCommand('systemctl'),
      this.findCommand('systemd-run'),
    ]);
    const workerPath = join(__dirname, 'database-auto-backup.worker.js');
    if (!(await this.fileExists(workerPath))) {
      throw new InternalServerErrorException('自动备份执行程序不存在，请先完成服务端构建部署');
    }
    const managedPaths = [
      DATABASE_AUTO_BACKUP_CONFIG_PATH,
      DATABASE_AUTO_BACKUP_CREDENTIAL_PATH,
      DATABASE_AUTO_BACKUP_MYSQL_PATH,
      DATABASE_AUTO_BACKUP_FULL_SERVICE_PATH,
      DATABASE_AUTO_BACKUP_FULL_TIMER_PATH,
      DATABASE_AUTO_BACKUP_INCREMENTAL_SERVICE_PATH,
      DATABASE_AUTO_BACKUP_INCREMENTAL_TIMER_PATH,
    ];
    await this.assertManagedOrMissing(managedPaths, '自动备份文件');

    const existingConfig = await this.readConfig();
    const wasEnabled = await this.managedFileApplied(DATABASE_AUTO_BACKUP_CONFIG_PATH);
    const binlog = await this.binaryLogStatus();
    const previousMysqlContent = await this.readText(DATABASE_AUTO_BACKUP_MYSQL_PATH);
    // 首次启用时若 binlog 原本关闭，则由 OMS 持续管理 log-bin，并在缺少 server-id 时补写固定值。
    // 两项状态均写入受限配置，后续只修改计划时仍生成相同 MySQL 配置，不重启、不误删。
    const existingManagedLogBin = /(?:^|\n)log-bin=/m.test(previousMysqlContent);
    const managesBinaryLog = existingConfig?.managesBinaryLog
      ?? (existingManagedLogBin || !binlog.enabled);
    const previousManagedServerId = /(?:^|\n)server-id\s*=\s*(\d+)/m.exec(previousMysqlContent)?.[1];
    const configuredManagedServerId = existingConfig?.managedServerId;
    const managedServerId = typeof configuredManagedServerId === 'number'
      ? configuredManagedServerId
      : (previousManagedServerId ? Number(previousManagedServerId) : (managesBinaryLog && binlog.serverId <= 0 ? 8100 : null));
    const mysqlContent = this.mysqlConfigContent(managesBinaryLog, managedServerId);
    const mysqlChanged = previousMysqlContent !== mysqlContent;
    if (mysqlChanged) {
      await this.writeManagedFile(DATABASE_AUTO_BACKUP_MYSQL_PATH, mysqlContent, 0o644);
      try {
        await this.run(mysqldPath, ['--validate-config'], 30_000);
      } catch (error: any) {
        if (previousMysqlContent) await this.writeManagedFile(DATABASE_AUTO_BACKUP_MYSQL_PATH, previousMysqlContent, 0o644);
        else await rm(DATABASE_AUTO_BACKUP_MYSQL_PATH, { force: true });
        throw new BadRequestException(`MySQL 自动备份配置校验未通过，已恢复原配置：${this.safeErrorText(error)}`);
      }
    }

    const configFile: DatabaseAutoBackupConfigFile = {
      managedBy: DATABASE_AUTO_BACKUP_MARKER,
      version: 1,
      databaseName: this.databaseOps.databaseName,
      signingKey,
      managesBinaryLog,
      managedServerId,
      fullBackupTime: dto.fullBackupTime,
      incrementalIntervalMinutes: dto.incrementalIntervalMinutes,
      retentionHours: DATABASE_AUTO_BACKUP_RETENTION_HOURS,
      mysqlPath,
      mysqldumpPath,
    };
    await mkdir(DATABASE_AUTO_BACKUP_ROOT, { recursive: true, mode: 0o700 });
    await chmod(DATABASE_AUTO_BACKUP_ROOT, 0o700);
    await this.writeManagedFile(
      DATABASE_AUTO_BACKUP_CONFIG_PATH,
      JSON.stringify(configFile),
      0o600,
    );
    await this.writeManagedFile(
      DATABASE_AUTO_BACKUP_CREDENTIAL_PATH,
      `# ${DATABASE_AUTO_BACKUP_MARKER}\n${this.databaseOps.createMysqlCredentialContent()}`,
      0o600,
    );
    await this.writeManagedFile(
      DATABASE_AUTO_BACKUP_FULL_SERVICE_PATH,
      this.serviceContent('HB OMS signed full database backup', workerPath, 'full'),
      0o644,
    );
    await this.writeManagedFile(
      DATABASE_AUTO_BACKUP_INCREMENTAL_SERVICE_PATH,
      this.serviceContent('HB OMS incremental binary log backup', workerPath, 'incremental'),
      0o644,
    );
    await this.writeManagedFile(DATABASE_AUTO_BACKUP_FULL_TIMER_PATH, this.fullTimerContent(dto.fullBackupTime), 0o644);
    await this.writeManagedFile(
      DATABASE_AUTO_BACKUP_INCREMENTAL_TIMER_PATH,
      this.incrementalTimerContent(dto.incrementalIntervalMinutes),
      0o644,
    );
    await this.run('systemctl', ['daemon-reload']);
    await this.run('systemctl', ['enable', '--now', DATABASE_AUTO_BACKUP_FULL_TIMER]);
    await this.run('systemctl', ['enable', '--now', DATABASE_AUTO_BACKUP_INCREMENTAL_TIMER]);
    await this.run('systemctl', ['restart', DATABASE_AUTO_BACKUP_FULL_TIMER]);
    await this.run('systemctl', ['restart', DATABASE_AUTO_BACKUP_INCREMENTAL_TIMER]);

    if (mysqlChanged) {
      await this.scheduleMysqlRestart();
      if (!wasEnabled) await this.scheduleInitialFullBackup(90);
      return { message: '已启用自动备份，MySQL 将在约 5 秒后重启以应用 binlog 与两天保留策略', restartScheduled: true };
    }
    if (!wasEnabled) {
      await this.run('systemctl', ['start', '--no-block', DATABASE_AUTO_BACKUP_FULL_SERVICE]);
    }
    return { message: '自动备份计划已启用并更新' };
  }

  private async disable(): Promise<{ message: string; restartScheduled?: boolean }> {
    const paths = [
      DATABASE_AUTO_BACKUP_CONFIG_PATH,
      DATABASE_AUTO_BACKUP_CREDENTIAL_PATH,
      DATABASE_AUTO_BACKUP_MYSQL_PATH,
      DATABASE_AUTO_BACKUP_FULL_SERVICE_PATH,
      DATABASE_AUTO_BACKUP_FULL_TIMER_PATH,
      DATABASE_AUTO_BACKUP_INCREMENTAL_SERVICE_PATH,
      DATABASE_AUTO_BACKUP_INCREMENTAL_TIMER_PATH,
    ];
    await this.assertManagedOrMissing(paths, '自动备份文件');
    const existing = await Promise.all(paths.map(async (path) => ((await this.fileExists(path)) ? path : '')));
    if (!existing.some(Boolean)) return { message: '自动备份原本未启用' };

    await this.run('systemctl', ['disable', '--now', DATABASE_AUTO_BACKUP_FULL_TIMER], 30_000).catch(() => '');
    await this.run('systemctl', ['disable', '--now', DATABASE_AUTO_BACKUP_INCREMENTAL_TIMER], 30_000).catch(() => '');
    const mysqlApplied = await this.fileExists(DATABASE_AUTO_BACKUP_MYSQL_PATH);
    const previousMysql = mysqlApplied ? await this.readText(DATABASE_AUTO_BACKUP_MYSQL_PATH) : '';
    await Promise.all(existing.filter(Boolean).map((path) => rm(path, { force: true })));
    if (mysqlApplied) {
      try {
        await this.run('mysqld', ['--validate-config'], 30_000);
      } catch (error: any) {
        await this.writeManagedFile(DATABASE_AUTO_BACKUP_MYSQL_PATH, previousMysql, 0o644);
        throw new BadRequestException(`停用后的 MySQL 配置校验未通过，已恢复自动备份配置：${this.safeErrorText(error)}`);
      }
    }
    await this.run('systemctl', ['daemon-reload']);
    if (mysqlApplied) {
      await this.scheduleMysqlRestart();
      return { message: '已停用自动备份计划；既有服务器备份予以保留，MySQL 将在约 5 秒后重启恢复原 binlog 配置', restartScheduled: true };
    }
    return { message: '已停用自动备份计划；既有服务器备份予以保留' };
  }

  async runNow(type: 'full' | 'incremental'): Promise<{ message: string }> {
    if (await this.fileExists(DATABASE_RESTORE_MAINTENANCE_PATH)) {
      throw new ConflictException('已有数据库维护任务正在执行，暂不能启动自动备份');
    }
    const status = await this.getStatus();
    if (!status.enabled) throw new BadRequestException('请先启用自动备份到服务器');
    if (type === 'incremental' && !status.binaryLogEnabled) {
      throw new BadRequestException('MySQL 二进制日志尚未生效，请等待数据库重启完成后再试');
    }
    const service = type === 'full' ? DATABASE_AUTO_BACKUP_FULL_SERVICE : DATABASE_AUTO_BACKUP_INCREMENTAL_SERVICE;
    await this.run('systemctl', ['reset-failed', service]).catch(() => '');
    await this.run('systemctl', ['start', '--no-block', service]);
    return { message: type === 'full' ? '已提交一次服务器全量备份任务' : '已提交一次增量日志归档任务' };
  }

  async sendLatestFullBackup(response: Response): Promise<void> {
    const state = await this.readState();
    const filename = state.lastFullFilename || '';
    if (!/^[A-Za-z0-9_$-]+_full_\d{14}\.hbomsbak$/.test(filename) || basename(filename) !== filename) {
      throw new BadRequestException('服务器上尚无可下载的自动全量备份');
    }
    const filePath = join(DATABASE_AUTO_BACKUP_FULL_DIR, filename);
    const info = await stat(filePath).catch(() => null);
    if (!info?.isFile() || info.size <= 0) throw new BadRequestException('最近自动全量备份文件不存在');
    response.setHeader('Content-Type', 'application/octet-stream');
    response.setHeader('Content-Length', String(info.size));
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
    response.setHeader('Cache-Control', 'no-store');
    const stream = createReadStream(filePath);
    stream.once('error', () => {
      if (!response.headersSent) response.status(500).end();
      else response.destroy();
    });
    stream.pipe(response);
  }

  private async scheduleMysqlRestart(): Promise<void> {
    const unit = `hb-oms-mysql-auto-backup-restart-${Date.now()}`;
    await this.run('systemd-run', [
      `--unit=${unit}`,
      '--on-active=5s',
      '--collect',
      'systemctl',
      'restart',
      'mysql',
    ]);
  }

  private async scheduleInitialFullBackup(delaySeconds: number): Promise<void> {
    const unit = `hb-oms-initial-full-backup-${Date.now()}`;
    await this.run('systemd-run', [
      `--unit=${unit}`,
      `--on-active=${delaySeconds}s`,
      '--collect',
      'systemctl',
      'start',
      DATABASE_AUTO_BACKUP_FULL_SERVICE,
    ]);
  }
}
