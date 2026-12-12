import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SystemConfig } from './entities/system-config.entity';
import { SystemConfigService } from './system-config.service';
import { SystemConfigController } from './system-config.controller';
import { DatabaseOpsService } from './database-ops.service';
import { DatabaseHealthController } from './database-health.controller';
import { DatabaseRestoreService } from './database-restore.service';
import { DatabaseUpgradeService } from './database-upgrade.service';
import { DatabaseAutoBackupService } from './database-auto-backup.service';
import { ChangelogModule } from '../changelog/changelog.module';
import { SystemAboutController } from './system-about.controller';
import { SystemAboutService } from './system-about.service';
import { BusinessCleanupService } from './business-cleanup.service';
import { AnnouncementModule } from '../announcement/announcement.module';

/**
 * 系统配置模块（移植自 hb-mes，按业务决策**不含审批管理**——OMS 无审核流，
 * 设计文档决策 #2；后续若有开关类配置需求另行设计，不恢复 approval）。
 */
@Module({
  imports: [TypeOrmModule.forFeature([SystemConfig]), ChangelogModule, AnnouncementModule],
  controllers: [
    SystemConfigController,
    DatabaseHealthController,
    SystemAboutController,
  ],
  providers: [
    SystemConfigService,
    SystemAboutService,
    BusinessCleanupService,
    DatabaseOpsService,
    DatabaseRestoreService,
    DatabaseUpgradeService,
    DatabaseAutoBackupService,
  ],
  exports: [SystemConfigService, BusinessCleanupService],
})
export class SystemConfigModule {}
