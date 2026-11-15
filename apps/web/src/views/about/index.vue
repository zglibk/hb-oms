<template>
  <div class="about-page page">
    <div class="about-layout">
      <aside ref="overviewColumnRef" class="overview-column">
        <el-card class="about-card overview-card" shadow="never">
          <template #header>
            <div class="card-heading">
              <div>
                <h1>服务器概览</h1>
                <p>脱敏运行状态与资源使用情况</p>
              </div>
              <el-button
                circle
                :loading="refreshing"
                aria-label="刷新服务器概览"
                title="刷新服务器概览"
                @click="refresh(true)"
              >
                <el-icon v-if="!refreshing"><Refresh /></el-icon>
              </el-button>
            </div>
          </template>

          <el-skeleton v-if="initialLoading" animated :rows="10" />

          <template v-else-if="info">
            <el-alert
              v-if="stale"
              class="stale-alert"
              type="warning"
              :closable="false"
              show-icon
              title="数据可能已过期"
              :description="loadError || '最近一次刷新失败，当前仍显示上次成功获取的数据。'"
            />

            <div class="overall-status" :class="`is-${info.status}`">
              <div class="overall-status__icon" aria-hidden="true">
                <el-icon v-if="info.status === 'healthy'"><CircleCheckFilled /></el-icon>
                <el-icon v-else-if="info.status === 'warning'"><WarningFilled /></el-icon>
                <el-icon v-else><CircleCloseFilled /></el-icon>
              </div>
              <div>
                <strong>{{ statusText }}</strong>
                <span>{{ statusDescription }}</span>
              </div>
            </div>

            <section class="overview-section" aria-labelledby="service-status-title">
              <h2 id="service-status-title">服务状态</h2>
              <div class="service-row">
                <span class="service-row__name">
                  <el-icon aria-hidden="true"><Connection /></el-icon>
                  API 服务
                </span>
                <span class="service-row__result">
                  <el-tag type="success" effect="light">正常</el-tag>
                  <span>{{ apiResponseTime == null ? '—' : `${apiResponseTime} ms` }}</span>
                </span>
              </div>
              <div class="service-row">
                <span class="service-row__name">
                  <el-icon aria-hidden="true"><Coin /></el-icon>
                  数据库连接
                </span>
                <span class="service-row__result">
                  <el-tag :type="info.database.connected ? 'success' : 'danger'" effect="light">
                    {{ info.database.connected ? '正常' : '异常' }}
                  </el-tag>
                  <span>
                    {{ info.database.responseTimeMs == null ? '—' : `${info.database.responseTimeMs} ms` }}
                  </span>
                </span>
              </div>
            </section>

            <section class="overview-section" aria-labelledby="resource-title">
              <h2 id="resource-title">资源使用</h2>
              <div class="overview-metrics">
                <div class="metric-item">
                  <div class="metric-item__top">
                    <span>1 分钟系统负载</span>
                    <span class="metric-item__value">{{ formatPercent(info.resources.cpu.usedPercent) }}</span>
                  </div>
                  <el-progress
                    :percentage="progressPercent(info.resources.cpu.usedPercent)"
                    :status="progressStatus(info.resources.cpu.usedPercent, 100, 200)"
                    :show-text="false"
                  />
                  <small>负载 {{ info.resources.cpu.load1m.toFixed(2) }} / {{ info.resources.cpu.cores }} 核</small>
                </div>
                <div class="metric-item">
                  <div class="metric-item__top">
                    <span>内存</span>
                    <span class="metric-item__value">{{ formatPercent(info.resources.memory.usedPercent) }}</span>
                  </div>
                  <el-progress
                    :percentage="progressPercent(info.resources.memory.usedPercent)"
                    :status="progressStatus(info.resources.memory.usedPercent)"
                    :show-text="false"
                  />
                  <small>
                    {{ formatBytes(info.resources.memory.usedBytes) }} /
                    {{ formatBytes(info.resources.memory.totalBytes) }}
                  </small>
                </div>
                <div class="metric-item">
                  <div class="metric-item__top">
                    <span>磁盘</span>
                    <span v-if="info.resources.disk" class="metric-item__value">
                      {{ formatPercent(info.resources.disk.usedPercent) }}
                    </span>
                    <span v-else class="metric-item__value text-warning">暂不可用</span>
                  </div>
                  <template v-if="info.resources.disk">
                    <el-progress
                      :percentage="progressPercent(info.resources.disk.usedPercent)"
                      :status="progressStatus(info.resources.disk.usedPercent)"
                      :show-text="false"
                    />
                    <small>
                      {{ formatBytes(info.resources.disk.usedBytes) }} /
                      {{ formatBytes(info.resources.disk.totalBytes) }}
                    </small>
                  </template>
                  <small v-else>磁盘指标读取失败，已计入综合警告</small>
                </div>
              </div>
            </section>

            <section class="overview-section" aria-labelledby="time-title">
              <h2 id="time-title">运行时间</h2>
              <dl class="overview-facts">
                <div>
                  <dt>服务自上次重启</dt>
                  <dd>{{ formatDuration(serviceUptimeSeconds) }}</dd>
                </div>
                <div>
                  <dt>服务器运行时长</dt>
                  <dd>{{ formatDuration(serverUptimeSeconds) }}</dd>
                </div>
                <div>
                  <dt>服务器时间</dt>
                  <dd>{{ serverCheckedAtMinute }}</dd>
                </div>
                <div>
                  <dt>最后刷新</dt>
                  <dd>{{ lastRefreshedAt || '—' }}</dd>
                </div>
              </dl>
            </section>

            <p class="auto-refresh-hint">
              <el-icon aria-hidden="true"><Timer /></el-icon>
              页面可见时每 60 秒自动刷新
            </p>
          </template>

          <div v-else class="overview-error">
            <el-icon aria-hidden="true"><CircleCloseFilled /></el-icon>
            <strong>运行概览暂时不可用</strong>
            <p>{{ loadError || '无法连接状态接口，请稍后重试。' }}</p>
            <el-button type="primary" :loading="refreshing" @click="refresh(true)">重新加载</el-button>
          </div>
        </el-card>
      </aside>

      <main class="content-column">
        <el-card class="about-card identity-card" shadow="never">
          <div class="identity">
            <div class="identity__logo">
              <img v-if="brandLogo" :src="brandLogo" alt="系统 Logo" />
              <el-icon v-else aria-hidden="true"><Monitor /></el-icon>
            </div>
            <div class="identity__body">
              <div class="identity__eyebrow">SYSTEM PROFILE</div>
              <h1>{{ brand.systemName }}</h1>
              <p>{{ brand.companyName }}</p>
              <div class="identity__meta">
                <el-tag type="primary" effect="light">
                  {{ info?.release?.version ? `V${info.release.version.replace(/^v/i, '')}` : '暂无启用版本' }}
                </el-tag>
                <span>发布日期：{{ releaseDate }}</span>
              </div>
            </div>
          </div>
          <p class="copyright">{{ copyrightText }}</p>
        </el-card>

        <el-card class="about-card" shadow="never">
          <template #header>
            <div class="section-heading">
              <el-icon aria-hidden="true"><SetUp /></el-icon>
              <div>
                <h2>部署与运行环境</h2>
                <p>仅展示用于识别运行环境的非敏感信息</p>
              </div>
            </div>
          </template>
          <el-skeleton v-if="initialLoading" animated :rows="3" />
          <dl v-else class="detail-grid">
            <div>
              <dt>运行环境</dt>
              <dd>
                <el-tag :type="info?.service.environment === 'production' ? 'success' : 'warning'" effect="light">
                  {{ environmentText }}
                </el-tag>
              </dd>
            </div>
            <div>
              <dt>服务启动时间</dt>
              <dd>{{ info?.service.startedAt || '—' }}</dd>
            </div>
            <div>
              <dt>操作系统</dt>
              <dd>{{ info ? `${info.service.operatingSystem} / ${info.service.architecture}` : '—' }}</dd>
            </div>
            <div>
              <dt>Node.js</dt>
              <dd>{{ info?.service.nodeMajorVersion ? `主版本 ${info.service.nodeMajorVersion}` : '—' }}</dd>
            </div>
            <div>
              <dt>MySQL</dt>
              <dd>{{ info?.database.version ? `${info.database.version} 系列` : '—' }}</dd>
            </div>
          </dl>
        </el-card>

        <el-card class="about-card" shadow="never">
          <template #header>
            <div class="section-heading">
              <el-icon aria-hidden="true"><Cpu /></el-icon>
              <div>
                <h2>技术架构</h2>
                <p>前后端分离的模块化订单跟踪系统</p>
              </div>
            </div>
          </template>
          <div class="stack-groups">
            <div v-for="group in stackGroups" :key="group.label">
              <strong>{{ group.label }}</strong>
              <span v-for="item in group.items" :key="item">{{ item }}</span>
            </div>
          </div>
        </el-card>

        <el-card class="about-card" shadow="never">
          <template #header>
            <div class="card-heading">
              <div class="section-heading">
                <el-icon aria-hidden="true"><DocumentChecked /></el-icon>
                <div>
                  <h2>最近更新</h2>
                  <p>当前启用版本的主要变化</p>
                </div>
              </div>
              <el-button link type="primary" @click="goChangelog">查看完整更新日志</el-button>
            </div>
          </template>
          <el-skeleton v-if="initialLoading" animated :rows="4" />
          <div v-else-if="info?.release" class="release-block">
            <div class="release-block__title">
              <div>
                <strong>{{ info.release.title || `版本 ${info.release.version} 更新` }}</strong>
                <span>{{ releaseDate }} · V{{ info.release.version.replace(/^v/i, '') }}</span>
              </div>
            </div>
            <ul v-if="latestLines.length">
              <li v-for="line in latestLines" :key="line">{{ line }}</li>
            </ul>
            <el-empty v-else description="本版本暂无更新明细" :image-size="72" />
          </div>
          <el-empty v-else description="暂无启用的更新日志" :image-size="72" />
        </el-card>

        <el-card class="about-card" shadow="never">
          <template #header>
            <div class="section-heading">
              <el-icon aria-hidden="true"><Service /></el-icon>
              <div>
                <h2>技术支持与维护</h2>
                <p>售后联系、维护范围与报障建议</p>
              </div>
            </div>
          </template>
          <dl class="support-list">
            <div>
              <dt>技术支持</dt>
              <dd>系统售后维护人员</dd>
            </div>
            <div>
              <dt>联系方式</dt>
              <dd>请通过现有工作群或双方约定方式联系。</dd>
            </div>
            <div>
              <dt>服务范围</dt>
              <dd>故障排查、版本更新、数据安全与灾备协助、使用问题答疑。</dd>
            </div>
            <div>
              <dt>维护说明</dt>
              <dd>常规更新优先安排在业务低峰期；涉及数据库重启、升级或灾备还原时，应提前安排维护窗口。</dd>
            </div>
            <div>
              <dt>报障提示</dt>
              <dd>请提供发生时间、功能入口、截图和复现步骤；不要发送密码或备份签名密钥。</dd>
            </div>
          </dl>
        </el-card>

        <el-card class="about-card quick-card" shadow="never">
          <template #header>
            <div class="section-heading">
              <el-icon aria-hidden="true"><Link /></el-icon>
              <div>
                <h2>快捷入口</h2>
                <p>查看使用说明与完整版本记录</p>
              </div>
            </div>
          </template>
          <div class="quick-actions">
            <button type="button" @click="openManual">
              <el-icon aria-hidden="true"><Reading /></el-icon>
              <span><strong>操作手册</strong><small>按业务主线查看操作说明</small></span>
              <el-icon aria-hidden="true"><ArrowRight /></el-icon>
            </button>
            <button type="button" @click="goChangelog">
              <el-icon aria-hidden="true"><Clock /></el-icon>
              <span><strong>完整更新日志</strong><small>查看历次版本与更新内容</small></span>
              <el-icon aria-hidden="true"><ArrowRight /></el-icon>
            </button>
          </div>
        </el-card>
      </main>
    </div>
  </div>
