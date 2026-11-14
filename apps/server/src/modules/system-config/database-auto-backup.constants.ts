export const DATABASE_AUTO_BACKUP_MARKER = 'Managed by hb-oms automatic database backup';

export const DATABASE_AUTO_BACKUP_ROOT = '/var/backups/hb-oms';
export const DATABASE_AUTO_BACKUP_FULL_DIR = `${DATABASE_AUTO_BACKUP_ROOT}/full`;
export const DATABASE_AUTO_BACKUP_INCREMENTAL_DIR = `${DATABASE_AUTO_BACKUP_ROOT}/incremental`;
export const DATABASE_AUTO_BACKUP_CONFIG_PATH = '/etc/hb-oms/database-auto-backup.json';
export const DATABASE_AUTO_BACKUP_CREDENTIAL_PATH = '/etc/hb-oms/database-auto-backup.cnf';
export const DATABASE_AUTO_BACKUP_STATE_PATH = '/var/lib/hb-oms-ops/database-auto-backup-state.json';
export const DATABASE_AUTO_BACKUP_LOCK_DIR = '/run/hb-oms-database-backup.lock';

// 必须排在发行版 MySQL 配置之后；只写本模块需要的 binlog/保留策略。
export const DATABASE_AUTO_BACKUP_MYSQL_PATH = '/etc/mysql/mysql.conf.d/zz-hb-oms-auto-backup.cnf';

export const DATABASE_AUTO_BACKUP_FULL_SERVICE_PATH = '/etc/systemd/system/hb-oms-db-full-backup.service';
export const DATABASE_AUTO_BACKUP_FULL_TIMER_PATH = '/etc/systemd/system/hb-oms-db-full-backup.timer';
export const DATABASE_AUTO_BACKUP_INCREMENTAL_SERVICE_PATH = '/etc/systemd/system/hb-oms-db-incremental-backup.service';
export const DATABASE_AUTO_BACKUP_INCREMENTAL_TIMER_PATH = '/etc/systemd/system/hb-oms-db-incremental-backup.timer';
export const DATABASE_AUTO_BACKUP_FULL_SERVICE = 'hb-oms-db-full-backup.service';
export const DATABASE_AUTO_BACKUP_FULL_TIMER = 'hb-oms-db-full-backup.timer';
export const DATABASE_AUTO_BACKUP_INCREMENTAL_SERVICE = 'hb-oms-db-incremental-backup.service';
export const DATABASE_AUTO_BACKUP_INCREMENTAL_TIMER = 'hb-oms-db-incremental-backup.timer';

export const DATABASE_AUTO_BACKUP_RETENTION_HOURS = 48;
export const DATABASE_AUTO_BACKUP_MIN_FULL_FILES = 2;

export interface DatabaseAutoBackupConfigFile {
  managedBy: typeof DATABASE_AUTO_BACKUP_MARKER;
  version: 1;
  databaseName: string;
  signingKey: string;
  /** true=启用自动备份时由 OMS 写入 log-bin；后续只改时间计划时必须保持该配置。 */
  managesBinaryLog: boolean;
  /** 首次启用时由 OMS 补写的 server-id；外部已有 server-id 时为 null。 */
  managedServerId: number | null;
  fullBackupTime: string;
  incrementalIntervalMinutes: number;
  retentionHours: number;
  mysqlPath: string;
  mysqldumpPath: string;
}

export interface DatabaseAutoBackupStateFile {
  /** 最近一次成功全量备份开始时所在的 binlog 文件；增量归档从该文件起接续。 */
  binlogBaselineFile?: string;
  /** V2 全量与其后增量共用；数据库还原后必须由新全量生成新链。 */
  recoveryChainId?: string;
  lastFullBackupAt?: string;
  lastFullFilename?: string;
  lastIncrementalBackupAt?: string;
  lastIncrementalFilename?: string;
  lastCleanupAt?: string;
  lastErrorAt?: string;
  lastError?: string;
  lastErrorType?: 'full' | 'incremental' | 'cleanup';
  fullBackupCount?: number;
  incrementalBackupCount?: number;
  storageBytes?: number;
}
