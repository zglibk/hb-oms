import { Type } from 'class-transformer';
import {
  Equals,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export const DATABASE_OPS_ACTIONS = [
  'update-policy',
  'restart-guard',
  'watchdog',
  'local-bind',
] as const;

export type DatabaseOpsAction = (typeof DATABASE_OPS_ACTIONS)[number];

/** 数据库运维页只允许选择固定动作，绝不接收命令、脚本或服务器路径。 */
export class ApplyDatabaseOpsDto {
  @IsIn(DATABASE_OPS_ACTIONS)
  action: DatabaseOpsAction;

  /** true=启用，false=停用；兼容旧客户端，省略时按启用处理。 */
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  /** 启用或停用“生产服务器内部访问限制”时使用；其余动作忽略。 */
  @IsOptional()
  @IsString()
  @MaxLength(16)
  confirm?: string;
}

/** 已通过服务端预检的上传编号 + 高风险操作固定确认口令。 */
export class StartDatabaseRestoreDto {
  @IsUUID()
  uploadId: string;

  @IsString()
  @Equals('还原数据库')
  confirm: string;
}

/** 服务端恢复点只接受签名派生编号与固定恢复模式，绝不接受服务器文件名或路径。 */
export class InspectServerRecoveryDto {
  @IsString()
  @Matches(/^[a-f0-9]{64}$/, { message: '服务器恢复点编号无效' })
  recoveryPointId: string;

  @IsIn(['latest', 'time', 'full'])
  mode: 'latest' | 'time' | 'full';

  @ValidateIf((item: InspectServerRecoveryDto) => item.mode === 'time')
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, { message: '指定恢复时间格式无效' })
  targetTime?: string;
}

/** 页面已确认的软件源候选版本 + 高风险操作固定确认口令。 */
export class StartDatabaseUpgradeDto {
  @IsString()
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9.+:~_-]+$/, { message: '目标版本格式无效' })
  targetVersion: string;

  @IsString()
  @Equals('升级数据库')
  confirm: string;
}

/** 自动备份只接收时间与间隔，不接受服务器目录、命令或脚本。 */
export class UpdateDatabaseAutoBackupDto {
  @IsBoolean()
  enabled: boolean;

  @IsString()
  @Matches(/^(?:[01]\d|2[0-3]):[0-5]\d$/, { message: '每日全量备份时间格式应为 HH:mm' })
  fullBackupTime: string;

  @Type(() => Number)
  @IsInt({ message: '增量日志备份间隔必须为整数分钟' })
  @Min(15, { message: '增量日志备份间隔不能少于 15 分钟' })
  @Max(1440, { message: '增量日志备份间隔不能超过 1440 分钟' })
  incrementalIntervalMinutes: number;
}

export class RunDatabaseAutoBackupDto {
  @IsIn(['full', 'incremental'])
  type: 'full' | 'incremental';
}