</template>

<script setup lang="ts">
defineOptions({ name: 'AboutSystem' });

import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { getSystemAbout, type SystemAboutInfo } from '@/api/system';
import { useThemeStore } from '@/stores/theme';
import { businessToday, formatBusinessDate, formatDateTime } from '@/utils/date';
import { normalizeUploadUrl } from '@/utils/upload-url';

const router = useRouter();
const themeStore = useThemeStore();
const info = ref<SystemAboutInfo | null>(null);
const initialLoading = ref(true);
const refreshing = ref(false);
const stale = ref(false);
const loadError = ref('');
const apiResponseTime = ref<number | null>(null);
const lastRefreshedAt = ref('');
const overviewColumnRef = ref<HTMLElement | null>(null);
const uptimeNowMs = ref(Date.now());
const uptimeSnapshotAtMs = ref(0);
let lastSuccessAt = 0;
let refreshTimer: ReturnType<typeof setInterval> | null = null;
let uptimeTimer: ReturnType<typeof setInterval> | null = null;
let overviewResizeObserver: ResizeObserver | null = null;
let overviewResizeFrame = 0;
let overviewMainElement: HTMLElement | null = null;

/** 与仓库 package.json 及生产部署链路保持一致的技术、组件和运行设施清单。 */
const stackGroups = [
  {
    label: '前端核心',
    items: [
      'Vue 3',
      'TypeScript',
      'Vue Router',
      'Pinia',
      'Element Plus',
      'Element Plus Icons',
      'Tabler Icons',
      'Axios',
    ],
  },
  {
    label: '界面与业务组件',
    items: [
      'ECharts',
      'DataV Vue3',
      'WangEditor 5',
      'DHTMLX Gantt 10',
      'Vue Advanced Cropper',
      'Highlight.js',
      'flag-icons',
      'i18n-iso-countries',
      'lunar-typescript',
      'pinyin-pro',
      'Barlow Semi Condensed',
      'Orbitron',
    ],
  },
  {
    label: '服务端与数据',
    items: [
      'NestJS 10',
      'NestJS Config',
      'NestJS Schedule',
      'NestJS JWT',
      'NestJS Mapped Types',
      'NestJS Serve Static',
      'Express',
      'TypeORM',
      'MySQL',
      'mysql2',
      'Passport / Passport JWT',
      'bcryptjs',
      'class-validator',
      'class-transformer',
      'RxJS',
      'Day.js',
      'dotenv',
      'Multer',
      'ExcelJS',
      'PDF-Lib',
      'Puppeteer Core',
      'reflect-metadata',
      'UUID',
    ],
  },
  {
    label: '工程化与共享',
    items: [
      'Vite',
      'Sass',
      'pnpm Workspace',
      'Turborepo',
      'Vue TSC',
      'ESLint',
      'Nest CLI / Schematics',
      'ts-node',
      'tsconfig-paths',
      '前后端共享 TypeScript 包',
    ],
  },
  {
    label: '部署与运行',
    items: [
      'Linux',
      'Node.js',
      'Nginx',
      'PM2',
      'systemd',
      'systemd timer',
      'Headless Chrome',
    ],
  },
];
const currentYear = Number(businessToday().slice(0, 4));

