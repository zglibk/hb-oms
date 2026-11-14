import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { statfs } from 'node:fs/promises';
import {
  arch,
  cpus,
  freemem,
  loadavg,
  platform,
  totalmem,
  uptime,
} from 'node:os';
import { performance } from 'node:perf_hooks';
import { DataSource } from 'typeorm';
import { businessDate, businessDateTime } from '../../common/utils/date-range.util';
import { ChangelogService } from '../changelog/changelog.service';
import { SystemConfigService } from './system-config.service';

type SystemAboutStatus = 'healthy' | 'warning' | 'critical';

interface DiskUsage {
  totalBytes: number;
  usedBytes: number;
  usedPercent: number;
}

const DEFAULT_SYSTEM_NAME = '海宝五金订单跟踪系统';
const DEFAULT_COMPANY_NAME = '海宝五金';

function percent(used: number, total: number): number {
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.round(Math.min(100, Math.max(0, (used / total) * 100)) * 10) / 10;
}

function platformName(value: NodeJS.Platform): string {
  if (value === 'linux') return 'Linux';
  if (value === 'win32') return 'Windows';
  if (value === 'darwin') return 'macOS';
  return '其他系统';
}

/** 聚合「关于系统」所需的脱敏运行概览，不返回任何连接信息或服务器定位信息。 */
@Injectable()
export class SystemAboutService {
  constructor(
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
    private readonly systemConfig: SystemConfigService,
    private readonly changelog: ChangelogService,
  ) {}

  private async loadDatabase() {
    const startedAt = performance.now();
    try {
      const rows: Array<{ version?: string }> = await this.dataSource.query(
        'SELECT VERSION() AS version',
      );
      const rawVersion = String(rows[0]?.version ?? '');
      return {
        connected: true,
        responseTimeMs: Math.max(0, Math.round(performance.now() - startedAt)),
        version: /^(\d+\.\d+)/.exec(rawVersion)?.[1] ?? null,
      };
    } catch {
      return {
        connected: false,
        responseTimeMs: null,
        version: null,
      };
    }
  }

  private async loadDisk(): Promise<DiskUsage | null> {
    try {
      const stats = await statfs(process.cwd());
      const totalBytes = Number(stats.blocks) * Number(stats.bsize);
      const availableBytes = Number(stats.bavail) * Number(stats.bsize);
      const usedBytes = Math.max(0, totalBytes - availableBytes);
      if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
      return {
        totalBytes,
        usedBytes,
        usedPercent: percent(usedBytes, totalBytes),
      };
    } catch {
      return null;
    }
  }

  async getAbout() {
    const checkedAtDate = new Date();
    const cpuCores = Math.max(1, cpus().length);
    const load1m = Math.max(0, Number(loadavg()[0]) || 0);
    const memoryTotalBytes = totalmem();
    const memoryUsedBytes = Math.max(0, memoryTotalBytes - freemem());

    const [brandResult, releaseResult, database, disk] = await Promise.all([
      this.systemConfig.getPublic().catch(() => null),
      this.changelog.findLatestEnabled().catch(() => null),
      this.loadDatabase(),
      this.loadDisk(),
    ]);

    const cpuUsedPercent = Math.round((load1m / cpuCores) * 1000) / 10;
    const memoryUsedPercent = percent(memoryUsedBytes, memoryTotalBytes);
    const isCritical = !database.connected
      || memoryUsedPercent >= 95
      || (disk?.usedPercent ?? 0) >= 95;
    const isWarning = !disk
      || cpuUsedPercent >= 100
      || memoryUsedPercent >= 80
      || (disk?.usedPercent ?? 0) >= 80;
    const status: SystemAboutStatus = isCritical
      ? 'critical'
      : isWarning
        ? 'warning'
        : 'healthy';

    const serviceUptimeSeconds = Math.max(0, Math.floor(process.uptime()));
    const environment = this.config.get<string>('NODE_ENV') === 'production'
      ? 'production'
      : 'development';

    return {
      checkedAt: businessDateTime(checkedAtDate),
      status,
      brand: {
        systemName: brandResult?.systemName?.trim() || DEFAULT_SYSTEM_NAME,
        companyName: brandResult?.companyName?.trim() || DEFAULT_COMPANY_NAME,
        logoUrl: brandResult?.logoUrl ?? null,
        copyrightInfo: brandResult?.copyrightInfo?.trim() || null,
      },
      release: releaseResult
        ? {
            version: releaseResult.version,
            title: releaseResult.title,
            releasedAt: releaseResult.releasedAt instanceof Date
              ? businessDate(releaseResult.releasedAt)
              : String(releaseResult.releasedAt).slice(0, 10),
            content: Array.isArray(releaseResult.content) ? releaseResult.content : [],
          }
        : null,
      service: {
        connected: true,
        environment,
        startedAt: businessDateTime(
          new Date(checkedAtDate.getTime() - serviceUptimeSeconds * 1000),
        ),
        uptimeSeconds: serviceUptimeSeconds,
        serverUptimeSeconds: Math.max(0, Math.floor(uptime())),
        operatingSystem: platformName(platform()),
        architecture: arch(),
        nodeMajorVersion: process.versions.node.split('.')[0] || null,
      },
      database,
      resources: {
        cpu: {
          cores: cpuCores,
          load1m: Math.round(load1m * 100) / 100,
          usedPercent: cpuUsedPercent,
        },
        memory: {
          totalBytes: memoryTotalBytes,
          usedBytes: memoryUsedBytes,
          usedPercent: memoryUsedPercent,
        },
        disk,
      },
    };
  }
}