const brand = computed(() => info.value?.brand ?? {
  systemName: themeStore.systemName || '海宝五金订单跟踪系统',
  companyName: themeStore.companyName || '海宝五金',
  logoUrl: themeStore.logoUrl,
  copyrightInfo: themeStore.copyrightInfo,
});
const brandLogo = computed(() => normalizeUploadUrl(brand.value.logoUrl));
const releaseDate = computed(() => (
  info.value?.release?.releasedAt
    ? formatBusinessDate(info.value.release.releasedAt)
    : '—'
));
const latestLines = computed(() => info.value?.release?.content.slice(0, 5) ?? []);
const copyrightText = computed(() => (
  brand.value.copyrightInfo
  || `© ${currentYear} ${brand.value.companyName} · All rights reserved`
));
const environmentText = computed(() => {
  if (!info.value) return '暂不可用';
  return info.value.service.environment === 'production' ? '生产环境' : '开发环境';
});
const statusText = computed(() => ({
  healthy: '运行正常',
  warning: '资源偏高',
  critical: '服务异常',
}[info.value?.status ?? 'critical']));
const statusDescription = computed(() => ({
  healthy: 'API、数据库与资源指标均处于正常范围',
  warning: '部分资源偏高或磁盘指标暂不可用，请持续关注',
  critical: '数据库不可用或资源已达到异常阈值，请尽快处理',
}[info.value?.status ?? 'critical']));
const uptimeElapsedSeconds = computed(() => (
  uptimeSnapshotAtMs.value > 0
    ? Math.max(0, Math.floor((uptimeNowMs.value - uptimeSnapshotAtMs.value) / 1000))
    : 0
));
const serviceUptimeSeconds = computed(() => (
  (info.value?.service.uptimeSeconds ?? 0) + uptimeElapsedSeconds.value
));
const serverUptimeSeconds = computed(() => (
  (info.value?.service.serverUptimeSeconds ?? 0) + uptimeElapsedSeconds.value
));
const serverCheckedAtMinute = computed(() => {
  const value = info.value?.checkedAt?.trim();
  return value ? value.slice(0, 16) : '—';
});

function errorMessage(error: unknown): string {
  const value = error as any;
  return value?.response?.data?.message || value?.message || '状态接口请求失败';
}

async function refresh(manual = false) {
  if (refreshing.value) return;
  refreshing.value = true;
  const firstLoad = !info.value;
  if (firstLoad) initialLoading.value = true;
  const startedAt = performance.now();
  try {
    const result = await getSystemAbout();
    const receivedAt = Date.now();
    apiResponseTime.value = Math.max(0, Math.round(performance.now() - startedAt));
    info.value = result;
    uptimeSnapshotAtMs.value = receivedAt;
    uptimeNowMs.value = receivedAt;
    lastRefreshedAt.value = formatDateTime(new Date(receivedAt));
    lastSuccessAt = receivedAt;
    stale.value = false;
    loadError.value = '';
  } catch (error) {
    loadError.value = errorMessage(error);
    stale.value = !!info.value;
    if (manual) ElMessage.error(loadError.value);
  } finally {
    initialLoading.value = false;
    refreshing.value = false;
  }
}

function progressPercent(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)));
}

function progressStatus(value: number, warning = 80, critical = 95): '' | 'warning' | 'exception' {
  if (value >= critical) return 'exception';
  if (value >= warning) return 'warning';
  return '';
}

function formatPercent(value: number): string {
  return `${Number(value || 0).toFixed(1)}%`;
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let current = value;
  let index = 0;
  while (current >= 1024 && index < units.length - 1) {
    current /= 1024;
    index += 1;
  }
  return `${current.toFixed(index >= 3 ? 1 : 0)} ${units[index]}`;
}

function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds || 0));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days} 天`);
  if (hours || days) parts.push(`${hours} 小时`);
  parts.push(`${minutes} 分钟`);
  parts.push(`${remainingSeconds} 秒`);
  return parts.join(' ');
}

function updateOverviewAvailableHeight() {
  const column = overviewColumnRef.value;
  if (!column || !overviewMainElement) return;
  const style = window.getComputedStyle(overviewMainElement);
  const paddingTop = Number.parseFloat(style.paddingTop) || 0;
  const paddingBottom = Number.parseFloat(style.paddingBottom) || 0;
  const availableHeight = Math.max(
    160,
    Math.floor(overviewMainElement.clientHeight - paddingTop - paddingBottom),
  );
  column.style.setProperty('--overview-available-height', `${availableHeight}px`);
}

function queueOverviewHeightUpdate() {
  if (overviewResizeFrame) cancelAnimationFrame(overviewResizeFrame);
  overviewResizeFrame = requestAnimationFrame(() => {
    overviewResizeFrame = 0;
    updateOverviewAvailableHeight();
  });
}

function startUptimeTimer() {
  if (uptimeTimer) return;
  uptimeNowMs.value = Date.now();
  uptimeTimer = setInterval(() => {
    uptimeNowMs.value = Date.now();
  }, 1000);
}

function stopUptimeTimer() {
  if (!uptimeTimer) return;
  clearInterval(uptimeTimer);
  uptimeTimer = null;
}

function openManual() {
  window.open(`${import.meta.env.BASE_URL}manual.html`, '_blank');
}

function goChangelog() {
  router.push('/changelog');
}

function onVisibilityChange() {
  if (document.hidden) {
    stopUptimeTimer();
    return;
  }
  startUptimeTimer();
  if (Date.now() - lastSuccessAt >= 60_000) refresh();
}

onMounted(() => {
  refresh();
  startUptimeTimer();
  overviewMainElement = overviewColumnRef.value?.closest('.main') as HTMLElement | null;
  if (overviewMainElement) {
    overviewResizeObserver = new ResizeObserver(queueOverviewHeightUpdate);
    overviewResizeObserver.observe(overviewMainElement);
  }
  window.visualViewport?.addEventListener('resize', queueOverviewHeightUpdate);
  queueOverviewHeightUpdate();
  refreshTimer = setInterval(() => {
    if (!document.hidden) refresh();
  }, 60_000);
  document.addEventListener('visibilitychange', onVisibilityChange);
});

onBeforeUnmount(() => {
  if (refreshTimer) clearInterval(refreshTimer);
  stopUptimeTimer();
  overviewResizeObserver?.disconnect();
  if (overviewResizeFrame) cancelAnimationFrame(overviewResizeFrame);
  window.visualViewport?.removeEventListener('resize', queueOverviewHeightUpdate);
  document.removeEventListener('visibilitychange', onVisibilityChange);
});
</script>

<style scoped lang="scss">
.about-page {
  color: var(--el-text-color-primary);
}

.about-layout {
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  gap: var(--hb-page-gap);
  align-items: start;
}

.overview-column {
  /*
   * 左栏内容高于主内容视口时，单纯 sticky 会在卡片底部进入视口后改为随页面上移。
   * 组件挂载后通过 ResizeObserver 读取 .main 的实际高度与内边距，动态写入可用高度；
   * CSS 公式只作为首帧测量完成前的兜底。卡片正文独立滚动，标题与刷新按钮保持固定。
   *
   * sticky 的 top 必须为 0：top 相对滚动容器（.main）的内容原点起算，而 .main 的
   * 页面内边距已经提供了顶部间隙。再写 top: var(--hb-page-padding) 会把这份内边距
   * 重复计算一次，左栏在页面顶部时反而比右栏低一个内边距（实测下移 16px）。
   */
  --overview-available-height: calc(
    100vh - 3.5rem - 2rem - var(--hb-page-padding) - var(--hb-page-padding)
  );
  --overview-available-height: calc(
    100dvh - 3.5rem - 2rem - var(--hb-page-padding) - var(--hb-page-padding)
  );
  position: sticky;
  top: 0;
  max-height: var(--overview-available-height);
}

.overview-card {
  display: flex;
  flex-direction: column;
  max-height: var(--overview-available-height);

  :deep(.el-card__header) {
    flex: 0 0 auto;
  }

  :deep(.el-card__body) {
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
  }
}

.content-column {
  display: flex;
  flex-direction: column;
  gap: var(--hb-page-gap);
  min-width: 0;
}

.about-card {
  border-color: var(--el-border-color-lighter);

  :deep(.el-card__header) {
    padding: 16px 18px;
  }

  :deep(.el-card__body) {
    padding: 18px;
  }
}

.card-heading,
.section-heading {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;

  h1,
  h2,
  p {
    margin: 0;
  }

  h1,
  h2 {
    font-size: var(--hb-font-size-base);
    line-height: 1.4;
  }

  p {
    margin-top: 2px;
    color: var(--el-text-color-secondary);
    font-size: var(--hb-font-size-xs);
  }
}

.card-heading {
  justify-content: space-between;
}

.section-heading > .el-icon {
  width: 34px;
  height: 34px;
  flex: 0 0 34px;
  border-radius: 9px;
  color: var(--el-color-primary);
  background: rgba(var(--hb-primary-rgb), 0.1);
  font-size: 18px;
}

.stale-alert {
  margin-bottom: 14px;
}

.overall-status {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px;
  border: 1px solid;
  border-radius: 10px;

  &__icon {
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    flex: 0 0 38px;
    border-radius: 50%;
    font-size: 21px;
    background: var(--el-bg-color);
  }

  strong,
  span {
    display: block;
  }

  strong {
    font-size: 15px;
    line-height: 1.5;
  }

  span {
    margin-top: 2px;
    color: var(--el-text-color-regular);
    font-size: 12px;
    line-height: 1.5;
  }

  &.is-healthy {
    color: var(--el-color-success);
    border-color: var(--el-color-success-light-7);
    background: var(--el-color-success-light-9);
  }

  &.is-warning {
    color: var(--el-color-warning);
    border-color: var(--el-color-warning-light-7);
    background: var(--el-color-warning-light-9);
  }

  &.is-critical {
    color: var(--el-color-danger);
    border-color: var(--el-color-danger-light-7);
    background: var(--el-color-danger-light-9);
  }
}

.overview-section {
  margin-top: 18px;

  > h2 {
    margin: 0 0 10px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.08em;
  }
}

.service-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 36px;
  border-bottom: 1px dashed var(--el-border-color-lighter);

  &:last-child {
    border-bottom: 0;
  }

  &__name,
  &__result {
    display: flex;
    align-items: center;
  }

  &__name {
    gap: 7px;
    color: var(--el-text-color-regular);
  }

  &__result {
    gap: 8px;
    color: var(--el-text-color-secondary);
    font-variant-numeric: tabular-nums;
  }
}

.overview-metrics {
  display: grid;
  gap: 13px;
}

.metric-item {
  padding: 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-extra-light);

  &__top {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
    color: var(--el-text-color-regular);
  }

  &__value {
    color: var(--el-text-color-primary);
    font-variant-numeric: tabular-nums;
    font-weight: 400;
  }

  small {
    display: block;
    margin-top: 6px;
    color: var(--el-text-color-secondary);
    line-height: 1.4;
  }
}

.text-warning {
  color: var(--el-color-warning) !important;
}

.overview-facts {
  margin: 0;

  > div {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 12px;
    padding: 7px 0;
  }

  dt {
    color: var(--el-text-color-secondary);
  }

  dd {
    margin: 0;
    text-align: right;
    color: var(--el-text-color-regular);
    font-variant-numeric: tabular-nums;
  }
}

.auto-refresh-hint {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin: 16px 0 0;
  padding-top: 13px;
  border-top: 1px solid var(--el-border-color-lighter);
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.overview-error {
  display: flex;
  min-height: 360px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;

  > .el-icon {
    color: var(--el-color-danger);
    font-size: 42px;
  }

  strong {
    margin-top: 12px;
    font-size: 15px;
  }

  p {
    max-width: 250px;
    margin: 8px 0 16px;
    color: var(--el-text-color-secondary);
    line-height: 1.6;
  }
}

.identity-card {
  overflow: hidden;

  :deep(.el-card__body) {
    position: relative;
    padding: 26px 28px 20px;
    background:
      radial-gradient(circle at 92% 10%, rgba(var(--hb-primary-rgb), 0.15), transparent 34%),
      linear-gradient(135deg, rgba(var(--hb-primary-rgb), 0.05), transparent 58%);
  }
}

.identity {
  display: flex;
  align-items: center;
  gap: 20px;

  &__logo {
    display: grid;
    place-items: center;
    width: 76px;
    height: 76px;
    flex: 0 0 76px;
    overflow: hidden;
    border: 1px solid rgba(var(--hb-primary-rgb), 0.18);
    border-radius: 18px;
    color: var(--el-color-primary);
    background: var(--el-bg-color);
    box-shadow: 0 10px 30px rgba(var(--hb-primary-rgb), 0.12);

    img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      padding: 8px;
    }

    .el-icon {
      font-size: 34px;
    }
  }

  &__eyebrow {
    margin-bottom: 4px;
    color: var(--el-color-primary);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.16em;
  }

  h1 {
    margin: 0;
    font-size: 23px;
    line-height: 1.4;
  }

  p {
    margin: 3px 0 12px;
    color: var(--el-text-color-secondary);
  }

  &__meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    color: var(--el-text-color-regular);
    font-size: 12px;
  }
}

.copyright {
  margin: 20px 0 0;
  padding-top: 14px;
  border-top: 1px solid var(--el-border-color-lighter);
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.detail-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin: 0;

  > div {
    padding: 13px 14px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 8px;
    background: var(--el-fill-color-extra-light);
  }

  dt {
    margin-bottom: 7px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
  }

  dd {
    margin: 0;
    color: var(--el-text-color-primary);
    font-weight: 500;
  }
}

.stack-groups {
  display: grid;
  gap: 12px;

  > div {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }

  strong {
    width: 112px;
    flex: 0 0 112px;
    color: var(--el-text-color-regular);
  }

  span {
    padding: 6px 10px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 999px;
    color: var(--el-text-color-regular);
    background: var(--el-fill-color-extra-light);
    font-size: 12px;
  }
}

.release-block {
  &__title {
    display: flex;
    justify-content: space-between;
    gap: 12px;

    strong,
    span {
      display: block;
    }

    strong {
      font-size: 15px;
      line-height: 1.5;
    }

    span {
      margin-top: 3px;
      color: var(--el-text-color-secondary);
      font-size: 12px;
    }
  }

  ul {
    display: grid;
    gap: 9px;
    margin: 15px 0 0;
    padding-left: 20px;
    color: var(--el-text-color-regular);
    line-height: 1.65;

    li::marker {
      color: var(--el-color-primary);
    }
  }
}

.support-list {
  display: grid;
  gap: 0;
  margin: 0;

  > div {
    display: grid;
    grid-template-columns: 90px minmax(0, 1fr);
    gap: 16px;
    padding: 11px 0;
    border-bottom: 1px dashed var(--el-border-color-lighter);

    &:first-child {
      padding-top: 0;
    }

    &:last-child {
      padding-bottom: 0;
      border-bottom: 0;
    }
  }

  dt {
    color: var(--el-text-color-secondary);
  }

  dd {
    margin: 0;
    color: var(--el-text-color-regular);
    line-height: 1.7;
  }
}

.quick-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;

  button {
    display: grid;
    grid-template-columns: 38px minmax(0, 1fr) auto;
    align-items: center;
    gap: 11px;
    width: 100%;
    padding: 13px 14px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 9px;
    color: inherit;
    background: var(--el-fill-color-extra-light);
    cursor: pointer;
    text-align: left;
    transition: border-color 0.2s, background-color 0.2s, transform 0.2s;

    &:hover,
    &:focus-visible {
      border-color: var(--el-color-primary-light-5);
      background: rgba(var(--hb-primary-rgb), 0.06);
      outline: none;
      transform: translateY(-1px);
    }

    > .el-icon:first-child {
      display: grid;
      place-items: center;
      width: 38px;
      height: 38px;
      border-radius: 9px;
      color: var(--el-color-primary);
      background: rgba(var(--hb-primary-rgb), 0.1);
      font-size: 19px;
    }

    > .el-icon:last-child {
      color: var(--el-text-color-placeholder);
    }
  }

  strong,
  small {
    display: block;
  }

  small {
    margin-top: 3px;
    color: var(--el-text-color-secondary);
  }
}

@media screen and (max-width: 1000px) {
  .about-layout {
    grid-template-columns: 1fr;
  }

  .overview-column {
    position: static;
    max-height: none;
  }

  .overview-card {
    max-height: none;

    :deep(.el-card__body) {
      overflow-y: visible;
      overscroll-behavior: auto;
      scrollbar-gutter: auto;
    }
  }

  .overview-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));

    .metric-item:last-child {
      grid-column: 1 / -1;
    }
  }
}

@media screen and (max-width: 700px) {
  .detail-grid,
  .quick-actions,
  .overview-metrics {
    grid-template-columns: 1fr;
  }

  .overview-metrics .metric-item:last-child {
    grid-column: auto;
  }

  .stack-groups {
    > div {
      align-items: flex-start;
    }

    strong {
      width: 100%;
      flex-basis: 100%;
    }
  }

  .identity {
    align-items: flex-start;

    &__logo {
      width: 58px;
      height: 58px;
      flex-basis: 58px;
      border-radius: 14px;
    }

    h1 {
      font-size: 19px;
    }
  }

  .support-list > div {
    grid-template-columns: 1fr;
    gap: 5px;
  }
}

@media screen and (max-width: 480px) {
  .identity {
    flex-direction: column;
  }

  .card-heading {
    align-items: flex-start;
  }

  .release-block__title {
    flex-direction: column;
  }
}
</style>
