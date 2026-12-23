# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

> **本文件是 hb-oms 项目唯一权威规范文件。** 项目由多个 AI 模型交替开发，任何代码修改、功能开发前必须先通读本文件；实现方案与本文件冲突时，以本文件为准。
>
> 与姊妹项目 hb-mes 的关系：hb-oms 的架构范式**照搬** `D:\Project\hb-mes\AGENTS.md`（同一套 monorepo/NestJS/Vue3/共享包/迁移/权限体系），但**业务完全独立、数据库独立、代码不共用**。两份文件冲突时，改 hb-oms 代码以本文件为准；本文件未覆盖的通用工程约定，回查 hb-mes AGENTS.md。
>
> 结构分层：技术架构规范 → 权限体系 → 数据库迁移规范 → 统一开发强制约束 → OMS 业务规范 → 里程碑进度 → 跨会话协作约定 → 部署运维 → 待办与风险清单。

## 项目概述

海宝五金**订单跟踪系统**（hb-oms）：订单 → 外发表面处理（可选）→ 装配 → 成品入库 → 出库的全链路台账系统，核心产出是四个数——**订单数 / 完成数 / 库存数 / 双欠数**（成品欠数 = 订单数 − 累计入库；发货欠数 = 订单数 − 累计出库），替代车间现行的手工 Excel 跟踪台账。

**与 hb-mes 的定位差异（关键，决定什么该做什么不该做）**：hb-mes 是带排产与多级审核的 MES；hb-oms **彻底不做排产、不做审核流、不做报工**（设计文档决策 #2）。凡涉及"排产单/审核/报工/审批开关"的需求，一律不在本项目实现。**只读的数据可视化大屏是例外**（2026-10-05 使用方拍板解禁，口径见 §5.6 数据大屏块）——它不写任何数据，不改变「不做排产/审核/报工」的定位。

pnpm + turbo monorepo：

- `apps/server` —— NestJS + TypeORM + MySQL 模块化单体（`@hb-oms/server`，端口 **8100**，库 **haibao_oms**）
- `apps/web` —— Vue 3 + Element Plus + Vite（`@hb-oms/web`，dev 端口 **5174**，生产 base `/oms/admin/`）
- `packages/shared` —— 前后端共享常量与纯函数（`@hb-oms/shared`）：业务状态枚举、单位换算、产品类型组合、部件展开蓝图、外发折算的**双端唯一事实源**。双格式产物（CJS 给 Node / ESM 给 Vite）
- `site/` —— 前台静态站（Nginx `/oms/` 部署根），无需权限。**定位已锁定（2026-08-07）：只是门户**——欢迎文案 + 系统主要功能介绍 + 「进入后台管理」入口，**不展示任何业务数据**，也不再规划 Vue 化的公开数据/图表页；一切业务数据与看板都在后台。`design-doc.html` 是评审期产物，仍随站点部署（`/oms/design-doc.html` 可直接访问），但已从首页导航栏摘除
- `docs/` —— 文档站构建器（`pnpm docs:build` 把根目录设计文档 md 渲染成 HTML 挂到前台站）。**前台页面内容改这里的 `build.mjs`，不要直接编辑 `site/*.html`**——那是产物，下次构建即被覆盖
- `deploy/` —— 生产部署脚本

代码注释、提交信息、UI 文案均为中文；提交信息遵循 conventional commits（如 `feat(outsource): ...`）。根目录 [订单跟踪系统(hb-oms)设计文档-V1.0.md](./订单跟踪系统(hb-oms)设计文档-V1.0.md) 是**业务口径的权威来源**，本文件是**工程规范的权威来源**，二者互补。

> 设计文档维护约定：保持**单一首版 V1.0**，需求变化直接整合进正文，**不留修订记录、不写"原方案 X 现改为 Y"**。

## 常用命令

```bash
pnpm dev                          # 前后端并行启动（server:8100, web:5174）
pnpm dev:server / pnpm dev:web    # 单独启动（已前置构建 shared，但只构建一次不 watch）
pnpm build                        # turbo 全量构建（web 构建含 vue-tsc --noEmit 类型检查）
pnpm lint                         # eslint（server: ts；web: ts+vue）
pnpm --filter @hb-oms/shared build  # 单独构建共享包

pnpm db:migrate                   # 存量库增量迁移（幂等，可重复执行）
pnpm db:init                      # 全新建库 + 建表 + 种子（勿对已有数据库执行）

pnpm --filter server verify:ledger  # M4 台账口径核算（独立重算四数并与余额表/闸门比对）
```

共享包构建时机（易踩坑）：`pnpm dev`（根）会先构建再以 `tsc -b --watch` 跟随改动；`pnpm dev:server` / `pnpm dev:web` 只构建一次，**会话中改了共享包必须重新执行**；裸执行 `pnpm --filter @hb-oms/web dev` **不会**自动构建共享包，须先手动构建。

后端 `.env` 位于 `apps/server/.env`（模板 `.env.example`）。

---

## 一、技术架构规范

### 后端架构

- 全局路由前缀 `/api`，全局 ValidationPipe（`transform + whitelist`）。
- 全局守卫：先 `JwtAuthGuard` 后 `PermissionGuard`；开放接口用 `@Public()` 装饰器。
- 统一响应：`TransformInterceptor` 包装为 `{ code, message, data }`；文件下载等原始响应用 `@SkipTransform()`。异常统一走 `AllExceptionsFilter`（**会透传 `errors` 数组**，供批量导入返回逐行错误明细）。
- 操作日志：接口标注 `@OperationLog(模块, 动作)` 即由全局 `OperationLogInterceptor` 自动记录。
- `CommonModule` 为 `@Global()`，提供 `NumberGeneratorService`（单号采番）、**两个订单侧快照服务**（下游建单统一从它们读展示字段，禁止各模块再写一份 SQL）——`ProductSnapshotService`（产品级，给装配/成品出入库/成品期初）与 `PartGroupSnapshotService`（部件组级，给外发件回厂），分层理由见 §5.2；审计字段统一用 `common/utils/audit.util.ts` 的 `auditOnCreate` / `auditOnUpdate`（注意：实体属性名是 `creatorId/creatorName/updaterId/updaterName`，其中 `updaterId` 映射列 `updated_by`）。
- 业务模块在 `src/modules/` 下，标准结构 `controller / service / dto / entities`。现有模块：auth、captcha（滑块验证码）、customer（客户资料）、supplier（供应商）、position（岗位主数据）、process-info（开单信息）、production-bom（生产BOM）、order（订单四级 + **订单跟踪台账** `order-ledger.service.ts`）、outsource（外发件回厂记录）、assembly（装配批次）、finished-stock（成品出入库 + 余额）、dull-stock（呆滞品管理）、employee（**人事档案**，HR 一级菜单）、equipment（设备信息）、**screen（数据可视化大屏，只读）**、announcement（即时通知公告）、file、changelog（更新日志）、system-config（系统配置）、system（用户/角色/菜单/字典/部件信息/部门/操作日志）。
- **GET 查询串的布尔参数必须用 `common/utils/transform.util.ts` 的 `toBoolean`**（`@IsOptional() @Transform(toBoolean) @IsBoolean()`），**不得用 `@Type(() => Boolean)`**：全局 ValidationPipe 开了 `enableImplicitConversion`，字符串 `"false"` 会被隐式转成 `true`，且 `@Transform` 拿到的 `value` 已是转换后的结果，必须从原始 `obj[key]` 取值。踩坑实例见该文件注释（装配页两个未勾选的复选框把列表从 3 条筛成 1 条）。
- **全系统业务日期与墙上时间统一按 `Asia/Shanghai`（UTC+8）解释**（2026-10-21 全局修复）：前端统一调用 `apps/web/src/utils/date.ts` 的 `businessToday` / `formatBusinessDate` / `formatDateTime`，服务端统一调用 `common/utils/date-range.util.ts` 的同类工具；禁止再用 `new Date().toISOString().slice(0, 10)` 计算“今天”（中国凌晨会回退一天），也不得把无时区的 `YYYY-MM-DDTHH:mm:ss` 交给运行机器的本地时区猜测。公告表单这类墙上时间必须按 `+08:00` 解析；纯 `DATE` 字符串保持原值，不先转 UTC。生产进程固定 `TZ=Asia/Shanghai`，应用启动时把 MySQL 当前及新建连接的会话 `time_zone` 设为 `+08:00` 并校验，因此 SQL 中的 `NOW()` / `CURDATE()` 才可继续使用。涉及日期默认值、逾期判断、文件名、导出时间、年龄/节假日/倒计时时必须复用上述工具，禁止页面或服务各写一套。

### 前端架构

- 路由为**后端菜单驱动的动态路由**：登录后由 `router/dynamic.ts` 将菜单树注册到 Layout 下，权限清单里的 `component` 字段（如 `'outsource/index'`）映射 `src/views/**/*.vue`。
- **非菜单子页面**（表单页/打印页/履历页）在 `router/index.ts` 的 `constantRoutes` 里静态注册，必须带 `meta.activeMenu` 指向其所属菜单路径，侧栏才会正确高亮并自动展开父级菜单（layout 已实现祖先链展开）。
- HTTP 封装在 `utils/request.ts`：自动附带 Bearer token、401 自动刷新、统一解包 `ApiResult`；API 定义按模块放 `src/api/`。
- 开发期 Vite proxy 将 `/api`、`/uploads` 代理到 `localhost:8100`；`@` 别名指向 `src/`。生产构建 `base = '/oms/admin/'`。
- 状态用 Pinia（`stores/user.ts` 含 token/权限/菜单）。
- **localStorage 键一律 `hb_oms_` / `hb-oms-` 前缀，禁止再用 `hb_mes_`**：生产环境 OMS 与 hb-mes 同机同端口（共用 Nginx server 块）= **同源**，localStorage 完全共享。2026-08-12 前四个键沿用 MES 同名（token/refresh/记住密码/系统名缓存），后果是两套系统互相顶掉对方登录态、登录页互相回填对方保存的账号密码，已全部改名。改名时 token/记住密码**刻意不迁移旧值**（旧值可能是 MES 的），tour 标记做了一次性迁移（该键只可能是 OMS 写的）。
- **顶栏不放独立「退出」按钮**（2026-10-05 使用方要求取消）：退出登录只在右上角头像的用户面板里。
- **「关于系统」是登录后的静态非菜单页**（2026-11-14）：头像用户面板中紧跟「个人中心」提供入口，路由 `/about`，不增加侧栏菜单或权限点，任意已登录账号均可访问。页面左侧（窄屏改上方）通过 `GET /system/about` 展示脱敏运行概览，右侧展示系统身份、部署与技术架构、最新启用版本、技术支持和维护说明；当前版本继续以最新启用更新日志为事实源。接口不得返回主机名、IP、端口、数据库名、服务器路径、进程号、账号或密钥，Node 只展示主版本、MySQL 只展示 `major.minor`；页面可见时每 60 秒刷新，离页必须清理定时器，刷新失败保留上次成功数据并明确标记可能过期。桌面端左栏必须用 `ResizeObserver` 按 `.main` 的实际高度和上下内边距动态计算可用高度，卡片标题固定、正文独立滚动，禁止写死顶栏/页签栏总高度；左栏粘性定位的 `top` 必须为 0——sticky 的 `top` 相对滚动容器 `.main` 的内容原点（内边距之下）起算，`.main` 的 `--hb-page-padding` 内边距已经提供顶部间隙，再写 `top: var(--hb-page-padding)` 会把间隙重复计算一次，页面顶部时左栏比右栏整体低一个内边距；服务与服务器运行时长以最近一次接口快照为基准在前端逐秒递增，服务器时间只显示到分钟。技术架构清单必须覆盖仓库实际使用的前端、服务端、工程化依赖和生产部署组件，增删主要依赖时同步维护。
- **懒加载 chunk 失效兜底**（`router/index.ts` 的 `router.onError`）：部署脚本会 `rm -rf web-dist/assets` 再解包新产物，**发版前打开的页面**持有的旧哈希 chunk 全部消失；此时请求老 chunk 会被 Nginx 的 SPA 规则回吐 `index.html`（`Content-Type: text/html`），动态 import 因 MIME 不符而 reject，vue-router **中止导航、页面原地不动**，用户以为按钮失灵（2026-08-06 发版后实测复现，当时顶栏的退出按钮首当其冲）。兜底逻辑识别到 chunk 加载失败即带目标路径硬跳转一次，sessionStorage 打标防死循环，导航成功后清标。**新增懒加载路由无需额外处理；但不要删掉这段 onError**。
- 通用组件优先复用 `src/components/`（`AppTable`、`AppPagination`、`AppActions`、`AppChart`、`AppStatCard`、`FilterMoreToggle` 等）与 `src/composables/`（`useDict`、`useClientPager`、`useResponsive`、`useTour`、`useAutoScroll`），**禁止在页面内重复造轮子**。
- **`useAutoScroll`（列表超高自动滚动 + 悬停暂停）**：首页交期待办和近期外发回厂表格在用；通知公告页签是最新 10 条的无表格线自定义列表，**刻意不自动滚动**。自动滚动默认统一为数据大屏原速度 **22px/s**；管理员可在「系统配置 → 滚动速度」分别调整首页交期待办、首页近期外发回厂、大屏逾期未发货、大屏近期外发回厂、系统更新日志共五项（5～60px/s）。速度通过响应式参数传入 `useAutoScroll`，配置更新后不得要求重新构建；大屏免登录入口由大屏数据接口一并返回两张列表各自速度。`useAutoScroll` 统一监听系统 `prefers-reduced-motion`，开启「减少动态效果」时所有调用方停止滚动，运行中切换设置也立即生效，页面不得各自缓存一次媒体查询结果。表格不再固定露 10 行，按「表格实际顶部 → 视口底部」剩余高度动态换算为 **4～30 个完整行**（表头 33.8px、行高 31.8px），并扣掉底部说明、卡片与主区内边距，浏览器缩放/窗口变化时重算。接口 `TOP_LIMIT` 2026-09-25 由 10 放宽到 **100**，超过当前可见行数即轮播。两张卡片的「产品名称」列（2026-09-26 取代「产品型号」）取订单产品名称，仍走 `withRailSuffix` + `railNameSuffixOf`（分体行带形态），订单没填时回落产品型号；**入库单整品行已改为直接打印订单原文，不再与首页共用这套补词口径**。⚠️ 右卡外发回厂原先显示的是部件组型号（外轨/中轨/内轨），改名称后同一产品的各部件回厂行名称相同。**可见行数与返回条数刻意不等**——原先两者都是 10，列表从来滚不起来；上限封顶 100 是因为 el-table 每行都是真实 DOM，放开全量会随数据增长拖慢首页，完整清单去台账看）。传入「解析滚动元素」的函数而非元素本身——el-table 的滚动元素是 `.el-table__body-wrapper .el-scrollbar__wrap`，数据/页签切换会重建，取一次存下来会失效。滚动位置由 composable 自己累加后写 `scrollTop`，**不要改成每帧读 `scrollTop` 再加**：慢速下每帧位移不足 1px，浏览器取整后原地不动。
 - **只向下滚、到底停顿后跳回顶部，不要再改回「回卷」**（2026-08-13 修）：原实现到底后原速倒着往回滚，看着像录像倒放、同一批行来回扫两遍，使用方直接当成 bug 报了过来。顶部也停顿一次再开滚，否则跳回瞬间就滑走、第一行看不清。
- **新手引导与操作手册是一对，改功能要一起改**：引导（`layout/index.vue` 的 `TOUR_STEP_DEFS`，el-tour，按业务主线高亮侧栏菜单，步骤按用户可见菜单动态过滤）与手册（`apps/web/public/manual.html`，纯静态、按业务时间线分章）**章节顺序一一对应**，引导最后一步就指向手册。**任何改动用户操作方式的功能，必须同步更新手册对应章节**；引导内容大改时递增 `useTour.ts` 的 `TOUR_DONE_KEY` 版本号（当前 `hb_oms_tour_done_v8`）让老用户重看，并在该文件的版本注释里记一行原因。手册链接一律用 `${import.meta.env.BASE_URL}manual.html` 拼，**别写死**（生产 base 是 `/oms/admin/`、开发是 `/`）。
- **首页欢迎横幅的提示文案**（2026-09-25）集中在 [welcome-tips.ts](apps/web/src/views/home/welcome-tips.ts)：17 个内置业务角色归 7 个岗位组，管理员 `SYS_OPR` 与超级管理员 `admin` 共用系统维护类提示，界面新建的自定义角色回落「通用」组；各组均按早上/上午/中午/下午/晚上 5 个时段配置（深夜统一提醒休息），多角色按 `GROUP_PRIORITY` 取第一组。带实时数字的文案取首页看板已加载的统计数；**看板数据未返回或无 `stat:dashboard` 权限时必须传 null 回落纯文字**——拿初始的全 0 去拼会先闪一句「没有逾期」再跳成真实数。新增内置角色时记得在 `ROLE_GROUP` 里归组。
- **首页中段双卡**（2026-10-20）：固定插在四张汇总卡与底部待办双卡之间，原有区块布局不动；仅在 CSS 视口至少 **1600×901** 时显示，典型笔记本/小屏（1366×768、1536×864、1920×900）整块不渲染、也不请求交付风险接口。大屏桌面端为 `16/24 + 8/24` 分栏——左侧「常用功能」约占 2/3，右侧「交付风险分布」约占 1/3。卡片固定高 **236px**（2026-10-21 再减去一行首页列表约 32px 的高度），快捷按钮固定为 **85×85px 正方形**并在六列间均匀分布；六列整体居中，宽屏时水平间距与按钮宽度同为 85px。标题仍沿用首页待办卡的 **14px** 字号基准，按钮与图例正文可用 12px。左侧「常用功能」为 2×6 入口（订单管理、外发登记、装配管理、生产入库、销售出库、订单台账、产品汇总、呆滞品、成品库存、用户管理、通知公告、系统配置），无权限一律保留并原生禁用，同时在按钮右上角显示红圈、白底、红色横杠的禁行标志；入口默认透明，仅悬浮或键盘聚焦时显示状态底色；装配管理固定用 Tabler 的交叉工具图标 `IconTools`，销售出库固定用货车图标 `IconTruckDelivery`；入口与双卡标题图标统一用 `@tabler/icons-vue` 的方形 SVG，图标槽必须固定等宽等高，禁止退回 Element Plus 近似图标或用字符/CSS 图形代替。右侧「交付风险分布」按进行中**订单**去重且三类互斥（同单逾期优先，其次未来 7 天临近，剩余正常）；标题右侧的近 30/60/90 天周期与自定义下单日期范围**互斥传参**，选周期时日期框同步显示该周期实际起止日，手动改日期范围后周期显示「自定义」，清空日期范围回落并显示近 30 天；自定义范围最长 366 天且不得晚于业务当天；「较上期」始终对比所选范围之前紧邻的上一等长窗口。不得把待办列表的产品行总数混进圆环，否则三类之和会与中心订单数不一致。
  - **交付风险卡片视觉口径**（2026-10-21）：图例中的三项数量必须直接使用对应圆环扇区色；圆环、图例名称与右侧数量/比例压缩间距后整体水平居中，禁止让数值贴住卡片右缘。圆环中心「进行中订单」用 11px 常规字重。底部三等分区各自把「状态图标 + 数量/标签两行块 + 较上期走势」作为一个整体水平居中，走势在数量/标签组合的右侧垂直居中并使用常规字重，禁止再用 `space-between` 把同一分区的两端内容推散。底部圆形图标固定 36px、内部 Tabler 图标 21px。
  - 管理员与超级管理员的欢迎主标题使用「X先生/女士 + 时段问候，欢迎回来」；姓名若仍是「管理员 / 系统管理员 / 超级管理员」等角色占位名，因无真实姓氏可取而回落为「时段问候，欢迎回来」，**不要直接拿角色名当姓名称呼**。其他用户仍显示「时段问候，姓名称呼」。
 - **横幅配色跟随主题色**（2026-09-26）：竖条/徽章/渐变/问候语都取 `--hb-primary-rgb`（`applyThemeColor` 写入的主色 RGB 分量，供 `rgba(var(--hb-primary-rgb), a)` 叠透明度）；时段只决定图标（日/月）与提示文案，**不要再按时段换色**。
 - **横幅中部舞台** `.welcome-stage`（2026-09-26）：flex 占满欢迎词与日历按钮之间的空位、负外边距铺满横幅高度、自己裁剪溢出——放大了也盖不到文字，空位窄时两端被裁而不是压扁。里面两层：
   - [WelcomeRailArt.vue](apps/web/src/views/home/WelcomeRailArt.vue)：两支三节滚珠滑轨（SVG），照真实产品画、镀锌亮银本色（**不跟主题色**）：一支开口面（C 型槽、黑色钢珠保持架、尾端带弹簧的灰色阻尼器），一支安装面（凸形安装窗 / 圆孔 / 方孔 / 腰形孔）；内轨端部平口、不画挡块；中/内轨以 14 秒为周期各自向外缓慢伸缩；两支中间是一个镀铬隐藏式橱柜铰链（翼片两孔 / 铰杯 / 带窗护盖 / 连杆 / 臂身 / 腰形孔底座，照实物 3/4 视角）（以上均为使用方逐项要求）。⚠️ 它必须**绝对定位、上下贴边**：放在文档流里 SVG 会先按空位宽度铺满、再按 viewBox 比例反推高度，把横幅撑高（曾撑到 110px）；
   - [WelcomeFireworks.vue](apps/web/src/views/home/WelcomeFireworks.vue)：Canvas 粒子烟花（火箭拖尾升空 → 彩虹牡丹 / 双色牡丹 / 变色菊 / 爆裂金柳 / 环形，重力 + 阻尼 + 拖尾 + 临熄闪烁），仅 `cal.todayHoliday`（整段法定假期每一天）时挂载；卸载即停 rAF，粒子封顶 800。每颗火星 = **预渲染发光贴图**（按色相缓存的径向渐变）+ 近白亮芯，色相满饱和——浅色横幅上要靠它才显得艳；**不要改用 `shadowBlur`**，几百颗火星逐颗模糊会明显掉帧。
   - 两者都 `aria-hidden`、不接收鼠标，「减少动态效果」下滑轨静止、烟花不放，≤768px 整个舞台不画。SVG 里要用 CSS 变量取色时走 `style`，**`fill`/`stroke` 属性里的 `var()` 不生效**。
 - **节假日判定看 `Holiday.getTarget()`**（[calendar-info.ts](apps/web/src/utils/calendar-info.ts)）：`HolidayUtil` 对整段放假的每一天都返回节日名（中秋放 3 天，三天都叫「中秋节」），只有 `target === 当天` 才是节日正日。正日显示「今天是中秋节」，假期其他天显示「中秋节假期 · 第 N 天」，「下一个节日」跳过当前这段假期（2026-09-26 修：八月十六仍显示「今天是中秋节」）。
- **列表页骨架 `.page` 必须 `flex-shrink: 0`**（全局 `styles/index.scss`，2026-09-25 修）：布局层给 `.main` 的子元素设了 `min-height:0`，不加这行时视口一矮 `.page` 就被压成视口高，其中 el-card（自带 `overflow:hidden`，flex 最小高度随之为 0）会被逐个压扁——筛选卡片内部冒出滚动条、查询条件显示不全（125% 缩放的 1080p 屏即可复现）。正确行为是页面保持自然高度、由 el-main 整体滚动；真要「整页不滚动、内部撑满」的页面自行给 `.page` 设 `height:100%`。
- **查询条件「一行常驻 + 更多折叠」统一用 [FilterMoreToggle.vue](apps/web/src/components/FilterMoreToggle.vue)**（2026-09-25，现役：订单跟踪台账、产品汇总两个页签、订单管理）：常用条件放第一个 el-form 并把按钮放行末，其余放紧随其后的第二个 el-form（`class="filter-bar filter-more"` + `v-show` + `<Transition name="filter-more-fade">`，虚线分隔与过渡样式在全局 `.filter-card .filter-more`）。⚠️ **不要用 `el-collapse-transition`**：它逐帧改 max-height，下方大表格（固定列 + 按内容算列宽 + ResizeObserver）跟着逐帧重排，展开收起明显卡顿。**必须传 `count`**（折叠区生效条件个数）：收起时显示在按钮上，防止列表被看不见的条件筛过却不自知。
- **业务流水默认日期范围由系统配置控制**（2026-11-02）：`t_system_config.default_date_filter_enabled` 在「系统配置 → 查询设置」维护，**默认关闭**。关闭时，订单管理、外发管理、装配管理、成品出入库、产品汇总、通知公告、操作日志及外发/成品/期初订单选择器首次进入与「重置」均不带日期条件，查询结果按页面其它筛选条件取数；启用后，单据日期 / 下单日期 / 回厂日期 / 发布时间 / 操作时间统一调用 `recentSixNaturalMonthRange()`，取含当前月在内最近六个自然月（起点为当前月月初往前推 5 个月、终点为业务当天），订单交期类页面与选择器统一调用 `ledgerDeliveryDateRange()`，取上述起点至业务当天六个月后的同日（目标月无同日则取月末），让未来交期可见。页面汇总、导出预检与实际导出必须复用页面当前范围，不得各算一份；用户仍可清空或改宽范围。开关只在页面初始化或用户点击「重置」时读取，配置变化不得突然覆盖当前查询。前端统一走 `useDefaultDateRange()`，禁止各页自行判断开关。**三个例外**：产品汇总「期间进销存」必须明确统计期间，始终默认近六个自然月；从首页待办精确定位台账 `orderProductId` 时清空默认交期；呆滞品管理始终默认全量，用户主动选日期后才筛流水。
- **实际业务发生日期允许历史补录、禁止未来日期**（2026-11-02）：外发回厂 `back_date`、生产入库 / 销售出库 `doc_date`、呆滞品库存变动 `flow_date`、装配实际完成 `actual_date` 及期初日期，新增时默认 `businessToday()`，但用户可选择今天或更早日期以如实补录，前端用 `disableFutureBusinessDate` 禁选未来，服务端必须用 `assertBusinessDateNotFuture` 兜底，不能靠页面禁选代替校验。装配实际完成允许留空保持计划中，待发生后再填；编辑时可纠正日期或清空，但退回计划中不得使入库额度为负。**唯一固定当天的现役业务动作是红字冲销**：点击即生成并立即生效，前后端按当天处理，服务端用 `assertBusinessToday` 校验。查询/月份条件、订单交期、装配计划日期等预计日期不受“不能晚于今天”约束；订单下单日等明确已发生日期继续按各模块既有规则限制未来日期。
- `AppTable` 约定：序号列自动排在最后一个功能列（expand/selection）之后；展开列需显式 `fixed="left"` 才不会被固定列挤到中间。
- **固定表头的列表布局**：业务列表页共用 `.page--table-viewport`、`.table-viewport-card` 和 `<app-table viewport>`；有页签时给 `el-tabs` 加 `.table-viewport-tabs`，页签面板使用 `.page.page--table-viewport`。表格按主内容区剩余高度滚动，横向溢出时分页上方常驻横向滚动条。筛选、汇总、工具栏、提示与分页按内容自然展开，极矮视口保留主内容区滚动。筛选和翻页通过 `useTableViewport` 回到表格第一行并保留横向位置。
- **列表页切换保留筛选和分页**：分页菜单使用显式组件名并加入 `layout/index.vue` 的 `CACHED_PAGES`。缓存上限随白名单调整；返回列表时按当前筛选和页码刷新，重新筛选、重置或变更每页条数从第 1 页查询。订单台账从首页精确定位产品时使用独立条件，回到普通台账时恢复原有查询状态。
- **所有业务列表表头必须支持按列宽自动换行**（2026-11-11）：Element Plus 表格统一由 `apps/web/src/styles/index.scss` 的 `th.el-table__cell .cell` 控制，页面展开区等原生表格统一由 `.page table th` 控制；禁止页面再用 `white-space: nowrap` 锁死表头。数据行仍保持单行省略并通过 `show-overflow-tooltip` 查看完整内容，表头换行不得顺带改动数据行展示口径。
- **只读展开子表样式**：订单跟踪台账、订单管理、产品汇总共用 `styles/index.scss` 的 `.app-table-detail`，子表字号小于主表、列头使用常规字重，按内容定宽，跟随横向滚动贴住左侧。
- **订单表单「出口国家」下拉的国旗必须靠 [flag-preload.ts](apps/web/src/utils/flag-preload.ts) 在进页面时预热**（271 面 4x3 约 1.9MB，其中 142 面带纹章的超过 Vite 内联阈值、要真发请求；实测 8 并发本地也要 1.2 秒）。下拉用 `el-select-v2` 虚拟滚动，**不要为了「让国旗都显示」改回全量渲染**——那只是把「滚到哪行请求哪行」换成「打开面板一次全发」，第一次打开照样一片空白格，还额外背上 250 个 DOM 节点的卡顿。图在不在取决于请求何时发出，与渲染多少行无关。预热另有两个坑：URL 必须从**已生效的 CSS 规则**里现取（写死路径或用 `import.meta.glob` 都会与 CSS 实际引用的 URL 不一致，缓存命中不了）；**只取 4x3**，连 1x1 方形变体一起取会让下载量翻倍到近 4MB。
- **全局 tooltip 限宽必须写成 `.el-popper.el-tooltip:not(.is-pure)`**（[styles/index.scss](apps/web/src/styles/index.scss)，2026-10-05 修）：EP 的下拉 / 级联 / 日期面板同样由 el-tooltip 渲染、同样带 `el-tooltip` 类，只是多一个 `is-pure`。不排除时它们也被卡在 ~360px——日期区间面板（646px）溢出弹层，靠近视口右缘时溢出视口、body 冒横向滚动条（数据大屏实测：一点日期框整页上移）。生产BOM 客户下拉那段 `max-width: none` 补丁是同一根因的旧症状。
- **Element Plus 组件的全局默认行为一律在 `main.ts` 统一覆盖，禁止各页面逐处重复写**（个别场景可在组件上显式传值反转）。现役三项：
 - `el-dialog` 默认 `close-on-click-modal=false`（防误点遮罩丢表单数据）——直接改 props 默认值；
 - `el-tooltip` 的 `content` 按「1. / 2、」数字序号自动换行（[utils/tooltip.ts](apps/web/src/utils/tooltip.ts) 的 `patchElTooltip`）；
 - `el-input` 默认 `clearable`（[utils/input.ts](apps/web/src/utils/input.ts) 的 `patchElInput`），textarea / 密码框 / 带 `#suffix` 插槽的输入框自动跳过。
 - 后两项的做法是**用同名组件覆盖全局注册**（`app.component('ElInput', 包装组件)`）而**不是** mutate `ElInput.props`：EP 内部的日期选择器/级联选择器等是直接 `import ElInput` 的，不走全局解析，覆盖注册才能只作用于模板里直写的标签、不波及它们自带的清除逻辑。包装组件必须 `inheritAttrs: false` + 用 Proxy 把实例成员 `expose` 出去，否则页面 `inputRef.focus()` 这类调用会失效。
- **数据库运维页签**（2026-11-14）：位于「系统管理 → 系统配置 → 数据库运维」，复用 `system:danger` 且服务端必须再校验唯一内置 `admin` 账号与超级管理员角色。第 1～5 项只能执行服务端白名单固定动作（MySQL 退出无人值守更新、systemd 启停超时与失败重启、每分钟双探测自愈、就绪探测/503 友好降级、生产服务器内部监听），**禁止接收命令、脚本或服务器路径**；第 1、2、3、5 项必须按当前状态提供启用/停用，停用时只能删除带 OMS 标记的固定托管文件，同名非托管文件一律拒绝删除。限制生产服务器内部监听前必须拒绝外部活动连接、校验 MySQL 配置，`DB_HOST` 必须明确为 `127.0.0.1` 或 `::1`，生成的 `bind-address/mysqlx-bind-address` 必须与其完全相同，禁止接受解析结果不确定的 `localhost`；启用或停用后均延迟重启，让响应与审计先落库。第 6 项分为「手动备份到本机」与「自动备份到服务器」：手动模式用临时 0600 凭据执行 `mysqldump`，完整导出当前 OMS 库的结构与数据（含触发器/事件/存储过程），再封装为带数据库名、`Asia/Shanghai` 起止时间、SHA-256 摘要及 HMAC-SHA256 签名的 `.hbomsbak`，下载完成或中断即清理服务器临时文件；自动模式只允许配置每日全量时间（默认 06:00）与增量日志间隔（默认 30 分钟），由两个固定 systemd timer 运行——全量仍生成同格式签名包并带 binlog 起点，增量必须使用 MySQL 原生 binlog 轮转与归档，严禁按业务表更新时间拼伪增量。首次启用（以及停用或重新启用）时可能因应用 binlog 配置受控重启一次 MySQL；日常全量备份、增量日志归档、过期文件清理及计划时间调整均不得重启数据库。由 OMS 首次启用的 `log-bin` 必须在受限配置中持久记录其托管状态，后续只改计划时不得因运行时 `log_bin=ON` 而误删配置或触发重启。自动备份固定写入服务器受限目录，配置/凭据 0600，不向页面暴露或接受服务器路径；全量压缩与签名均流式处理，binlog 用文件复制，手动/自动任务共用跨进程锁避免并发。每次任务后清理约 48 小时前的归档，同时至少保留最近 2 份成功全量；**增量清理按依赖而非只看时间**——仍保留的全量（签名清单 binlog 起点 + 状态文件基线）之后的同前缀日志一律不删。增量归档必须「`.part` 上算摘要并写元数据 → 最后 rename」，已有日志缺 `.json` 时按源文件 mtime 补写；还原 worker 必须在导入前作废旧链（回滚分支同样不能跨接），成功提交后的收尾失败只记日志、不得触发回滚；MySQL 源 binlog 同样配置约 48 小时过期。签名密钥 `DB_BACKUP_SIGNING_KEY` 必须保持稳定，跨服务器迁移时须安全同步。定时器下一次触发时间统一读取 `systemctl list-timers --output=json` 的绝对微秒值，禁止只读 `NextElapseUSecRealtime`（`OnUnitActiveSec` 增量定时器只提供 monotonic 值）；页面「下次增量」按绝对时间逐秒倒计时，归零后主动刷新状态，自动备份子卡的正文与数值均使用常规字重。第 7 项只用于系统迁移或数据库不可逆损坏等极端灾备：上传文件先落 0600 临时目录，签名包必须验证签名/摘要/目标库/SQL 完整性/转储完成时间，旧 `.sql.gz` 必须再交叉核对固定文件名时间；确认页用红字显示可信备份时间点并要求输入“还原数据库”。启动后用独立 systemd 任务先完整备份当前库，再开启全局维护闸门、还原、迁移、重启与就绪探测；失败自动回滚操作前备份，回滚失败则保持维护模式等待人工处理。恢复进度只通过高熵请求头令牌读取，任何接口都不得接受服务器路径或命令。不得把数据库密码写进命令行/日志，共用客户端凭据文件只能写各调用工具均支持的选项，巡检连接超时由外部 `timeout` 控制。HTTPS 安全上下文可由 File System Access API 选择本地保存位置，HTTP 必须明确回退为浏览器下载路径，禁止宣称网页能绕过浏览器指定任意本地目录。
  - **页面布局**（2026-11-15）：上方集中展示安全提示、数据库与运行环境；下方为左侧运维菜单、右侧当前项目内容，一次只展示第 1～7 项中的一项，默认进入最常用的「数据库备份」。菜单必须同步显示各项状态；升级或还原任务运行时自动切换到对应项目。≤900px 时菜单改为横向可滚动布局，禁止隐藏项目或重新堆叠全部卡片。
  - **服务器恢复点与连续增量还原**（2026-11-14）：自动全量包使用 V2 签名元数据记录 `binlog file + position + recoveryChainId`，每份增量归档必须带同一链标识、基线文件、大小、SHA-256 与 HMAC；旧 V1 最近全量可从 SQL 内的 `CHANGE MASTER` 注释和自动备份状态兼容识别，其余旧全量仅作全量还原。页面按恢复点聚合展示，不把大量 binlog 当作可独立选择的备份：支持恢复到最新连续归档、全量之后且最晚归档之前的指定上海时间、或仅全量。服务端只接受签名派生的不透明恢复点编号和固定模式，执行前在跨进程备份锁内冻结全量/增量文件并再次逐个校验；必须从全量坐标起按序应用全部日志，任何缺号、链不一致、签名/摘要/大小错误均拒绝，禁止接受服务器路径或跳选单个增量。worker 先做操作前安全备份，再关闭恢复会话的 `sql_log_bin` 导入全量，用 `mysqlbinlog --start-position --skip-gtids --disable-log-bin` 按库回放，指定时间另加 `--stop-datetime`（固定 `TZ=Asia/Shanghai`），随后迁移、运行 `verify:ledger`、重启与就绪探测；失败沿用完整回滚，成功后先作废旧自动备份基线再触发新全量，严禁后续增量跨越还原操作接入旧链。“最新可用”只表示技术链完整，不保证错误业务操作不存在，误删场景必须选事故前时间。
  - **受控数据库升级**：第 1 项同时展示 `SELECT VERSION()` 运行版本、实际安装包、当前软件源候选版本与软件源缓存时间；“可用版本”只代表生产服务器当前已配置软件源，不得宣称为官网全局最新版。页面只允许同一 `major.minor` 版本系列内的补丁/安全更新，跨系列候选只能提示专项评估并禁用升级。刷新软件源与升级均是固定白名单动作；启动升级必须再次比对页面确认的目标版本，执行 APT/DPKG 占用、磁盘、`mysqlcheck --check-upgrade`、完整逻辑备份等预检，并要求输入“升级数据库”。任务由独立 systemd 进程执行，阶段状态写 0600 文件并使用一次性高熵凭证轮询，MySQL 重启期间不得依赖数据库鉴权；升级期间复用全局维护闸门暂停业务访问。正式安装前若候选版本漂移必须停止；软件包安装一旦开始，后续任何异常都必须继续保持维护模式等待服务器运维核验，且不得尝试 APT 不支持的原地降级。成功任务的升级前安全备份与状态保留七天后由固定定时任务清理，异常任务保留待运维核验，不对页面暴露服务器路径。
- 主题：侧栏固定深色（底 `#1E293B`、logo 区 `#16202E`、子菜单 `#192433`、hover `#263349`、激活 `#1C3462` + 左侧 4.5px `#165DFF` 竖条），标题行下分隔线 `#334155`；「更换主题」只影响 Element 主色，不改侧栏配色。桌面端视口高度 ≤900px 时侧栏启用笔记本紧凑行高（一级 48px、二级 44px，折叠后的浮层菜单同步），字号不缩小；手机端与高屏桌面保持默认行高。

---

## 二、权限体系（唯一事实源）

`apps/server/src/modules/system/permission-manifest.ts` 是全部权限点（菜单/按钮）的 SSOT：

- 应用启动时自动 upsert 到 `t_permission`、回填 parentId、并补授 admin，**新增权限点/改名/改父级都无需写迁移 SQL**（但授予非 admin 角色仍需迁移 SQL）。
- 后端新增 `@RequirePermissions('xxx')` 或前端 `v-permission="'xxx'"` 时，必须在该清单登记。
- **前端按钮无权限时一律「禁用置灰」，不隐藏**（2026-08-13 起，`v-permission` 的默认行为即禁用；`.disable` 修饰符等价保留，仅为兼容既有写法）。藏起来会让用户以为系统没这功能，转而问同事或提工单；留个灰按钮他就知道该去找管理员要权限。工具栏按钮数量也不再随角色变化。
 - 禁用实现用**原生 `disabled` 属性**而非「捕获阶段拦 click」：事件到达目标元素后，该元素上的 capture 与 bubble 监听器同在 AT_TARGET 阶段按注册顺序执行，Vue 的 `@click` 在渲染时就绑好、早于指令 `mounted`，拦截器根本轮不到先跑。非表单标签（disabled 对其无效）才回落 `pointer-events:none`。
 - 因此**别再给 `v-permission` 加 `pointer-events:none` 的"双保险"**：它会连 `cursor:not-allowed` 一起废掉，用户点上去毫无反馈。
 - `.hide` 只留给「禁用讲不通」的容器型元素，如系统配置的「数据库运维」`el-tab-pane`。有角色和权限双重条件的「危险操作」页签用 `v-if` 同时判断，两者都须在服务端校验。
 - **禁用是引导，不是防线**：服务端守卫才是（§2.1），API 可直调。
- `perm_type`：1=菜单 2=按钮；菜单节点的 `component` 对应前端 `src/views/` 下的组件路径。
- `access_type`：0=操作 1=查看，缺省由 `accessTypeOf()` 按「菜单=查看、按钮=操作」推导；**按钮型的读权限点必须在清单显式写 `access_type: 1`**（现役两个：`stat:dashboard`、`stat:screen`），否则角色权限树的「仅授只读」漏掉它、服务端的同页读权限补齐也认不出它。
- 现有菜单树（2026-08-07 调整后）：
  - **订单跟踪台账(4)** —— 一级叶子菜单，系统核心产出
  - 生产管理(5)：订单管理、外发管理、装配管理
  - 工艺管理(6)：开单信息、**生产BOM**（2026-08-14，口径见 §5.6 生产BOM块）
  - **物料管理(7)：成品出入库、成品库存、呆滞品管理、部件台账、期初录入** —— 成品库存口径（单据 + 结存）、呆滞品独立台账、部件半成品台账与上线期初
  - **统计分析(8)：产品汇总** —— 财务用的跨订单「产品视角」汇总查询（2026-08-14，口径见 §5.6 产品汇总块）；**不预置给内置角色**，由管理员按需授权
  - 设备管理(9)：设备信息（2026-08-14 由 8 挪 9，给统计分析腾位）
  - **基础数据(10)：客户资料、供应商、部门信息、岗位管理、职级管理、部件信息** —— 供应商紧挨客户资料（同为往来单位主数据）；岗位与职级紧挨部门信息（同为组织类主数据，且职级是岗位的配套）；部件信息属主数据，与出入库单据不同性质，故归此处
  - **HR人力资源管理(15)：人事档案** —— 员工花名册（基本信息含籍贯/民族/婚姻/政治面貌；教育背景含学历/学历类型/专业/毕业院校/毕业时间；用工与车间属性）；可读部门树；V1 暂不向订单等业务模块对外供数
  - 系统管理(90)：用户/角色/菜单权限/数据字典/**打印模板**/操作日志/**通知公告**/更新日志/系统配置（`system:announcement` 及草稿增删改、发布、撤回、导出回复权限自动授予 `SYS_OPR` 与 `admin`，服务端另做管理员身份硬校验；普通管理员只能删除草稿，内置超级管理员 `admin` 可直接删除发布中或已撤回通告，删除时连同接收/查看与回复记录一并清理，发布中通告同时按撤回广播；`system:print-template` 负责查看，纸型草稿、发布、回退和默认设置复用 `config:update`。**菜单排序改清单 `sort` 即生效**——同步服务会 upsert `sort`，无需迁移 SQL）
- **调整菜单归属只改清单里的 `parent_code` + `sort`，无需迁移 SQL**：`PermissionSyncService` 第二遍对清单中**每一条**（含存量行）无条件 `update({ parentId })`，重启即生效。同理改名/改图标也只改清单。
  - 实例：`finished-stock:print` 2026-08-14 由「打印送货单」改名「**打印单据**」——一个权限点同时管**送货单与入库单**（都是「把这张单据打出来」的能力），改 `perm_name` 即生效，已持有的角色自动获得入库单打印权。
- 一级菜单**可以是叶子**（带 component 无 children）：`dynamic.ts` 按 `component && path` 注册路由、`SidebarItem` 用 `v-else-if="menu.path"` 渲染成普通菜单项，订单跟踪台账即用此形态置顶。
- **权限变更后不需要重新登录**（2026-08-14 核实并订正——旧表述「需重新登录刷新 JWT 权限」是早期实现的遗留）：
  - **服务端是实时的**：JWT 只承载身份，每个请求经 `UserAuthCacheService` 取实时鉴权上下文（60s TTL 内存缓存，角色/权限变更时由业务服务主动 `invalidate*`）。所以接口层面授权即刻生效，停用账号、调数据范围同理。
  - **前端是快照**：按钮与菜单取自登录/刷新页面时的 `GET /auth/profile`。故新按钮要**刷新页面**才可见（`v-permission` 是指令，只在挂载/重渲染时判断）；菜单是响应式渲染的，`store.menus` 一变就更新。
  - **已做静默同步**（[usePermissionSync.ts](apps/web/src/composables/usePermissionSync.ts)，布局层调用）：窗口重新获得焦点时节流（5 分钟）重拉 profile，菜单立即生效并补注册动态路由；有变化才提示，权限被**收回**时给不自动关闭的警告（那种情况用户屏幕上还留着不该点的按钮）。撞 403 时由 `request.ts` 调 `syncOnForbidden` 绕过节流立即同步。
  - **不要用强制下线**（`tokenInvalidBefore` 的 `revokeSessions`）来"让权限生效"——服务端本就实时，下线只会打断正在录单的人。那个能力留给停用账号/离职这类安全场景。
- **内置角色 18 个**（数据范围一律「全部」、`is_builtin=1` 不可删除）：原 16 个岗位角色，另加 `SYS_OPR` 管理员与 `admin` 超级管理员。`SYS_OPR` 仅超级管理员可见、可分配和维护，自动获得除 `ADMIN_ONLY_PERMISSION_CODES`（删除日志、数据库运维）外的全部权限，但没有守卫旁路；`admin` 只属于唯一内置 admin 账号，拥有全权限旁路。上线试单清理入口复用独立的 `config:cleanup`，同时限定上述两类有效身份。
  - **角色不像权限点那样自动同步**：`PermissionSyncService` 只管 `t_permission`，角色是种子数据（只在 `db:init` 跑），**存量库必须写迁移 SQL**。三处需同时改：`seed-data.ts` 的 `ROLES` / `ROLE_PERMISSIONS` / `USERS`、迁移 SQL、前端 `dict.ts` 的 `ROLE_MAP`。另在首页提示 [welcome-tips.ts](apps/web/src/views/home/welcome-tips.ts) 的 `ROLE_GROUP` 里归组（漏了只是回落通用提示，不会报错）。
  - **`admin` 编码不可更名**：`PermissionSyncService.grantAllToAdmin()` 按 `role_code='admin'` 定位，改名会导致 admin 不再自动获得全部权限。
  - **管理员与超级管理员严格分层**：`SYS_OPR` 是内置管理员角色，只有超级管理员能在角色管理中看到、分配和维护；`admin` 是超级管理员，只有 `username='admin'` 可持有。普通管理员不能维护管理员/超级管理员账号，不能查看或修改两个特权角色及 `ADMIN_ONLY_PERMISSION_CODES`；后端服务必须硬拦，前端禁用只作提示。`UserService` 双向校验、`AuthService.loadUserAuth` 过滤历史误绑定，迁移 `migration-admin-role-isolation.sql` 新增管理员角色并清理存量越权关系。**不得退化成“谁绑定 admin 角色谁就是超管”**。
  - **登录锁定必须作为独立有效状态展示**：账号连续 5 次输错密码后锁定 30 分钟，`status=1` 仍只是「未停用」，用户管理列表必须结合 `locked_until > 当前时间` 显示「登录锁定」，并支持按「正常启用 / 登录锁定 / 停用」筛选；页面要在当前列表最近一条锁定到期时自动更新（筛选为「登录锁定」时重拉列表），不能保留过期状态。`POST /system/user/:id/unlock` 复用 `user:update` 权限并由 `UserService` 硬性限定 `SYS_OPR` / `admin`：管理员只能解除普通账号，超级管理员可解除全部账号；解锁清空 `login_fail_count / locked_until` 并记人工更新审计。解除按钮按用户逐行显示 loading、防重复提交；重置密码也一并清锁，避免新密码设置完成后仍需等待。
  - **超级管理员显示名必须明确**：共享包 [admin-role.ts](packages/shared/src/admin-role.ts) 是角色编码、账号与操作人显示名的 SSOT。内置 admin 使用旧占位姓名「管理员 / 系统管理员」时统一规范为「超级管理员」；若填写真实姓名，操作日志与审计快照显示「姓名（超级管理员）」。所有新写入走 `auditDisplayName`，禁止再手写 `user.realName || user.username`。存量库由 `migration-admin-display-name.sql` 按 `user_id / creator_id / updated_by / operator_id` 精确回填历史快照，不得按姓名全表替换（会误伤同名普通员工）。
  - 改角色编码要**原地 UPDATE**而非删了重建：`t_user_role` / `t_role_permission` 引用的是 `role_id`，重建会同时断掉用户分配与权限授权（2026-08-07 迁移即用此法把 salesman/merchandiser/warehouse 迁到 BUS_OPR/DOC_OPR/WH_OPR，绑定完整保留）。
  - 迁移用 `INSERT IGNORE` + `UPDATE` 的 upsert 写法：生产库可能已有管理员在界面手工建的同编码角色（实测已有 `BUS_MGR`），直接 INSERT 会撞唯一键。`status` 不在 UPDATE 之列，保留库中取值以允许临时停用。

> **「货号」展示名已改为「产品代码」**（2026-09-25 使用方要求）：页面标签/列名/占位提示/校验文案、Excel 导出表头与导入模板表头、操作手册一律叫「产品代码」。内部标识（`item_no` / `itemNo`、实体字段 COMMENT）按下方约定保留。部件信息和呆滞品导入按表头读取，均识别旧列名「货号」。部件台账按列位置读取。
>
> **命名稳定性约定**：业务侧改展示名（如「物料信息」→「部件信息」、「工艺信息」→「开单信息」）时，**只改 perm_name / 菜单文案 / 页面标题 / 表注释**；内部标识（表名 `t_material` / `t_process_info`、权限码 `material:*` / `process-info:*`、路由路径、组件路径）保持不变，避免连锁改动与历史数据割裂。
>
> ⚠️ 该约定 2026-08-07 被破过一次并留下真 bug：部件信息由「物料管理」移入「基础数据」时权限码从 `system:material` 改成了 `basic:material`，但控制器守卫仍写旧码，而旧码已不在清单里——授了新菜单的角色打开页面必 403，只是 admin 旁路把它盖住了。2026-08-08 已把守卫与前端 `v-permission` 统一到 `basic:material`，迁移清掉了库里的孤儿行。**改权限码必须全库 grep 一遍守卫与 v-permission**。

### 2.1 查看权限与只读角色（2026-08-08）

**页面读权限 = 该页菜单权限点本身**。各模块的 GET 接口一律用所属菜单码作守卫：`order` / `ledger` / `outsource` / `assembly` / `finished-stock` / `stock-balance` / `part-stock` / `basic:customer` / `basic:process-info` / `production-bom` / `basic:material` / `equipment:info` / `system:*`。只勾菜单时不授予独立按钮权限。订单编辑和删除按 §2.2 判定。

在此之前 hb-oms 的菜单权限点只控制侧栏显隐，**所有业务 GET 接口零守卫**，任意登录账号直接调 API 就能读全厂订单、台账、库存与客户资料——菜单藏起来了，数据没藏。

- **跨页引用型只读接口刻意只要求登录**（各 controller 有注释说明理由）：`/customer/all`（订单/开单信息表单的客户下拉）、`/supplier/all`（外发登记的加工商下拉，投影只回 id/编码/名称）、`/process-info/by-drawing`（订单表单按图号带入）、`/system/material/by-code`、`/system/dept` 与 `/system/dept/tree`（用户管理选部门、角色数据范围）、`/system/dict/type/:type`（全局字典）。挂菜单码会让「录订单的人没有客户资料菜单」直接 403。作为补偿，`/customer/all` 已收窄投影，只回下拉需要的 6 个字段，联系人电话/备注/审计信息不外露。
- **一个接口服务两个页面时用 `@RequireAnyPermissions`（OR）**：`/finished-stock/group-options` 与 `/finished-stock/group-filter-options`（成品出入库 + 期初录入）、`/assembly/inbound-quota`（装配 + 成品出入库）、`/system/menu/tree`（菜单权限页 + 角色分配权限弹窗）。最后一个此前只认 `system:menu`，导致「只能管角色、不能改菜单」的管理员打不开分配权限弹窗。
- **前端业务配置** `GET /system/config/features` **刻意只要求登录、不挂菜单权限点**（同上一条的跨页引用型只读接口）：各业务页开局都要读它决定字段显隐、单位换算与自动滚动速度，挂 `system:config` 会让所有业务页 403。只返回非敏感界面配置，不含业务数据。详见 §5.7。
- **数据大屏两个入口**：`GET /screen/data` 由 `stat:screen` 管控（按钮型读权限、不预置角色），订单相关数据执行 §2.3；`GET /screen/public-data` 是 **`@Public()` 免登录接口**，凭请求头 `X-Screen-Key` 访问码放行，供车间电视显示全厂数据。访问码只存 SHA-256 摘要，可重置或关闭。
- **首页看板** `GET /dashboard/summary` 由 `stat:dashboard` 管控（容器 `stat` 是 perm_type=2 的根节点，`buildMenuTree` 只取 perm_type=1 故侧栏不受影响）。迁移已补授全部存量角色、行为不变，可按角色收回；前端无该权限时**不发请求、不弹 403**，欢迎区与日历照常显示。
- **`RoleService.normalizePermissionIds` 服务端兜底**（放后端而非只靠前端勾选，API 直调同样造不出半残授权）：① 父链补齐——缺父级会让 `buildMenuTree` 断链，出现「权限在、菜单不显示」；② 同页读权限补齐——授了菜单 M 下任一按钮，就补上 M 下所有 **perm_type=2** 的 access_type=1 点，杜绝「页面能开、列表接口 403」。
  > ⚠️ **规则②必须限定 perm_type=2**。菜单节点自身也是 access_type=1，不限定的话「系统管理」下清一色兄弟菜单，只授「数据字典」会被连带补上用户管理/角色管理/菜单权限——**静默越权**（hb-mes 曾真实踩过）。兄弟菜单是各自独立的页面，必须逐个授权。
- **角色分配权限树改为 `check-strictly`（父子勾选互不联动）**：旧版默认级联下勾中「订单管理」会连带勾上其下全部增删改按钮，「只读订单页」这种授权在界面上**根本表达不出来**。节点带「查看/操作」标签，并提供「全选 / 仅授只读 / 全部清空」。回显也随之改为库里存什么勾什么（不再过滤叶子节点）。

### 2.2 业务记录修改权：创建人 + 主管角色 + 数据范围（2026-09-26）

**订单编辑与删除**按账号身份和订单归属分别判定。具备 `order` 菜单权限时，订单创建人可编辑、更正本人创建的订单。指定账号、管理员 `SYS_OPR` 和内置超级管理员可编辑、更正和删除全公司订单。创建者身份本身不授予整单删除权，被下游引用的订单仍禁止删除。超级管理员在「系统配置 → 数据权限」可设置或清空一个额外指定账号。`OrderService` 在列表分别返回 `canModify`、`canDelete`，在详情返回 `editGuard.canEdit`，写事务内再次核对授权和归属。旧的 `order:update`、`order:delete` 角色权限由 `migration-order-editor.sql` 清理。订单台账等其它模块的查看范围按 §2.3 执行。

外发、装配和成品出入库记录的规则如下：

> **能改 = 记录创建人本人，或（属于该模块的主管角色 且 记录创建人的部门落在该主管角色的数据范围内）；管理员与超级管理员均不例外。**

| 模块 | 受限动作 | 主管角色配置列（缺省） |
|---|---|---|
| 外发回厂记录 | 修改、删除 | `outsource_edit_roles`（`PLN_MGR` 计划经理） |
| 装配批次 | 修改、删除 | `assembly_edit_roles`（`PLN_MGR,PROD_MGR`） |
| 成品出入库单 | 草稿的编辑、**确认**、作废、删除及作废单据的删除；红字冲销是新开单，不受限 | `finished_edit_roles`（`PLN_MGR`） |

- **唯一判定点** [record-ownership.service.ts](apps/server/src/common/services/record-ownership.service.ts)（CommonModule 全局导出）：`assertCanModify` 写接口硬拦、`canModifyMany` 列表批量出 `canModify`、`editorsText` 出「创建人（张三）或计划经理」提示。**禁止各模块另写一份判定**；
- **角色的「数据范围」只约束主管修改权**。订单查看独立执行 §2.3，仓储、计划等跨部门岗位仍按原模块权限查看数据；
- 数据范围取**主管角色自己的**范围（多个主管角色取并集），**不用**登录态里合并过的 `user.dataScope`：`auth.service` 按数值取最小合并，而 2 本部门 比 3 本部门及下级 范围更小，合并结果不可靠；创建人部门取其**当前**所在部门（`t_user.dept_id`）；
- admin 能绕过接口守卫（`PermissionGuard` 放行），**绕不过本服务**——要让管理员能改就把 admin 加进主管角色；
- 主管角色**还须持有对应按钮权限**（接口守卫先判）：`migration-record-edit-roles.sql` 给计划经理补授 `finished-stock:update/confirm/cancel`；全新安装时主管的业务按钮权限由管理员按需授予；
- 前端：外发管理、装配批次页、成品出入库列表按行 `canModify` 禁用按钮并悬浮提示。成品草稿编辑页无权时顶部红色只读提示、保存禁用；
- 主管角色在「系统配置 → **数据权限**」页签多选维护；E2E 见 `e2e-record-ownership.mjs`（外发 / 装配 / 成品）。

### 2.3 跟单员订单可见范围

- 内置跟单员 `DOC_OPR` 只能查看本人创建的订单，以 `t_order.creator_id` 与当前账号 ID 判定；没有创建人 ID 的历史订单仅向具备全量查看范围的账号显示。订单上的业务员与跟单员文本用于业务展示与筛选。
- 兼任其他普通角色仍按本人范围查询；兼任业务经理 `BUS_MGR`、管理员 `SYS_OPR` 或有效超级管理员的账号按模块权限查看全量。根据 §2.2 指定的订单维护账号在订单管理及其导出中可查看全量。
- 服务端在分页、汇总、导出与按 ID 读取前应用同一归属规则。台账、首页订单统计、产品汇总与下游流水按关联订单限定范围。含多个订单的成品单据仅在全部明细均归本人时可见，以保持凭证完整。重试下游写入时，回传已存结果前须按当前身份重新核对订单范围。
- 跨订单的库存盘点和全厂操作日志要求全量订单查看范围。

---

## 三、数据库迁移规范（重要）

TypeORM `synchronize=false`，**所有表结构变更必须走手写 SQL 迁移**，流程：

1. 在 `apps/server/scripts/sql/` 新建幂等的 `migration-*.sql`（可重复执行不报错，建表用 `CREATE TABLE IF NOT EXISTS`，加列/加索引用存在性判断）。
2. 在 `apps/server/scripts/db-migrate.ts` 的 `MIGRATIONS` 数组**末尾**登记（顺序即执行顺序），并在结构验证段 `expectedColumns` 为新表/关键新列补充校验项。
3. 同步更新 `apps/server/scripts/sql/01-schema.sql`（供全新安装 `db:init` 使用），列定义必须与迁移 SQL **完全一致**。
   - ⚠️ **写删列迁移时必须回头加固前序迁移**（2026-08-07 连踩两次）：`db:migrate` 每次跑**全量清单**，某列被删后，早先引用该列的迁移语句（UPDATE / MODIFY COLUMN）会在下次执行时报 `Unknown column` 而中断整条流程——本地能过是因为那次列还在。删列前把前序迁移里所有引用该列的语句改成「`information_schema` 判存在 → `PREPARE`」。
   - 注意 `IF(cond, 0, (SELECT … col …))` **挡不住**：MySQL 在**预处理阶段**就解析子查询的列名，条件为假照样报错，整条查询都得进 `PREPARE`。
   - 删列迁移应设**安全闸门**：命中会丢数据的情形就中止而不是照删。普通脚本里不能用 `SIGNAL`（仅存储程序可用），用「让预处理语句 `SELECT * FROM \`中止原因写成表名\`」制造报错，报错文本即提示语。
   - 删列后同步：`expectedColumns` 移除该列、`forbiddenColumns` 加上它（盯住不得被旧版 schema 重建复活）。
4. 生产升级由 `deploy/deploy-oms-app.sh` 自动执行（无库跑 `db:init`、有库跑 `db:migrate`），**不要在部署脚本里手抄第二份迁移清单**（hb-mes 曾因此漏跑迁移）。

现有迁移清单见 `db-migrate.ts`（**数组本身即权威清单，顺序即执行顺序**；此处不再复述条数，历史上这个计数反复过期）；现役业务表：`t_order` / `t_order_product` / `t_order_part_group` / `t_order_part` / `t_outsource_part` / `t_assembly_batch` / `t_finished_doc` / `t_finished_item` / `t_finished_balance` / `t_dull_stock` / `t_dull_stock_flow` / `t_part_balance` / `t_part_adjust` / `t_customer` / `t_supplier` / `t_position` / `t_job_level` / `t_process_info`(+history) / `t_production_bom` / `t_production_bom_item` / `t_material` / `t_equipment_info` / `t_department` / `t_dict` / `t_changelog` / `t_system_config` / `t_no_sequence` / `t_file` / `t_operation_log` / 权限体系五表。

> **更新日志随发布写入**（2026-09-26 起）：`t_changelog` 平时在界面维护，没有种子数据；要让某次发布的更新说明随部署同步出现在生产，就写一个 `migration-changelog-vX.Y.Z.sql`，`INSERT … SELECT … WHERE NOT EXISTS (同版本号 + 同标题)`，重复执行不会插第二条（首例 v1.1.0）。
> 自 v1.4.0 起，每次发布只初始化一条版本记录，按版本号判重。管理员在后台编辑标题或正文后，后续部署保留已保存的记录。v1.5.0 的发布记录涵盖成品出入库组合查询和报表对账导出。
>
> **首页「系统更新」弹窗**（2026-10-05）：每轮发布后用户首次进首页时弹出未读更新（[ChangelogNoticeDialog.vue](apps/web/src/views/home/ChangelogNoticeDialog.vue)），明细复用 `useAutoScroll` 缓慢滚动、悬停暂停；弹窗外层 `el-dialog__body` 禁止滚动，只由正文层滚动，正文隐藏原生滚动条但保留滚轮/触控滚动。自动滚动到底后短暂停顿并跳回顶部继续循环，弹窗使用 500ms 短停顿，底部判断必须同时参考内部累计位置与浏览器实际 `scrollTop`（留 1px 小数容差）。已读按人记在服务端 `t_user.changelog_seen_id`（已读水位线 = 看过的最大 `t_changelog.id`，`GET /changelog/unseen` + `POST /changelog/seen`，仅需登录）：换电脑不重复弹；水位线为空（新账号 / 上线前的老账号）**只弹最新一个版本**；登记已读用 `GREATEST` 只升不降、**不写 updated_by**（系统簿记，§5.5）。改旧条目的文字不会再弹，要让大家重看就新建一条。新手引导要自动弹出时，更新弹窗**等引导结束再弹**，不叠两层遮罩。E2E 见 `e2e-changelog-notice.mjs`。

> **即时通知公告**（2026-10-17）：独立 `announcement` 模块，与更新日志分离。管理员/超级管理员维护草稿，发布（含定时）后正文锁定、只能撤回；普通管理员只能删除草稿，内置超级管理员 `admin` 可直接删除发布中或已撤回通告，删除时必须事务清理接收/查看与回复记录，发布中通告删除后广播撤回事件。激活时给全部启用账号建 `t_announcement_recipient`，有效期内新建/重新启用账号访问公告接口时补收。普通公告首次详情查看或弹窗「知道了」即完成，过期后不再算未读；要求回复公告查看不完成，首次回复才清 `New`，可继续追加公开/非公开回复，过期只停止新增接收人，既有接收人仍可回复。即时弹窗全部为普通公告时标题显示「通知公告」；只要含一条要求回复的通告就显示「待办事项」，不得把无需回复公告误称为待办。非公开回复仅本人和通告管理员可见，回复正文必须从操作日志参数中脱敏。查看身份快照由首次查看的单条原子 SQL 固化，后续查看不得补写或覆盖；查看记录服务端排除内置超级管理员账号 `admin`（其查看属于管理动作，不计业务阅读记录）；回复身份快照统一存**角色**（多角色名称组合），不增加职务/岗位字段。回复列表服务端分页，追加回复与删除通告必须共用公告行锁，避免并发删除后遗留孤儿回复；详情只在当前账号确为接收人且公告已激活、未撤回时显示回复表单。通告 Pinia 状态必须在登录、退出和 401 清理身份时一起清空，禁止账号切换后残留上一账号数据；从通告中心进入详情要在当前会话暂缓该条弹窗，避免抽屉关闭后立刻被弹窗遮挡。顶栏 SSE 用 Bearer fetch 流（20 秒心跳、连接 5 分钟后重连），60 秒轮询和窗口聚焦兜底；当前单 PM2 用内存广播，多实例再接 Redis。全局弹窗顺序固定为新手引导 → 系统通告 → 更新日志。首页右卡仅在 `stat:dashboard` 看板中提供公告页签，最新 10 条、无表格线、不自动滚动；无看板权限仍可用顶栏铃铛和即时弹窗。API E2E 见 `apps/server/scripts/e2e-announcement.mjs`。
>
> **登录页版本号（2026-10-16）**：通过公开只读接口 `GET /changelog/latest-version` 读取启用更新日志中按发布时间、排序值、ID 倒序的第一条版本号；登录页不得硬编码版本，也不得因读取失败阻断登录。系统配置的「版权信息」只作为版本号前缀，存量末尾 `Vx.y.z` 会在显示时去除，避免重复。
>
> **一次性清数据的迁移必须做成「只生效一次」**（`migration-product-level-tracking.sql` 的写法，抄它）：`db:migrate` 每次跑**全量清单**，直接写 `DELETE FROM` 会让上线后任何一次重跑都清空生产数据。做法是用「被删的旧列是否还存在」当守卫——
> ```sql
> SET @c := (SELECT COUNT(*) FROM information_schema.columns
>   WHERE table_schema=DATABASE() AND table_name='t_assembly_batch' AND column_name='order_part_group_id');
> SET @s := IF(@c = 1, 'DELETE FROM t_assembly_batch', 'SELECT 1');
> ```
> 列删掉后第二次跑即 `SELECT 1`，永不再清。**验收方式**：造几行业务数据 → 重跑 `db:migrate` → 数据仍在（已实测）。

---

## 四、统一开发强制约束

### 4.1 命名与定义方式全程统一

| 对象 | 规范 |
|---|---|
| 数据表 | `t_` 前缀 + snake_case（如 `t_outsource_doc`） |
| 实体类 | PascalCase，文件 `xxx.entity.ts`，放模块 `entities/` 下 |
| DTO | `CreateXxxDto` / `UpdateXxxDto` / `QueryXxxDto`，放模块 `dto/` 下，禁止 `XxxCreateDto` 等倒装 |
| 接口路由 | kebab-case（如 `/api/outsource/part-group-options`），controller 按模块单文件 |
| 前端 API | 按模块放 `src/api/xxx.ts`，函数名与后端接口语义一致 |
| 分页入参 | 统一 `page` / `pageSize`（默认 1 / 20），禁止 `pageNum` / `limit` / `offset` |
| 分页返回 | 统一 `{ list, total, page, pageSize }`，禁止 `records` / `items` / `rows` |

**状态/枚举常量**（唯一事实源：`packages/shared/src/`）：

- 业务状态枚举定义在 `business-status.ts`：`XXX_STATUS` 为 `as const` 数值对象（逻辑判断），`XXX_STATUS_OPTIONS` 为 `{ label, value, type }` 展示映射（type 为 el-tag 颜色），二者同文件同步维护。
- 后端直接从 `@hb-oms/shared` import；前端经 `constants/dict.ts` re-export（展示数组沿用 `XXX_STATUS` 名，数值对象别名为 `XXX_STATUS_VALUE`），配合 `labelOf` / `tagTypeOf`。
- **新增/修改状态只改共享包一处**。凡前后端都要用、且必须口径一致的纯常量/纯函数一律进共享包，禁止两端各写一份；依赖 NestJS/Vue/Element Plus 的代码不得进共享包。
- **禁止在 service SQL、前端模板中出现裸的状态数字**（如 `status = 2`、`row.status === 1`），一律引用命名常量。注意跨表状态不可混用（订单状态用 `ORDER_STATUS`、外发状态用 `OUTSOURCE_STATUS`，即便数值恰好相同）。

共享包现有内容：`business-status.ts`（订单/外发/装配/成品单据/启停状态、表面处理哨兵 `SURFACE_NONE` 与 `needsOutsource`）、`unit.ts`（套↔支 `PIECES_PER_SET=2`、英寸↔mm `INCH_TO_MM=25`、`normalizeDimensionText`、`formatDimension`）、`product-type.ts`（产品类型多选组合 parse/normalize/format、`hasSocket`、`formatProductModel`）、`rail.ts`（部件/边别/节数/部件组选项、`productSideOfName` 产品名称尾标识别、`productSideQtyRows` 产品边别数量、`expandPartRows` 部件展开蓝图）、`dull-stock.ts`（呆滞品四类库存变动类型、方向与中文名）、`version.ts`（`normalizeVersion`：纯整数补「.0」，但**前导零纯数字 01/02/003 原样保留**——2026-09-25 修，旧规则误补成 01.0，历史数据由 `migration-version-leading-zero.sql` 还原）、`outsource.ts`（**仅剩**重量→数量折算 `qtyFromWeight`——发坯单号、回齐判定、状态派生已随发坯单一并删除）、`assembly.ts`（批次状态派生 `deriveAssemblyStatus` / `isAssemblyCompleted`、入库闸门算式 `calcInboundQuota`、边别合法性 `isValidSide` 与 `assemblySides`）、`employee-code.ts`（员工编码规则：厂区表 `EMP_PLANT_OPTIONS`、年份标识 `empYearFlag`、非正式前缀 `empCodePrefix`（S实习生/L临时工/A学徒/P派遣工）、换号判定 `needsEmpNoReissue`、拼装 `buildEmpNo` 与界面预览 `empCodePreview`；**部门编码不在此，它是 `t_department.hr_code` 主数据**）、`print.ts`（Windows 驱动打印方向类型、旧纸型按驱动纸型名与进纸宽高推断方向与中文标签）。

### 4.2 数据库字段注释强制

- 所有新增字段必须带 `COMMENT`（迁移 SQL 与 `01-schema.sql` 双处），实体 `@Column` 的 `comment` 文案同步一致；枚举型字段的 COMMENT 必须列全枚举值及中文含义（如 `状态：1待发出 2已发出 3部分回货 4已回齐 9已作废`）。
- 禁止含义模糊、无注释字段；口径类字段（数量单位、快照/实时、支/套）必须在注释中写明口径。

### 4.3 业务接口四要素

每个业务接口必须明确以下四项：

1. **入参校验**：DTO + class-validator 装饰器，依赖全局 ValidationPipe；禁止在 service 里手工解析未经校验的 body。
2. **异常抛出**：业务错误一律抛 Nest `HttpException` 家族（`BadRequestException` / `NotFoundException` / `ForbiddenException`），message 为面向用户的中文；**禁止 `throw new Error()`**。
3. **返回结构**：交给 `TransformInterceptor` 统一包装，service 返回纯数据；文件流用 `@SkipTransform()`。
4. **操作日志**：所有**增/删/改/确认/登记/导入**接口必须标注 `@OperationLog(...)`；只读查询不标。豁免须在接口处注释说明理由。

同类业务复用统一封装：单号走 `NumberGeneratorService`、Excel 导入导出走既有模式、前端表格分页走 `AppTable`/`AppPagination`。**发现第二处相似实现时，先抽公共封装再继续**。

**Excel 导入导出的公共件（2026-08-12 起，新增导出/导入一律复用，禁止各模块手写字体边框）**：

| 位置 | 职责 |
|---|---|
| [excel.util.ts](apps/server/src/common/utils/excel.util.ts) | `styleSheet` 统一排版（**等线 10 号 / 自动列宽 / 隔行浅灰 / 内容区浅灰边框 / 关闭网格线 / 冻结表头**）、`createWorkbook`、`addTipsSheet`（模板的「填写说明」页）、`EXPORT_ROW_LIMIT`(5000)、`labelOf`、`loadFirstSheet`、`cellString`、`parseTypeLabels`、`importRejected` |
| [excel-response.util.ts](apps/server/src/common/utils/excel-response.util.ts) | `sendXlsx` 文件流响应头（中文名走 RFC 5987） |
| [ImportDialog.vue](apps/web/src/components/ImportDialog.vue) | 通用导入弹窗：模板下载 + 拖拽上传 + **导入前二次确认** + 逐行错误清单 + 失败计数 + 回滚提示；模块差异只有 标题/提示/模板函数/上传函数，额外选项走 `#options` 插槽 |
| [useExcelExport.ts](apps/web/src/composables/useExcelExport.ts) | **导出前预检 → 二次确认** + loading + blob 错误还原 |
| [download.ts](apps/web/src/utils/download.ts) | `downloadXlsx` blob 下载并按响应头取中文文件名、`readBlobError` |

- `styleSheet` **必须在写完所有数据行之后调用**——自动列宽要量全部单元格，提前调只量得到表头。流式出入库导出先按批暂存并测算列宽，写入 Excel 时复用 `styleExcelRow`。
- 隔行填充口径：表头下**第一条数据留白、第二条起填灰**（与表头之间隔开一条，视觉上更分得开）。
- **导出无数据一律拒绝，有限额的导出超限也拒绝，不给空表或静默截断**。通用行数上限 `EXPORT_ROW_LIMIT` 来自**共享包**（`shared/src/export.ts`），由前端预检和服务端同时校验。成品出入库记录按批全量导出，前端通过 `rowLimit: null` 跳过通用上限并继续预检空结果。
- **导出顺序是「先预检、再确认」，不能反过来**：`useExcelExport` 会先按当前筛选实查一次条数，**为 0 或超限就直接提示、根本不弹确认框**——先弹确认框、用户点完才被服务端拒绝，等于让人确认一件注定失败的事。条数**每次实查**而不是取页面上的 summary/total：用户改了筛选却没点「查询」时，页面汇总还是上一次的数，拿它提示会和实际导出的内容对不上。前端预检**不替代服务端守卫**（API 可直调），两道都要留。
- **凡是导出按钮，前端必须「预检 + 确认」、服务端必须「空结果拒绝」**（2026-08-12 全项目巡检后统一）。现役导出端点（**刻意不写总数**——历史上这个计数反复过期）：呆滞品 / 部件台账 / **成品库存** / **成品出入库记录** / 岗位 / 数据字典 / 部件清单 / 开单信息 / **生产BOM**（批量 + 单份）/ 订单跟踪台账 / 订单总计划 / **装配记录** / 产品汇总（累计 + 期间两个）。巡检发现的缺口已补齐——台账与开单信息**缺确认框**、岗位与数据字典**两样都没有**、岗位与字典与部件清单**服务端也不拦空**（会导出一张只有表头的空表，拿去对账最危险）。新增导出一律走 `useExcelExport`，别再各写一份 `ElMessageBox.confirm`。E2E `e2e-export-guards.mjs` 覆盖前 8 个端点的空结果守卫，成品库存另见 `e2e-stock-balance.mjs`，装配记录另见 `e2e-assembly-export.mjs`。
- **单表对账导出**：装配记录、产品汇总和期间进销存使用一个工作表、一行表头，按「行类型」区分汇总和明细，不合并数据单元格。明细带生产单号、系统订单号、客户 PO#、订单产品行 ID 和产品边别；批次和流水另列记录的实际边别。汇总指标只填汇总行，明细数量使用独立列，合计放在筛选范围之外。
  - 汇总行用淡绿底、粗体与顶边线区分，明细的行类型标签缩进。冻结首行及左侧的行类型、生产单号、产品代码、产品边别和适用的明细边别。常用数量靠前，附加字段默认展开，Excel 列大纲「1」收起、「2」展开。筛选范围覆盖全部导出字段。
- **装配记录导出**（`GET /assembly/export`，权限 `assembly:export`）：装配汇总每个产品一行，装配批次逐批列示（含批次 ID、登记人和登记时间）。汇总直接复用 `findList`；行数上限按汇总行算。
- **导出的规格单位**：台账 Excel 主表同时显示「规格(mm)」和「规格(寸)」。部件组明细按页面当前查看单位导出，直接调用接口未传查看单位时使用系统配置默认值。总计划使用系统配置的默认查看单位。规格取值走 `formatDimensionView(mm, 单位, 系数)`，寸按系统换算系数取整。详见 §5.7 单位换算。
- **导出里的字典值必须转中文**，统一走 [dict-label.util.ts](apps/server/src/common/utils/dict-label.util.ts) 的 `loadDictLabels` + `dictLabeler`（台账导出与成品库存导出共用）：`dict_value` 是 `electrophoresis` 这类英文码，车间拿导出表贴工位、对手工账，看到英文等于没导。取不到标签时**回原值**而不是空串——字典项被停用后至少还认得出原始码。
- ⚠️ **导入失败的逐行明细在前端要双取 `err.response.data.errors ?? err.errors`**：HTTP 400 时 `request.ts` 的拦截器 reject 的是**原始 axios 错误**，只读 `err.errors` 永远是 undefined（岗位导入曾因此在浏览器里只显示一句概要，2026-08-12 修）。`err.message` 同理是英文的 axios 文案，要取 `response.data.message`。
- ⚠️ `AllExceptionsFilter` **只透传白名单字段**（`errors` / `failedCount` / `totalCount`）：批量接口新增回传字段必须在那里一并放行，否则前端拿到 undefined（本会话已踩）。

### 4.4 先设计后编码

任何新增功能，动手写代码前必须先梳理并确认三件事：

1. **数据模型**：涉及哪些表、新增哪些字段、快照还是关联、索引与唯一约束；
2. **业务流程**：状态机流转图（谁触发、从什么状态到什么状态、逆向操作是什么）；
3. **边界场景**：并发重复提交、数量超限/为零、跨订单、单据被下游引用后的修改与作废。

较大功能先补进设计文档再实现。禁止直接上手编码。

### 4.5 验收方式（无单元测试框架）

本项目**没有单元测试框架**，功能验收靠**API 级 E2E 脚本**：Node 原生 `fetch` 直连后端，走真实滑块验证码登录（解析 PNG 定位缺口）→ 拿 token → 串起业务流程逐条断言。约定：

- 脚本写在会话 scratchpad 目录，不进仓库；登录 helper 可复用既有 `oms-api.mjs`（导出 `api / login / ok / results`）。
- 每个里程碑或较大功能完成后必须跑一轮 E2E，**覆盖正常流程 + 全部守卫（拒绝路径）+ 状态机每一条边**，并在结束后**清理测试数据**。
- 涉及数量/金额口径的里程碑另需**独立重算脚本**（M4 的 `verify:ledger` 即此模式）：绕开业务代码用最朴素 SQL 重算一遍再比对。用同一份 SQL 自己验自己等于没验。
- 构建校验必须取**真实退出码**（`pnpm ... build > log 2>&1; echo "EXIT=$?"`）。历史教训：`pnpm build | grep error | head; echo $?` 检查的是 `echo` 的退出码恒为 0，曾导致带类型错误的代码被推上生产。
- ⚠️ **跑 E2E 前别在 `nest start --watch` 开着时执行 `nest build`**（2026-08-07 连踩两次）：两者写同一个 `apps/server/dist/`，`nest build` 会把 watcher 正在用的产物清掉，watcher 随即陷入 `Cannot find module dist/main` 崩溃循环。此时端口上应答的往往是**更早的残留进程跑着旧代码**，E2E 会给出一片看似真实、实则全错的失败——极易误判成代码有问题。正确顺序：先跑构建校验 → 再起 watcher → 再跑 E2E；中途改了代码就让 watcher 自己增量编译，不要手动 build。
- 本地起后端建议走 `.Codex/launch.json` 的 `hb-oms-api`（端口 8100）。**不要用 `hb-oms-dev` 跑后端**：预览器会按配置里的 `port` 注入 `PORT` 环境变量，`dev` 同时拉起前后端时后端会被绑到 5174，前端代理到 8100 全部 ECONNREFUSED。

---

## 五、OMS 订单跟踪业务规范

业务细则以设计文档为准，本节只固化**最易出错、必须全局一致**的口径。

### 5.1 业务主线

```
销售订单(order) → 外发表面处理(outsource，可选) → 装配(assembly) → 成品入库 → 成品出库
       └ 部件组锚点 ┘                          └────────── 产品行锚点 ──────────┘
                                                          ↘ 部件台账(part-stock，V1 仅参考台账)
```

### 5.2 订单四级结构与跟踪锚点分层（2026-08-10 定型）

`t_order`（订单）→ **`t_order_product`（产品行 = 装配/成品/台账锚点）** → **`t_order_part_group`（部件组 = 外发锚点 + 工艺属性载体）** → `t_order_part`（部件行）。

- **锚点分两层，别再"一刀切"**（改错方向会让四数直接失真）：

  | 环节 | 锚点 | 为什么 |
  |---|---|---|
  | 外发件回厂 `t_outsource_part` | **部件组** | 部件确实是分开送去表面处理、分批回厂的 |
  | 装配 `t_assembly_batch` | **产品行 + side** | 装配的动作是把各部件组装成整套滑轨，本就是产品级活动 |
  | 成品明细 `t_finished_item` | **产品行 + side** | 入库对象是装配产出的整套滑轨，拆回外/中/内入库与实物不符 |
  | 成品余额 `t_finished_balance` | **(产品行, side, 批次, attr_key)** | 同上，唯一键随明细走 |
  | 入库闸门 | **(产品行, side)** | 两侧必须同维度，否则额度与入库量对不上 |
  | 台账主行 | **产品行** | 四数在产品级；部件组降为展开明细 |

- **部件组保留的职责**（不要因为"降级"就误删）：订单四级结构、部件行展开依据、生产图号/版本/料厚的载体、外发回厂锚点、台账展开子表。
- **闸门变松是有意的**：产品级闸门只卡总量，不再约束"入到哪个部件组"——成品本身已无组的概念，入库对象就是产品。
- **字段归属（2026-08-07 调整，勿再挪回去）**：
  - `po_no`（PO#，客户订单文件上的订单编号）与 `production_no`（生产单号）**都在订单级 `t_order`，一对一**——一张订单不会有两个生产单号。台账将系统「订单号」`t_order.order_no`（`ORD...`，用于与订单管理核对）和「生产单号」`t_order.production_no` 分列展示；下游单据的 `production_no` 快照一律自订单取。
  - 产品级新增 `customer_drawing_no`（**客户图号**，客户来图上的图号），与部件组的 `drawing_no`（**生产图号**，内部转化的技术图纸）是两个字段，别混。
  - `t_order_product.production_no` 与 `t_order_product.assembly_workshop` **已删列**（`migration-drop-deprecated-order-cols.sql`）。该迁移带**安全闸门**：若存在「同一订单多个产品行填了不同生产单号」就中止不删（回填只取行序最前的一个，删列会让其余值永久消失）——闸门用「让预处理语句指向一个不存在的表」实现，报错文本即中止原因。db-migrate.ts 另加 `forbiddenColumns` 断言盯住这两列不得复活。
- **默认按节数逐部件铺开**（2026-08-10 改，原默认是单个 `whole` 整品组）：三节轨 → 外轨/中轨/内轨三组，二节轨 → 外轨/内轨两组，口径由共享包 `defaultGroupTypes(railSection)` 给出，**订单表单默认值与服务端兜底共用它**。改成部件粒度是为了让外发回厂/装配/出入库/台账都能逐部件核算——挂整品组时这些环节只能按"一套"记账，分不出是哪个部件回厂了。
  - **二节轨不能有中轨组**：`expandPartRows('middle', 'two_section', …)` 展开为空，服务端直接拒绝保存。所以 `defaultGroupTypes` 必须按节数返回；前端组类型下拉也据此禁用（判定复用 `expandPartRows(...).length === 0`，不另写节数规则），切换节数时自动摘掉/补回中轨组（填过内容先弹确认，取消则回滚节数）。
  - `whole` / `outer_middle` 组**保留可选**，存量订单原样不动——编辑页按库里的组还原，新默认值不会覆盖历史数据。
  - **组不拆数量**，各组支数默认 = 产品支数（组间是同一批产品的互补部件，非数量拆分）。同产品行内 `group_type` 唯一（`uk_product_group`）。
  - ⚠️ 系统**不校验**「整品组与部件组并存」：`whole` 已含外/中/内三个部件行，再叠一个 `inner` 组会把内轨重复计量。补组下拉已把组合型（外中轨/整品）排到单部件组之后以减少误选，但拦不住手动选。
- 部件行由服务端按 `expandPartRows(组类型, 节数, 是否卡口, 组支数)` **蓝图展开**（三节轨含外/中/内，二节轨无中轨）。含卡口时**只有外轨、内轨按左/右分列**（奇数支左边多一支、左右合计等于组支数），**中轨左右通用**，仅生成一条 `side=''`、数量等于组支数的记录；例如组支数 10：外轨左 5 / 右 5，中轨 10，内轨左 5 / 右 5。客户端只能微调追溯码/备注。
- **分体出货 `t_order_product.is_split`（2026-08-12）**：客户把一支滑轨拆成多行下单（三节轨拆「外中轨」+「内轨」两行，分开包装出货、不组装成整品）。要点：
  - **仅三节轨可开**（`canSplitShipping`，业务口径）：二节轨只有外/内两个部件，厂里不拆单下单。前端禁用开关（已开着的异常数据不锁死，否则用户关不掉）+ 切节数时自动关，服务端 `writeChildren` 硬校验兜住 API 直调。
  - **需外发（表面处理≠无）时组合型组自动拆成单部件组**（`splitCombinedGroup`，前端 `maybeSplitCombinedGroups`，触发于 组类型/表面处理/节数 三处 change）：外发锚部件组，挂「外中轨」组会让 ① 回厂只能按一条记账、分不出各部件；② 单重按部件建档、组合型组取不准，重量折算数量系统性偏差。**与分不分体无关，整品行同样适用**。拆分时图号/版本/料厚**原样复制**到各行（计划员核对只改差异项，留空让人重录一长串图号更费事）；目标组已存在则跳过、组合组整行移除（`uk_product_group` 不允许重复）。
  - **服务端刻意不硬拦「需外发 + 组合型组」**（同岗位下拉过滤的先例：录入引导 ≠ 服务端校验）——硬拦会挡住存量数据编辑，而粒度粗只是跟踪不精细、不会算错数。
  - **二节轨的「外中轨」组已禁用**（`isGroupTypeAvailable`）：它在二节轨下实际只剩外轨，组名写着外中轨、形态却推导成外轨，账面自相矛盾。「整品」是相对语义（有几个部件含几个），不受此限。
  - **出货形态不落库**，由该行部件组构成即时推导（组列表即事实源）：共享包 `splitParts`（组→部件并集）/ `splitSuffix`（生成式后缀：外中轨/内轨/中内轨…）/ `productLevelModel`（**产品级型号唯一拼法**，整品「滑轨」后缀、分体行带形态后缀）。**禁止再落第二个「出货形态」字段**——两处必然漂移。
  - **产品级型号的调用点必须走 `productLevelModel`**（快照服务/装配列表/台账/看板都已换），否则同订单同货号两行在下游分不出彼此。
  - 订单管理展开区的分体产品用 `productGroupTypeLabel` 显示产品级组类型，同一产品的多条物理组共用该单元格。图号、版本和料厚仍按实际部件组分行。
  - **「免装配」口径已于 2026-08-13 整体下线**（使用部门反馈：内轨等单部件行同样要装配自身小零件）：共享包 `needsAssemblyGate` 与快照的 `splitParts` 字段已删，**所有产品行（含分体单部件行）一律录装配批次、受入库闸门约束**，台账装配两列一律出数字。免装配时期已入库的分体行会被 `verify:ledger`【3】报出「入库 > 装配」——去装配管理补录批次即可，不是 bug。**新代码不得再引入免装配/exempt 概念**。
  - 分体行组并集 = 当前节数全部件 → 就是整品，前后端都拒绝保存（前端 `splitCoversAll`、服务端 writeChildren）。

### 5.3 全局数量与规格口径

- **数量**：台账、库存、外发一律以「支」为准；订单单位仅 `set`(套) / `piece`(支) **两种**，1 套 = 2 支。
- **规格**：英寸/mm 双单位录入，换算**固定 1 英寸 = 25mm**（我司口径，非国标 25.4）；存 mm 数值 + 保留原始录入值与单位用于回显。
- **产品类型多选**：按固定字典顺序排序后逗号拼接存储（如 `standard,self_lock`），必须经共享包函数处理，禁止两端手工拆串；组合**含「卡口」即触发卡口规则**：再按订单产品 `product_side` 决定左右成对或仅左/仅右，装配/成品库存/出入库/生产任务单按允许边别分列，部件级仅外轨/内轨沿用产品边别，中轨不分边。
- **产品型号**：`货号 + 产品类型中文组合 + 部件组后缀`（如 `53#普通滑轨`、`45#缓冲外中轨`），共享包 `formatProductModel` 拼接，作为部件组快照与下游单据展示值。
- **表面处理**：字典驱动（`surface_type`），`none`（无）是**代码保留值**——控制"是否需要外发"的判断依据，字典管理界面禁止删除/改值该项。

### 5.4 单据编码规则

所有单号**必须**经 `NumberGeneratorService` 采番（MySQL 计数表 + LAST_INSERT_ID 原子自增，业务表单号列唯一索引兜底），**禁止自行拼接**；事务内采番必须把事务 `manager` 传入。

| 前缀 | 单据 | 格式 | 采番位置 |
|---|---|---|---|
| ORD | 销售订单 | `ORD + yymmdd + '-' + 4位当日序号` | order.service |
| FGI | 成品**生产入库**单 | 同 ORD | finished-stock.service（`prefixOf()`） |
| FGO | 成品**出库**单 + **期初**（`opening_balance` 虽是入向但走 FGO 序列，§4.7 明文） | 同 ORD | 同上 |
| FGR | 成品**红字冲销**单 | 同 ORD | 同上 |
| FGA | 成品盘点调整单 | 同 ORD | finished-stock.service |
| STK | 库存盘点 | 同 ORD | stocktake.service |
| FILE | 文件上传 | 同 ORD | file.service |
| POS | **岗位编码** | `POS + 3位流水`（全局递增，不按部门分组） | position.service（`generateCode`，计数键 `POS`） |
| （无） | **员工编号** | `2位厂区 + 2位年份标识 + 3位部门 + 3位流水号`，非正式人员带 S/L 前缀 | employee.service（`generateEmpNo`，计数键 `EMP:{厂区}{年份}{部门}`） |

**不采番的业务行**：**外发件回厂记录**、装配批次、部件调整流水、**呆滞品档案与其库存变动流水**属轻量记账行，不落业务单号（主键 id 即可）。呆滞品出货送货单的纸面号由流水日期与 id 派生，不占号段。

**送货单号也不采番**：它由所依托的出库单号**派生**（`FGO260814-0001` → `20260814-0001`，共享实现 `deliveryNoOf`），既保住纸质单的日期形态又天然唯一，客户报号时能直接回查到系统单据。**不要为它新开一个序列**——那会让同一次发货有两个号。

**入库单更是连派生都不做**：纸面「入库单号」直接印所依托的入库单号（`FGI260814-0001`），**不加 `NO` 前缀**。它是**内部凭证**，不像送货单要迁就客户那套日期形态的纸质单；印原号，仓库拿着单子能直接回查到系统单据。

### 5.5 基础数据 vs 业务流水

- **基础数据**（客户资料、供应商、开单信息、**生产BOM**、部件信息、**岗位**、字典、用户/角色/部门、设备信息）：可编辑，用 `status` 启停或软删除；**被业务引用后限制删除**（可停用）。
  - **岗位 `t_position`**：被员工引用（`t_employee.position_id`）时禁止删除，提示改用「停用」——停用同样不进下拉，但已在岗员工与历史档案完好。
    - **岗位编码自动采番**（`POS+3位`，§5.4），客户端传了不采信；**编辑时编码不可改**（恒取库中值）——它是对账用的唯一业务键，放开会让外部台账对不上号。存量 4 条是从旧字典搬来的（`stamping`/`qc` 等），格式不同但原样保留，不为统一格式去重编老数据。
    - **岗位性质 `position_nature` 是三值**（`normal`普通岗 / `manager`管理岗 / `tech`技术岗，2026-08-12 由布尔的 `is_manager` 升级——加了技术岗之后「是不是管理岗」这个是非题已经表达不了了）。选项与标签在共享包 `position.ts`。
    - **批量导入/导出/删除**：导入**整批校验通过才落库**（沿用客户导入约定，错误逐行经 `errors` 数组回传），模板**不含岗位编码**（系统采番）；提供「覆盖更新」开关，按「岗位名称+所属部门」匹配。**批量删除刻意不整批回滚**——各行互相独立，删掉能删的、把不能删的原因摊给用户更有用。
  - **职级 `t_job_level`**（2026-08-12 由字典 `job_level` 升级为独立主数据）：
    - 职级是「**本序列内的等级**」而不是岗位名称——质检员分初/中/高级，工程师分助理/工程师/高级/资深，管理分班组长/主管/经理/高管。原先那套（普工/操作工/机长/工程师…）实际是岗位名称，与岗位列表的「岗位名称」列几乎一模一样，起不到职级的作用。
    - **为什么不用字典**：序列归属得靠 `t_dict.parent_value` 手填「上级键值」，在通用字典页面维护极易填错，故给它一张自己的表和「基础数据 → 职级管理」页。
    - `position_nature` 即所属序列（与岗位性质同一套值）；**岗位的职级必须与其性质同序列**，前端下拉按性质过滤、服务端 `normalize` 再硬校验一次。
    - 唯一键是 `(position_nature, level_name)`——不同序列可以有同名职级；被岗位引用后禁止删除，下线用「停用」。
    - **被引用的职级还禁止改「所属序列」**：岗位保存时的跨序列硬校验只拦得住新数据，就地把职级挪到别的序列会把已引用它的存量岗位改成跨序列且无人报错。要挪只能在目标序列新建职级、再把岗位改挂过去。改名/改等级/改排序不受限。
  - ⚠️ **供应商是例外，删除不做引用检查**：外发回厂只快照 `processor_name` 名称、**不持有 `supplier_id`**，删主数据动不了历史记录（§5.5 快照原则）。想临时下线用「停用」——停用即不进下拉，历史照旧。加工商下拉 `allow-create`，主数据没维护到的新厂可直接手输，不挡录入。
- **业务流水**（订单、外发单、装配批次、出入库单）：创建时**快照冗余**基础数据关键字段（客户名、生产单号、产品型号、规格、周期码等），基础数据后续变更**不回写**历史单据；审计字段齐全；确认后的单据只能冲销不能改。
- 快照字段一律**由服务端从上游表读取落库**，不采信客户端传值（防伪造）。

**审计字段六件套（强制，2026-08-08 全面补齐）**：`creator_id` + `creator_name` + `updated_by` + `updater_name` + `created_at` + `updated_at`。

- **凡人工可创建/编辑的表都必须带齐**，写入统一走 [audit.util.ts](apps/server/src/common/utils/audit.util.ts) 的 `auditOnCreate(user)` / `auditOnUpdate(user)`（后者只动 updater_*，不覆盖原创建人），禁止在各 service 里手抄 `user.realName || user.username`。姓名是**操作当时的快照**，用户停用/删除后仍可追溯。
- 已覆盖：t_order、t_order_product、t_order_part_group、t_outsource_doc、t_outsource_item、t_assembly_batch、t_finished_doc、t_customer、t_process_info、t_production_bom、t_material、t_equipment_info、t_part_balance、t_dict、t_department、t_role、t_permission、t_user、t_changelog；t_system_config 与 t_file 按单向语义只带更新/创建侧。
- **豁免（理由记录在此，勿反复重提）**：`t_order_part`（`expandPartRows` 蓝图展开、不可人工增删改）、`t_production_bom_item`（挂父表 t_production_bom、编辑即整体重建，父表审计齐全）、`t_finished_item`（挂父单据 t_finished_doc，父表审计齐全）、`t_finished_balance`（余额表，靠单据流水追溯）、`t_outsource_return` 与 `t_part_adjust`（只增不改的流水行，已带 creator_*+created_at）、`t_process_info_history`（履历行，自带 operator_*）、`t_operation_log` 与三张关联表（系统生成/无人工语义）。
- **子行审计口径**：订单编辑（2026-09-26 起按行 ID 原地更新）——原地更新的产品行/部件组**保留各自创建人**、只记更新人；本次新增的子行**沿用订单头的创建人**（谁录的这张单）。部件行（审计豁免）照旧按蓝图重展开。其它整体重建型子表（如 BOM 明细）沿用父表口径。
- 自助操作的更新人记本人（个人中心改资料/改密）；**登录成功失败计数、会话撤销等系统簿记只动 updated_at，不写 updated_by**，否则「最后更新人」会被登录行为洗掉。
- `t_permission` 由清单同步写入的行审计署名记「系统同步」；同步**只在字段真有差异时才 UPDATE**——否则每次启动都会把全部权限行的 `updated_at` 刷成启动时刻，审计意义归零。
- **前端展示**：统一走 [AuditInfo.vue](apps/web/src/components/AuditInfo.vue)（已全局注册），两种形态——详情/表单页底部独立审计条 `mode="block"`、列表页主标识列旁的信息图标 `mode="inline"`（悬浮显示，不占列宽）。禁止各页面重复拼 `xxx || '—'`。注意该组件**自带一个 el-descriptions**，不能塞进调用方的 el-descriptions 当子项——后者只收集自己默认插槽里 `type.name === 'ElDescriptionsItem'` 的 vnode，组件包装后收集不到。
- **接口必须把字段带出来**：列表 service 里手工挑字段拼返回值的地方（如 user.service 的 `findList` / `findOne`）最容易漏，新增列表接口时对照检查；用 `Object.assign(实体, ...)` 拼的（order/outsource/finished-stock）天然带出。

### 5.6 已落地业务模块的关键不变式

**订单（M2）**

- 新增订单和变更客户必须关联启用的客户档案。订单下拉左侧显示代码、右侧显示名称，搜索后选择档案，表单始终显示客户代码。服务端按档案 ID 写名称快照，建单、改选和删除客户共用客户行锁。编辑历史订单的其他字段可以沿用原有客户信息。`migration-order-customer-code-link.sql` 对未关联订单按历史原值与档案代码逐字匹配补客户 ID，保留名称快照和订单审计字段。
- 开单信息、生产 BOM、呆滞品选择客户档案时由服务端核对 ID 并读取名称，保存客户名称快照。开单信息与生产 BOM 的 Excel 覆盖导入按代码更新关联，按名称回导且名称相同时保留已有绑定。
- **新增订单必须双层防重复提交**（2026-11-11）：前端在保存入口的**第一个 await 之前**置 `saving`，表单校验、图片上传、同 PO 查询及确认框期间均禁止再次触发；每张新增表单生成一次 `createRequestId`（UUID），校验失败或网络重试继续复用。服务端以 `t_order.create_request_id` 唯一索引作最终幂等防线：同一用户重复/并发 POST 返回第一次创建的订单，不再采番和新增；旧前端未传时保持兼容。**不得用 PO# 或生产单号做唯一键**，同 PO 追加/变更和业务上重复生产单号均可能合法。
- **修改权**：创建人可编辑和更正本人订单。指定账号、管理员和内置超级管理员可维护全公司订单（§2.2）。
  - 前端：列表按 `canModify` 禁用「编辑 / 删除」并提示；详情按 `editGuard.canEdit` 决定表单能否修改或保存。「复制」继续按新建订单权限执行；
  - **每次编辑都另写一条逐项改动日志**：被引用订单动作 `更正已引用订单`，其余 `订单改动明细`（`params` 里是改动清单；请求级「编辑订单」日志只截得下请求体前 1000 字，看不出改了什么）。
- **更新 = 按产品行 / 部件组 ID 原地更新**（2026-09-26 由「删了重建」改，使用方反馈「录错的生产单号被引用后改不回来」）：前端编辑回传 `products[].id` / `partGroups[].id`，带 ID 且属于本订单的行 UPDATE，没带的 INSERT，库里有而本次没回传的删除。部件行无下游引用，照旧按蓝图重展开，**追溯码/备注按「部件+边别」从原部件行带回**（编辑页从不回传它们，原先的重建会把周期码洗掉）。组类型对调时先挪临时值 `~{id}` 避开 `uk_product_group`。**不带 ID 的旧客户端**等价于整体重建：未被引用的订单照常可用，被引用的订单会被「不能删除」守卫挡下，不会造成悬空。
  - **被下游引用（外发回厂 / 装配批次 / 成品明细，含草稿与已作废单的明细）后只能「更正」**，引用探测与计数统一走 `loadRefs`（按 `order_id` 分桶到产品行 / 部件组），详情接口据此带 `editGuard` 与各行 `refCounts` / `outsourceCount` 给前端锁字段：
    - **权限**：同上面的修改权（§2.2），被引用与否口径一致；
    - **结构守卫**（`assertReferencedStructure`，服务端硬拦、前端控件同步禁用）：被引用产品行不能删，卡口有无、产品边别（共同决定左右分边记账）、轨道节数、分体出货不能改，有外发的产品表面处理不能改成 `none`；有外发回厂记录的部件组不能删、不能改组类型。回传的行 ID 必须属于本订单（组还须属于同一产品行），防 API 直调改走别单的行；
    - **同事务回写下游快照**（`syncDownstreamSnapshots`，取值走两个快照服务、与建单同口径）：装配批次、成品明细、成品余额的属性列、外发回厂记录（**不回写**外发记录自己的表面处理/颜色——那是回厂时按实际录的）。这**不违反** §5.5「基础数据变更不回写」：那条管主数据，这里是更正订单本身的录入错误；
    - 同事务调 `syncOrderFinishState`（改数量会让发货欠数变化 → 自动完结/重开）；
    - 前端：顶部横幅说明引用情况；被引用行标「已被引用」；改了数量/规格/表面处理保存前弹「更正提醒」（只提醒不拦截）。
- **删除**要求订单无任何下游引用（同一个 `loadRefs`），权限同 §2.2。
- **删除取代作废（2026-08-07）**：`DELETE /order/:id` 连带删产品行/部件组/部件行四级数据。原「作废」接口与 `order:cancel` 权限点已下线——作废的限制条件与删除完全一致（被下游引用即禁止），只能作用于没走下游流程的单据，留一条 `status=9` 废记录对账无价值。`ORDER_STATUS.CANCELLED` 枚举**保留**（库中历史已作废订单仍在，各处过滤逻辑照旧），只是不再产生新的。删除动作靠 `@OperationLog` 留痕（行已物理删除，写不了审计列）。
- 出口订单必填出口国家；表单 PO#/生产单号/客户图号/材质/生产图号**自动转大写**。
- **生产单号必填、PO# 选填**：生产单号是车间与台账认的「订单编号」，2026-08-14 起必填，前端 `rules` + 服务端 `CreateOrderDto`（`UpdateOrderDto` 继承它，故编辑同受约束）双向校验。PO#（客户订单文件上的号，送货单印成「订单编号 / 采购单编号 / 合同编号」）当时一并必填，**2026-09-25 放开为选填**——口头订单、手写订单根本没有 PO 号，必填只会逼人乱填；空白一律落库为 **NULL**（服务端 `poNo?.trim() || null`，不存空串，否则「有无 PO#」两种空并存）。同 PO# 软提醒只在填了 PO# 时触发。要点：
  - **编辑存量空值订单会被要求补填**——有意为之，顺带把历史数据补齐；
  - **「期初补录」订单不豁免**（`is_opening` 只是区分标记，从不改变校验行为）；
  - **复制新建时 PO# 被清空**（新订单文件必然新号），生产单号预填递推建议值；保存时只要求生产单号有值；
  - ⚠️ DTO 里 `@IsNotEmpty` 必须写在**最靠近属性**的一行：装饰器自下而上注册、消息取 constraints 第一条，放上面会让字段缺失时报「不能超过 64 个字符」（已实测）。
- **下单日期 / 订单交期防错（2026-10-09）**：两者绝不互相回填——自动补值会掩盖漏填。下单日期新建/复制时按 `Asia/Shanghai` 的业务当天预填（禁止 `toISOString().slice(0, 10)`，它在中国凌晨会回退一天），且不得晚于当天；每个产品行的订单交期必填，且不得早于下单日期（同日合法）。前端日期禁选 + 表单逐行提示，服务端 `assertOrderDates` 再硬校验，API 直调同样不能绕过。若所有产品交期都恰好等于下单日期，前端保存前弹「日期核对」二次确认——该组合可能合法，故只提醒不硬拦。**数据库 `delivery_date` 暂不改 NOT NULL、不回填存量**：生产库已有空交期历史行，规则只约束今后的新建/编辑；编辑旧单时要求当场补齐，绝不以迁移覆盖生产数据。
- **订单产品名称必填并按原文保存**（2026-10-24）：新增、复制新建和编辑订单的每个产品行都必须填写产品名称，前端逐行提示 + 服务端 DTO 双重校验；数据库列暂保留可空以兼容存量，编辑历史空值订单时要求当场补齐。产品名称不自动追加「滑轨」或分体部件形态。`withRailSuffix` 仅用于首页与分体送货单/入库单等需要显示部件形态的展示口径，不回写订单；**入库单整品行直接印订单原文，不自动补「滑轨」**。客户图号仍为选填，订单表单标签分两行显示「客户图号 / (可选)」，输入框与同排控件顶部对齐。
- **卡口产品自身边别是订单事实字段**（2026-11-13）：`t_order_product.product_side` 只允许 `'' / left / right`，空串表示该产品行包含左右成对，`left/right` 表示该 SKU 本身就是左边/右边单边产品。订单表单选择「卡口」后显示「产品边别」；录入名称以独立尾标（`-左边`、`-右边`、`（左）`、`（右）`）结尾时可自动带出，但保存后所有下游只能读取 `product_side`，**禁止再次解析或改写产品名称**。左右成对的卡口产品仍按共享规则均分（奇数左多一支）；单边产品只展开对应一边且承接产品全量，装配、外发、期初、成品出入库/库存、台账与生产任务单必须共用 `productSideQtyRows / partGroupSideQtyRows / assemblySides`。被下游引用后产品边别锁定，避免流水换边。
- **产品代码写法硬校验**（2026-09-25，共享包 [item-code.ts](packages/shared/src/item-code.ts)，前端表单即时标红 + 保存拦截 + 服务端 DTO `@Matches` 三道）：只能是宽度（45#）或代码式内容——字母、数字、半角空格与 `# - . / _ ( ) + *`，**不许中文与全角字符**；「45#无锁力」「45#-滚珠滑轨芯（无夹力） -P001255」这类说明文字应写产品名称。允许半角空格是因为真实客户料号有「TT100B 400(A)」「IMEX FULLSOFT12」。规则按 229 种存量写法校准，拦下的 24 种（47 行，其中 17 行已有下游单据、订单本就不可编辑）全是说明文字；**编辑这些存量订单时会被要求改正**。前端失焦时把全角「＃」换成半角。
  - **中文即时清除 + 显示侧清洗**（2026-09-26）：订单表单打字时逐字删掉非代码字符并提示（`stripItemCodeInput`，**不收拾「-」与空格**，否则打到「45#-」就被删掉尾巴），失焦再走 `sanitizeItemCode` 收拾；编辑/复制存量订单时加载即清洗并列出原值（被删的说明要人自己挪进产品名称，系统不猜）。库里存量值**不回写**，只在显示侧清洗：入库单/送货单/生产任务单/成品库存页，以及 装配/成品出入库记录/成品库存/总计划 四个导出。`sanitizeItemCode` 对合法代码原样返回（按 229 种存量验过：合法的零误改）。
  - ⚠️ **呆滞品与部件台账的「产品代码」不走这套**：两者是独立手录台账，存量有「拉篮左」「隐」这种纯中文写法，清洗后成空串；部件台账的产品代码还是 7 维唯一键的一维，导出清洗后再导回会落到另一行。
- **产品代码自动补「#」**（2026-09-25）：订单表单产品代码**恰为 2~3 位纯数字**（35 / 45 / 100）时补成「45#」（失焦时补 + 保存 payload 再兜一次，`withWidthHash`）；其它写法一律不动（`45#无锁力`、客户料号、9 位纯数字料号、单个数字）。该数字是滑轨宽度，漏打 # 会让同一宽度出现两种写法。
- **复制新建（2026-08-13）**：列表「复制」按钮（复用 `order:create`，已作废单也可复制——复制的是内容不是状态）→ `/order/form?copyFrom=<id>`，与编辑共用同一条回显路径（`init()` 里 `isCopy` 分支），走新建保存、单号重新采番。**不继承**：PO#（新订单文件必然新号）、下单日期（按中国标准时间重置今天）、产品行交期（沿用旧交期漏改比重填代价高，复制后必须逐行重填）、附件（多为旧单客户文件）、期初标记、审计信息；备注与图文订单备注**保留复制**（模板价值所在）；生产单号**预填后缀递推建议值**（`suggestNextProductionNo`：`-A`→`-B`、`-Z`→`-AA`、无字母后缀补 `-B`，**刻意不递增数字结尾**——那是单号本体不是批次后缀），可改可清空。纯前端实现，后端零改动。
- **列表按业务员 / 跟单员筛选（2026-09-25）**：`QueryOrderDto.salesman` / `merchandiser` 按姓名**精确**匹配（前端是下拉选择）。下拉选项 = 前端硬编码名单 `ORDER_SALESMAN_OPTIONS` / `ORDER_MERCHANDISER_OPTIONS` ∪ `GET /order/staff-options`（订单里实际出现过的姓名，去重去空、按拼音排序，读权限即 `order` 菜单码）——表单允许手输名单外姓名，只用名单会漏人。**导出总计划必须透传这两个参数**，否则「列表看到的」与「导出的」不是同一批订单。
- **订单管理列表默认排序（2026-10-16）**：服务端先按 `order_date DESC`、同日再按 `id DESC` 排序后分页；禁止仅在前端对当前页二次排序，否则跨页顺序会错乱。
- **列表「更多」产品级条件**：客户图号、生产图号做包含匹配，产品类型通过 `FIND_IN_SET` 匹配组合中的单值，轨道节数、表面处理和交货日期按各自条件匹配。产品条件用一个 `EXISTS` 约束同一产品行。关键字匹配订单号、PO#、生产单号、客户名称或代码时，符合产品条件的行均可入选。关键字匹配产品代码或客户图号时，须与其它产品条件命中同一行。列表、总计划预检与导出共用关键字字段和筛选参数，Excel 只列符合条件的订单产品。客户图号字段停用时，前端不发送独立的客户图号筛选条件。
- **同 PO# 软提醒**：PO# **无唯一约束**（同 PO 追加/变更另建新单是合法操作，口径：原单没走下游=直接编辑原单；走了下游=增量另建新单、PO# 照填、生产单号加后缀区分）。新建保存前若 `QueryOrderDto.poNo` 精确匹配（非 LIKE，与 keyword 独立）查到同 PO# 订单即弹确认框，**只提醒不拦截**，防的是同一份订单文件重复录两遍。
- ⚠️ 订单表单保存 payload 必须显式带 `isOpening`（2026-08-13 修复：此前漏传，服务端新建兜底为 0，「期初补录」开关形同虚设——开了也落 0，期初录入页 `onlyOpening` 选不到这张单）。
- 部件组表格支持「复制上一行」：沿用上一组的图号/版本/料厚/支数，组类型自动换成下一个未占用的（同产品行内 `group_type` 唯一，照抄会撞 `uk_product_group`）。
- **订单备注双字段（2026-08-08，移植自 hb-mes）**：`remark` VARCHAR(255) 是列表可见的一句话摘要；`other_req` TEXT 是**图文混排**的「订单备注」（wangEditor 输出 HTML，图片走 `/upload/editor-image` 存真实 URL，正文只留 `<img src>`）。两者用途不同，勿合并。
  - 实体上 `other_req` 标了 **`select: false`**：列表一次 20 张单，把富文本正文全拉回来白白撑大响应体，而列表根本不展示它；详情接口用 `addSelect('o.otherReq')` 显式补选，改列表投影时别忘了这一条。
  - 前端保存前**必须 `await richEditorRef.flushUploads()`**：编辑器里插入的图片在 flush 前只是本地 blob 预览，不 flush 就提交，落库 HTML 里全是刷新即失效的 blob 地址。
- **生产任务单打印页 + PDF 导出（2026-08-13）**：订单列表操作列「导出单据」→ `/order/print?id=`（`views/order/print.vue`），版式对照车间纸质单。按钮复用 `order:export` 权限，已作废订单禁用。
  - **路由刻意注册在顶层、不挂 Layout 下**：Layout 的 `el-main` 自带 16px 内边距、侧栏顶栏在打印媒体下仍占布局高度，会把 A4 纸面整体顶下 12.7mm，**每张单据都多出一页空白**（已实测）。顶层路由 = 纯净页面；登录校验不受影响（`beforeEach` 对所有非 `/login` 路由一律查 token）。同理 `.print-sheet` 打印时 `min-height: 283mm`（A4 285mm 可用高度留 2mm 余量）——设成正好 285mm 时任何渲染舍入都会溢出成第二页。
  - **顶层打印路由必须显式声明 `permissions: ['order', 'order:export']`**：它不经过菜单动态路由，不能只靠列表入口的 `v-permission`；否则有订单查看权但无导出权的用户直接输入 URL 仍可浏览器打印。PDF 接口同样要求两个权限，且服务端硬拦历史已作废订单；前端禁用/提示只负责体验。
  - **打印页必须在订单、字典和业务字段配置全部加载完成后输出 `[data-print-ready="true"]`**：`PdfService` 会等待该标记才截 PDF。漏掉时页面在浏览器里看似正常，但一键导出会固定等待到 40 秒超时；送货单、入库单和生产任务单三张打印页都必须遵守。
  - 版式要点：**非分体产品按实际物理部件分行**，必须复用共享包 `expandPartRows`——三节轨显示外轨 / 中轨 / 内轨，二节轨显示外轨 / 内轨；每行数量取对应部件组支数，图号与版本取该部件组，不再把多组图号并进一格。含卡口时只把外轨、内轨按订单 `product_side` 展开左右（成对奇数支左边多一支，单边 SKU 使用产品全量），中轨保持通用一行；0 支行不打印。分体出货产品继续按订单产品行的出货形态打印，分类显示外中轨 / 内轨等形态，边别仍复用产品级 `productSideQtyRows`。**页尾「成品订单数合计」只按各产品 `qtyPcs` 计一次，绝不能把外/中/内互补部件行相加**，否则三节轨会膨胀为三倍。2026-10-24 起首列「产品代码」只印订单 `itemNo` 的清洗值，**禁止再拼产品类型**；原「部件编码」列改为「产品名称」，只印订单 `productName`，不得拼客户方编码；原「颜色」列改为「表面处理」，与通用送货单共用共享包 `formatSurfaceColorText`，按「表面处理/颜色」拼接、颜色为空时只印表面处理。同一订单产品展开行的 产品代码/产品名称/客户图号/产品要求/尺寸/表面处理/相同图号/备注 用 rowspan 合并，分组必须按 `orderProductId`，不得只按产品代码（相邻两个同代码产品可能是不同订单行）；页头日期**数字加粗、年月日汉字不加粗**（故 `cnDateParts` 返回三段而非拼接串）；表格用等宽字体；签名栏 `margin-top:auto` 贴纸面底部、四项水平居中，「制单」填订单**跟单员**、「业务审核」填**业务员**（都取订单字段，**不取录单账号 `creatorName`**——录单的可能是文员代录，与单据责任人是两回事）；下半部分 `v-html` 渲染 `otherReq` 富文本（含图/表）。
  - **PDF 走服务端渲染**：`GET /order/:id/task-order-pdf`（同时要求 `order` + `order:export`，`@SkipTransform` 文件流）——[PdfService](apps/server/src/common/services/pdf.service.ts) 用无头浏览器打开**这张打印页**截 PDF，**不另拼一份 HTML 模板**（两套模板必然漂移）。token 经 `evaluateOnNewDocument` 注入 localStorage（**不放 URL 查询串**，否则进 Nginx access log）。打印页地址由 `PRINT_BASE_URL` 配置（开发 Vite 5174 / 生产 Nginx `/oms/admin`）。
  - ⚠️ **PdfService 的三条内存纪律不得删改**（生产 3.5G 内存还跑着 MySQL/hb-mes/QMS/OnlyOffice，常态可用仅 1.3G）：**单例 + 懒启动 + 空闲 60s 自动关闭**（不导出时浏览器进程根本不存在）、**串行队列**（并发会线性放大内存）、**超时强杀**。用 `puppeteer-core` 而非 `puppeteer`（后者每次安装下载 ~300MB Chromium）；浏览器由系统提供，部署脚本装 Google Chrome 官方 deb（Ubuntu 22.04 的 `chromium-browser` 是 snap 转接包，root+无头下常被 AppArmor 拦），**装失败只警告不中断部署**。
- **导出总计划（2026-08-08）**：`GET /order/export/total-plan`（权限 `order:export`，`@SkipTransform` 返回文件流，**必须注册在 `:id` 之前**）。行粒度 = **订单产品行**，字段比台账导出更全（PO#/产品名称/材质/是否新单/出口国家/订单状态）。
  - **四数不另写聚合 SQL**：内部调 `findLedger`，与台账页、订单自动完结共用同一口径。为此给 `QueryLedgerDto` 补了 `orderDateFrom/To`（订单列表按下单日期筛选）。台账主行升产品级后 `findLedger` 直接返回产品级行，原先「按 orderProductId 分桶再汇总」的整段逻辑已删除。
  - 一个产品跨多组时，组级字段（组类型/生产图号/版本/料厚）由 `joinGroupField` **按组序正序**去重并列——组明细的 `ORDER BY g.sort, g.id` 保证得到「外轨/中轨/内轨」这种与订单表单一致的顺序。
  - `GET /order/export/total-plan/count` 用相同的查询和权限预检订单产品行数。上限同台账 5000 行，无匹配或超限时提示并拒绝导出。已作废订单排除在总计划范围外。

**外发件回厂记录（M3）**

> ⚠️ **2026-08-10：外发模块经两轮简化定型**。第一轮取消「发出」环节（发货不过磅、不留发出数量），第二轮**连发坯单也取消**——使用部门只需要记「外发件回厂了什么、回了多少」。三张表（单头/明细/回货流水）已塌缩为单表 `t_outsource_part`，`t_outsource_doc` / `t_outsource_item` / `t_outsource_return` **已删除**。**新代码不得再引入发坯单、发出、应回数量、回齐等概念。**

- **一行 = 一次回厂**。锚定订单部件组；同一组可有多行（分批回厂），不做唯一约束。**外发是唯一仍锚部件组的环节**（装配/成品/台账已升产品级，§5.2）——部件确实分开送去表面处理、分批回厂，这层不能跟着升。
- **没有状态列**（记录存在即已回厂，派生不出第二种状态）、**没有单据号**（不采番，与装配批次同属「轻量记账行」，见 §5.4）、**不登记计划回厂时间**（业务不跟踪还在外面的货）。共享包的 `OUTSOURCE_STATUS` / `deriveOutsourceStatus` / `isItemFullyReturned` / `BLANK_NO_WIDTH` / `formatBlankNo` 均已删除，`outsource.ts` 只剩 `qtyFromWeight`。
- 字段分两类：**订单侧快照只读带出**（生产单号/产品型号/规格/订单数量+单位/生产图号/材料厚度/周期码/订单号/客户）、**人工录入**（加工商、表面处理+颜色、实际回厂日期、重量、单重、数量、备注）。实际回厂日期默认今天，允许补录今天以前的历史日期，禁止未来日期。快照一律由服务端经 `PartGroupSnapshotService` 读取落库，不采信客户端传值。
  - 为此给 `PartGroupSnapshot` 补了 `orderQty` / `unit` / `drawingNo` / `materialThickness` 四个字段——**下游模块要新的快照列一律加在这个服务里**，禁止各模块自写 SQL（§一 后端架构）。
- **表面处理与颜色自订单带出、允许改**（实际做的与订单登记的可能不同）；但改写值同样不能是 `none`——不外发的产品不该有回厂记录。
- **入账依据是「回厂数量」，重量与单重是佐证**（2026-08-11 定型）：加工商的送货单是印刷单据，多数只印数量，重量要人手写补、常漏。三者都可人工修改，选中部件组时**重量与数量留 0**——拿订单数预填会让人顺手存下一个没核对过的假数。
  - **「谁驱动谁」由录入方式显式决定**，唯一实现在 [useOutsourceEntry.ts](apps/web/src/composables/useOutsourceEntry.ts)，登记页与列表编辑弹窗共用：
    - `qty` **按数量**（默认，**每次进入都重置成它、刻意不记忆上次选择**——记住上次会让人停在折算模式里，填了数量再补重量又被改掉）：以送货单数量为准，重量/单重仅记录，**不回算数量**；
    - `weight` **按重量折算**：`qtyFromWeight`（重量 ÷ 单重 四舍五入）驱动数量，算完仍可微调。
  - ⚠️ **不要把 `syncQty` 改回无条件触发**。原实现里重量变化**始终**改写数量，导致「按送货单填了 100 → 顺手补一个重量 → 静默变成 80」，账做错了还没人知道（浏览器实测复现过）。现在 `syncQty` 开头有 `if (isQtyMode) return`，这行是关键。
  - 编辑弹窗的模式**按记录自身推断**（重量与单重都 > 0 → 折算模式，否则按数量），不跟登记页的 localStorage 偏好走——编辑的是既有数据，跟着上次的偏好走会改错。
  - 三个数都 > 0 且 `|数量 − 重量÷单重| / 数量 > 10%` 时保存前确认一次（`mismatchedQty`），**只提示不拦截**；也**不清零重量**——表面处理常按重量计价，抹掉重量会让加工费对账失去依据。
- **单重按「组对应的部件」带出**（2026-08-10 改，原先按产品行 `material_id` 带一个值）：部件信息 `t_material` 是**按部件建档**的（`part_type` 取值 `outer/middle/inner`，同货号下各一条、单重不同），部件组拆到部件粒度后必须按部件取，否则外轨组和内轨组会拿到同一个单重、折算出的数量系统性偏差。
  - 实现在 `OutsourceService.loadPartUnitWeights`：按 `(item_no, partGroupParts(组类型)[0])` 批量匹配，取不到回落产品级、再回落 0。**组 → 部件用共享包 `partGroupParts(...)[0]`**（与订单表单按图号带工艺版本的取法一致），外中轨/整品组本就混着多个部件，单重只能给默认值。
  - ⚠️ `t_material.part_type` 的列注释一度写成 `outer_rail/middle_rail/inner_rail`，与实际取值不符，已随本次改动修正（`migration-material-part-type-comment.sql`）。
- **已回齐隐藏 + 超量提醒**（2026-09-26，使用方反馈「回完了的外轨还能再登记一次」；实测 29 组超量，主因是同一批货重复登记 2~3 次与多打一个 0）：
  - 登记页「选择回厂的部件组」支持**客户 / 订单号 / 生产单号 / 产品型号 / 产品类型 / 表面处理六个独立条件 + 交期 + 关键词**组合查询，客户固定为首个条件；交期初值受「查询设置 → 默认日期范围」控制：关闭时留空查全部，启用时取前后半年，改动交期才重新请求服务端，重置恢复当前配置对应初值。弹窗最大宽度 1180px，条件区宽屏每行最多五项并随视口降列。**每次打开弹窗只请求一次当前交期范围内的全部需外发部件组**（待回厂与已回齐共用一份快照，并带隐藏搜索索引），之后切换其它条件和切换「只看已回齐」都在前端内存中即时过滤，不得再次请求列表或下拉接口；关闭后重新打开才刷新新增订单、累计回厂数等实时数据。完整快照留在内存，表格默认按本地 50 行分页渲染，翻页不请求服务端且跨页勾选保留，避免一次创建全部行 DOM。订单号、生产单号、关键词保留文本框，客户、产品型号、产品类型、表面处理使用可搜索 / 可清空下拉框，选择或清空下拉值都要自动过滤。四个下拉项按「客户 → 产品型号 → 产品类型 → 表面处理」逐级联动，上级值选择、变更或清空时必须同步清空所有下级已选值；当前字段选项只受它之前的上级条件约束，下级条件不得反向压缩上级选项。例如选 A 客户后产品型号只能列 A 客户范围内的型号，不得混入 B 客户型号。下拉项按当前「待回厂 / 已回齐」范围从完整快照去重生成；客户与产品型号按所选值精确匹配，订单号与生产单号模糊匹配，产品类型按单值包含匹配（选择「自锁」可命中「普通,自锁」组合），表面处理精确匹配。关键词是额外叠加的**全局模糊条件**，覆盖订单、产品、部件组、部件追溯码及相关字典中文标签等主要业务属性；隐藏索引只包含这些与选择有关的业务字段，不得夹带销售员、跟单员、交货地址等无关信息。列表在勾选列后显示自动序号，弹窗底部并列显示当前查询结果数与已选数；
  - 回厂明细与「选择回厂部件」列表均以「**组类型**」列直接显示 `group_type` 的共享中文标签（外轨 / 中轨 / 内轨、外中轨、整品等），不得再拿组型号或产品型号展示，也不得拼接产品类型。
  - 外发管理列表与编辑详情的「产品名称」直接读取 `PartGroupSnapshotService.productName`（订单 `t_order_product.product_name` 原值），不得调用 `withRailSuffix`、`productLevelModel` 或其它补词函数；订单原值本身含“滑轨”时照原样显示。
  - 当前登记页打开选择器时用 `part-group-options?all=true` 同时取得待回厂与已回齐的完整快照，默认在前端隐藏累计回厂 ≥ 组支数的组；勾「只看已回齐」切成**只含已回齐**的本地结果（行上打「已回齐」标签）。两个列表**互不重叠**，刻意不做「含已回齐的全部」。接口未传 `all=true` 时仍保留 `hideReturned / onlyReturned` 与默认 200 条保护，供兼容调用使用；
  - 保存前走 `useOutsourceEntry.confirmOverReturn`（登记页与编辑弹窗共用）：**现查** `GET /outsource/return-progress`（不用选择器打开时的旧数，防两人同时登记），同组多行先合并，「已回厂 + 本次 > 组支数」即弹框列出、**确认后可继续**；编辑时传 `excludeId` 排除本条旧数量，只在数量调大时检查；
  - **服务端刻意不硬拦**（返工回厂、客户加量先做后补单会合理超出，硬拦只会逼人不录）。这**不是**恢复「回齐」状态机：仍无状态列、不落任何回齐字段，「已回齐」只是即时算出来的录入引导；
  - 外发管理列表筛选「只看未回齐」（`QueryOutsourcePartDto.onlyUnreturned`）：只列**所属部件组累计回厂 < 组支数**的记录，按组累计判定、不看单条；**默认勾选**（「重置」也回到勾选），要看全部流水须手动取消。列表是回厂流水，**一次都没回的组不在其中**（那种看台账「外发欠数」）；
  - 存量 29 组超量数据**未清理**（使用方决定暂不处理），台账「外发已回货」对这些订单偏大、「外发欠数」为负。
- 录入支持**一次多行**：勾选多个部件组共用同一加工商与回厂日期（车间一次拉回一批货，逐条重填加工商和日期纯属折磨人）。编辑只能改单条，回厂日期可按实际情况纠正，**锚点不可改**（改锚点等于换部件组，要换只能删了重录）。
- 接口只剩 `GET /` `GET /part-group-options` `GET /:id` `POST /` `PUT /:id` `DELETE /:id`；权限点只剩 `outsource`（菜单）+ `outsource:create` / `:update` / `:delete`。原 send / close / cancel / return / return-cancel / print 与《电镀发外加工单》打印页一并下线，加工单改回纯手工。
- **台账「外发已回货」**：主行是**该产品下各部件组之和**（`JOIN t_order_part_group` 按 `order_product_id` 聚合），展开行的 `partGroups[]` 再给出逐组明细；展开行的外发流水直接列本表记录、带 `groupType` 标明是哪个部件回的厂。
- **台账「外发欠数」= 应外发量 − 已回货量，应外发量是 `Σ组支数` 而不是产品订单数**（2026-08-10 新增列，位于「外发已回货」与「装配车间」之间）。
  - ⚠️ 这条最容易写错：外发锚部件组，一个三节轨 20 支的产品拆成外/中/内三组各 20 支，**实际要送出去 60 支零件**。用产品订单数去减各组回货合计（20 − 32）会得到 −12 这种废数（已用 E2E 实证）。
  - **表面处理 = `none` 的产品为 `null`**（共享包 `needsOutsource` 判定），界面显示灰色「—」、导出留空——它压根不走外发，显示 0 会和「已全部回厂」混淆。
  - 组级 `partGroups[].outsourceOwed` 同口径（组支数 − 该组回货），主行即各组之和；「哪个部件还没回来」看展开行。
  - 台账展开区按部件组和边别成行。产品代码、产品类型取订单产品，组类型取部件组，三者各占一列；边别、部件数量、已回货、外发欠数分别列示。不外发时回货与欠数显示「—」，历史未分边回货单独成行，对应边别欠数显示「待核」。外发流水的表面处理和颜色各占一列，颜色遵从全局开关，未填重量与单重显示「—」。成品流水与装配批次的数量注明「支」，空边别显示「—」。
  - 计算落在 `attachPartGroups` 里（那里才同时拿得到组支数与组回货），**不要挪到主 SQL 的 `ret` 派生表**——那张表只按组求和回货量，没有组支数。
- **首页右卡是「近期外发回厂」**（最近 N 条流水），不是超期提醒——不登记计划回厂时间就没有超期基准，也没有"还在外面没回"的记录，那张卡已无法计算。


**装配批次（M3.5）**

- 装配管理首次进入和重置时默认勾选「只看未装完」。用户可取消勾选，列表与导出按当前筛选取数。
- 装配管理列表与「装配汇总」Excel 按订单产品一行，连续显示「产品名称 / 组类型 / 规格 / 表面处理 / 装配车间」。「组类型」复用共享 `productGroupTypeLabel` 归并为整品、外中轨、内轨等形态。「表面处理」取订单产品 `surface_type` 并显示字典标签，缺值显示「—」。
- 同时筛选车间和「只看逾期」时，指定车间的未完成批次须早于业务当天。Excel 的「装配批次」明细只列符合车间和逾期条件的批次，产品汇总按该产品的所有批次计算。
- 锚点是**订单产品行 + 边别**（`order_product_id` + `side`，2026-08-10 由部件组升级）：含卡口组合必须落 `left`/`right`，非卡口必须为空串；闸门按 side 分别核算，**左右不串量**（§7.15）。建单时由服务端按 `hasSocket(产品类型)` 硬校验，填错直接拒绝。
- 订单侧展示字段（订单号/生产单号/产品型号/规格/支数）一律经 [ProductSnapshotService](apps/server/src/common/services/product-snapshot.service.ts) 读取落库，**禁止各模块自写 SQL**。它与组级的 `PartGroupSnapshotService` 并存、各管一层：产品级服务给装配/成品/期初，组级服务给外发。
- 时间三件套：`plan_start_date`（计划开始）/ `plan_date`（计划完成）为计划员录入的**预计装配区间**，纯计划属性、可自由选择且**不参与闸门**；`actual_date`（实际完成）才是完工与闸门的唯一依据。实际完成日可留空保持计划中，发生后填今天或补录更早日期，禁止未来日期；允许纠正或清空，但仍受入库额度闸门约束。
- 一个产品可多批；`plan_date` 与 `actual_date` **至少填一个**（只有计划开始的批次跟踪不到完工）；`plan_start_date` 不得晚于 `plan_date`，前后端双向校验。
- 状态 `status` 落库但为**派生值**，只能由共享包 `deriveAssemblyStatus(actualDate)` 赋值：`actual_date` 空=1计划中、非空=2已完成。聚合已完成装配量时一律按 `actual_date IS NOT NULL` 判定，**不依赖 status 列**（防历史脏数据让闸门失准）。
- **装配车间只存在于批次级 `t_assembly_batch.workshop`，且录入/编辑批次时必填**（2026-08-07 起）：订单环节不再安排装配车间，产品行 `assembly_workshop` 已弃用。装配列表与订单跟踪台账的「装配车间」列改为**聚合该产品各批次的车间**（`GROUP_CONCAT(DISTINCT …)`，一个产品多批可分属不同车间，界面并列显示），筛选改为 `EXISTS` 匹配批次车间。新建批次的默认车间取该产品最近一条批次的车间，不再从订单继承；点击「录入批次」直接提交，不再弹二次确认。
- **前端排产数量默认 = 该边别未排产量**：非卡口目标为产品订单数，含卡口左右各半且**奇数支左边多一支**（共享包产品级 `expandSideQtyRows` 口径，保证左右合计守恒）；部件级中轨不分边不影响装配成品仍分左/右。
- **入库闸门口径的唯一实现在 [assembly-quota.util.ts](apps/server/src/modules/assembly/assembly-quota.util.ts)，成品入库确认必须复用，禁止另写第二份 SQL**：
  `可入库量(产品行, side) = Σ已完成装配量 − Σ已入库量`。
  已入库量只统计**已确认的入库方向单据**：`biz_type='inbound'` 计正、冲销 inbound 的红字单按 direction 计负；**期初 `opening_balance` 与销售出库 `sale_outbound` 均不参与**（期初无装配过程、§4.5 明文豁免闸门，若计入会让该产品额度永久为负而挡死后续入库；出库参与则会凭空放大额度），冲销期初的红字单同理排除。
- **不得使可入库量为负**（§7.14）：删除批次、下调 qty、退回「计划中」三条路径改完都要复核，为负则**整笔事务回滚**并提示先红字冲销对应入库单。锁顺序统一为「先锁该产品行全部批次行（`FOR UPDATE`）→ 再改本行 → 复核」，与入库确认保持一致，避免交叉等待死锁。
- **分体行（含单部件行如内轨）照常建批次**（2026-08-13 起）：原「免装配禁建批次」已随免装配口径整体下线（§5.2）。
- 编辑接口**不含锚点**：产品行与边别不可改（改锚点等于换产品，会把原产品额度静默抽走），要换只能删除后重录。
- **列表带「生产入库 / 销售出库」两列**（2026-09-25，列表与导出同步）：生产入库复用闸门的 `loadConfirmedInboundQty`（已确认 inbound − 其红字，**不含期初**），销售出库复用 `OUTBOUND_FAMILY_SQL`（与台账「成品出货」同口径）。**不含期初是有意的**——装配页看的是「装好的有多少入了库」，期初没有装配过程；因此它可能小于台账「完成数」（含期初），与 §5.6「完成数 vs 闸门已入库量口径故意不同」是同一回事，勿"统一"。
- 超装配（Σ装配量 > 产品支数）**允许**，前端黄色提示不拦截；台账「装配未完成量」可为负。
- 批次是轻量记账行，**不采番、无单据号**（§5.4）。
- ⚠️ 批次弹窗的「含卡口」`el-tag` 必须带 `disable-transitions`：弹窗是复用的，换产品时 `v-if` 在弹窗隐藏状态下翻转，el-tag 的 zoom 过渡收不到 `transitionend` 就走不完，节点被留在 DOM 里——下次打开一个不含卡口的产品，这个标签会原样复活（已踩，浏览器实测复现）。

**成品出入库与订单跟踪台账（M4）**

- 三表：`t_finished_doc`（单据头）/ `t_finished_item`（明细）/ `t_finished_balance`（余额）。明细锚定**订单产品行 + 边别**（2026-08-10 由部件组升级——入库的是装配产出的整套滑轨，拆回外/中/内分别入库与实物不符），卡口按左右分行。挂订单的明细 `group_type` 恒为 null（整套滑轨没有组的概念），只有纯属性期初行才可能有值。
- **数量恒为正**，出入方向由单头 `direction`（1入 −1出）表达；聚合一律 `direction × quantity`。红字单方向与被冲原单相反，因此**天然抵扣、无需特判**——不要在聚合里写"如果是红字就减"这类分支。
- 状态机 `1草稿 → 2已确认 → (更正) 开红字单`；`9已作废`仅从草稿进入。**日常业务中，已确认单禁改禁删禁作废，只能红字冲销**；红字单本身不可再冲销；红字单建后**立即确认生效**。上线试单整链清理仅由系统配置的受控入口执行。
- 红字支持**按行部分冲销**，每行冲销量 ≤ 原行数量 − 该行已冲销量。
- **确认（confirm）是日常业务唯一驱动余额的入口**，同事务内三步：① 装配闸门（仅 `inbound`，复用 `assembly-quota.util.ts`，`lock:true`；**全部产品行一律受闸门**，原免装配剔除已于 2026-08-13 下线，§5.2）② 余额行 `FOR UPDATE` ③ 增减后**结存不得为负**。试单整链清理按命中产品行删除关联余额。
- 「结存不得为负」同时管住两类操作：销售出库、以及**红字冲销入库单**（货已发出时不能凭空把入库冲掉）。
- **出入库记录导出**（`GET /finished-stock/export`，权限 `finished-stock:export`）：一行一条明细，单头字段重复到每行。与列表共享明细筛选和整单数据权限。在同一数据库读取快照内按单据 ID 分批取数，再流式生成完整 Excel。达到 Excel 工作表容量时自动续表，每表带表头与合计。下载完成、断开或失败后清理临时文件。表面处理与车间走 `dictLabeler` 转中文，颜色列随 §5.7 开关增减，规格列跟随默认查看单位，合计行按表头名定位。「已冲销」列复用 `loadReversedQty`。
  - 合并导出与按方向分表共用列序。前段依次为单据日期、单号、业务类型、客户代码（按客户信息开关显示为客户）、客户PO#、生产单号、产品代码、产品名称、组类型、规格、表面处理、颜色（按开关显示）、边别、数量，之后放单据状态与冲销、料厚与批次、车间、实际收发时间、订单号、制单人、制单时间、追溯标识。明细备注、单据备注依次位于末两列。记录行的产品名称、明细备注、单据备注左对齐，其余列水平居中。料厚和组类型复用列表数据，客户 PO# 取关联订单，批次号和明细标识取出入库明细；被冲原单号与被冲原明细行 ID 用于关联红字和原单。实际收发时间取成品库存事件的 `occurred_at`（北京时间、精确到秒），缺失时留空。
  - 原「合计」继续统计当前工作表所有明细的数量及累计已冲销量。新增的已确认小计按单据方向汇总，仅计已确认凭证；红字已自带反向，累计已冲销量仅供追溯。合并表显示入库、出库以及入库减出库的净变动；分表显示各自方向的已确认小计。
- 产品级「组类型」统一走共享 `productGroupTypeLabel` 按部件并集归并为单一形态，当前节数全部部件为整品，外轨与中轨为外中轨，单部件各自显示。导出和打印的料厚复用 `loadThicknessByProduct`，按订单产品的部件组顺序去重后用「/」并列。
- 成品出入库的「生产单号」和「产品名称」对明细快照做包含匹配，「组类型」按明细的产品级形态精确匹配。「产品规格」默认毫米，英寸按系统换算系数折成毫米后精确匹配明细规格快照。关键字按空格、逗号等分词，每个词可命中单号或当前明细的订单号、客户、生产单号或产品信息。列表、导出预检和导出要求全部条件在同一行成立。整单接口 `GET /finished-stock` 保留按单据筛选和返回完整明细的口径。
- 成品出入库列表每行显示一条明细及其单据属性，`GET /finished-stock/lines` 在服务端按明细分页。先按单据日期降序，同日依次按明细的生产单号、产品名称、客户名称快照升序。同值按单据 ID 倒序、单内明细顺序和明细 ID 保持稳定。没有明细的历史单据在满足单头条件时保留一行，导出预检用 `itemTotal` 统计可导出的实际明细。明细数量、单据合计、明细备注和单据备注分别列示，按钮按整张单据操作。
- 成品出入库显示列由 `GET/PUT /finished-stock/column-preferences` 按当前登录账号读写 `t_user.finished_stock_hidden_columns`。仅在账号从未保存时可原子带入当前浏览器的旧设置；空数组表示显示全部可选列。默认隐藏单号与单据明细数，导出字段由服务端独立维护。
- `DELETE /finished-stock/:id` 使用独立权限 `finished-stock:delete`，沿用整单可见与制单人／主管修改权。草稿和已作废单据均可删除，已有库存流水、冲销或盘点关联时保留。事务内锁定单据后一起删除单头与明细，保留操作日志和单号采番，库存余额保持原值。
- **生产入库 / 销售出库表单的「出入库明细」必须保留并显示选择器返回的「组类型」**（2026-11-13，2026-11-14 统一列名及组合口径）：用共享 `productGroupTypeLabel` 显示归并后的整品 / 外中轨 / 外轨 / 中轨 / 内轨；它只用于录入时识别轨型，不改变明细仍锚定「订单产品行 + 边别」的记账口径，也不随保存 payload 重复落库。
- **成品出入库「添加产品」选择器**：客户固定为首个条件，订单号 / 生产单号 / 产品型号 / **产品类型** / 表面处理 / 颜色与其彼此叠加，交期初值受「查询设置 → 默认日期范围」控制（关闭时留空查全部，启用时取前后半年），关键词放最后并继续按 AND 叠加；产品类型按**单值包含匹配**（选择「自锁」可命中「普通,自锁」组合），关键词覆盖订单、产品、部件组、归并后的组类型、追溯码及相关中文字典名，不得退回固定字段列表。隐藏索引只包含选择所需的主要业务字段，不得夹带销售员、跟单员、交货地址等无关信息。选择列表在「产品名称」后显示「**组类型**」，统一走共享 `productGroupTypeLabel` 按部件并集归并为单一形态，不得逐项 `partGroupLabel` 后用斜杠拼接。**每次打开弹窗只调用一次 `/finished-stock/group-options` 取得当前业务类型、当前交期范围内的完整候选快照**（同时带可入库量 / 当前结存与隐藏搜索索引），之后除交期外的条件切换与清空全部在前端内存中即时完成；交期变化重新请求，清空可查全部，重置恢复当前配置对应初值，关闭后重新打开才刷新额度、结存与新增订单。完整快照留在内存，表格默认按本地 50 行分页渲染，翻页不请求服务端并保留跨页勾选；接口未显式传 `limit` 时仍必须返回当前条件下的完整结果。客户、产品型号、产品类型、表面处理、颜色下拉项从这份完整快照去重生成，其中组合产品类型须拆为单值选项，并按「客户 → 产品型号 → 产品类型 → 表面处理 → 颜色」逐级联动：上级值选择、变更或清空时必须同步清空所有下级已选值，不能让残留的下级条件继续锁住结果集；当前字段选项只应用它之前的上级条件，下级条件不得反向压缩上级选项。例如选 A 客户后产品型号不得出现 B 客户独有的型号。颜色条件随 §5.7 开关显隐。`/finished-stock/group-filter-options` 仅保留接口兼容，当前选择器不得在筛选时调用。
- **销售出库分批送货**：一张 `sale_outbound` 单就是一次实际送货和一张送货单；允许只勾选部分产品，数量必须由用户填写本次数量，**不得**默认把当前结存带入。`group-options.sides` 对出库同时返回该边别的订单应发数、累计出库数和发货欠数，累计口径必须复用 `order-owed.util.ts` 的 `OUTBOUND_FAMILY_SQL`（已确认销售出库与其红字自然抵扣）；卡口产品按 left/right 分别显示、扣减和核算，送货单也按左/右分别成行，在品名后标注「（左）/（右）」且单边数量按支显示。填写框下必须紧贴展示「待发 / 库存」参照；超出发货欠数即时黄色提示、库存不足即时红色提示，但前者仅作核对提醒，后者仍由确认时的余额锁硬拦。一张销售出库单只允许同一客户，选择器禁选异客户，`writeItems` 也必须以 `ProductSnapshotService` 的客户快照硬校验；不得增加打印时临时勾选，送货单只打印该出库单内的本次明细。
- **成品库存页的「批量导入」也不例外**（2026-08-13）：它把 Excel 行汇成**一张 FGO 期初单**走 `createOpeningBalance`，由单据驱动余额，**不直写 `t_finished_balance`**——导入的库存同样有单可查、可红字冲销。若哪天要加「盘点调整」之类的批量改数功能，也必须落成单据，别在这条不变式上开口子。
  - 成品库存列表的「产品名称」必须直接显示 `ProductSnapshotService.productName`（订单 `t_order_product.product_name` 原值），不得追加产品代码、产品类型、轨型或“滑轨”等文字；「规格」与「表面处理」之间显示「组类型」，用共享 `productGroupTypeLabel` 把快照中的物理部件组归并为单一产品形态（全部部件 = 整品、外 + 中 = 外中轨、单部件 = 外轨 / 中轨 / 内轨）。余额记账键与数量口径不因这些展示列改变。
  - 模板是**预填式**而非空表：库存行锚 `(订单产品行, 边别)`，让人手抄订单号+型号再反查，同订单同货号多行时根本分不清；模板由 `findGroupOptions({onlyOpening:true})` 预填「产品行ID/订单号/…/订单数」，只留「期初数量」待填，含卡口的按左右拆两行。
  - 导入侧**逐行收集全部错误**一次性回给用户（Excel 的错通常成片，一次报一条要来回十几趟），`buildOpeningItems` 的服务端硬校验仍是兜底；两处的「非期初补录订单」提示文案刻意保持一致。
  - 「产品行ID + 订单号」**交叉核对**：ID 列被误改（如排序时只排了一列）会直接报错，不至于静默把库存导到别的订单上。
- `t_finished_balance` 唯一键 `(order_product_id, side, batch_no, attr_key)`：挂订单的行 `attr_key` 恒为空串；不挂订单的纯属性期初行锚点列为 0、靠 `attr_key`（属性指纹）兜底唯一。设计文档原写「应用层保证」，实现改为**下沉到数据库唯一键**，并发下应用层判重挡不住重复行。
- **⚠️ 台账「完成数」与闸门「已入库量」口径故意不同，勿"统一"**：
  - 台账完成数**包含期初**（`opening_balance`）——期初是上线前已完成的存量，不计入就对不上手工账；
  - 闸门已入库量**排除期初**——期初没有装配过程，计入会让该产品额度永久为负、挡死后续正常入库。
  两处各自正确，改任一处前先想清楚服务的是哪个问题。
- **「生产欠数」已更名为「成品欠数」**（2026-08-11）：欠的是成品，与「发货欠数」成对更好读，且正落在下面说的「成品」栏里。按 §二 的命名稳定性约定，**只改展示名**——字段 `productionOwed` / `totalProductionOwed`、SQL 别名、`order-owed.util` 一律不动。
  - ⚠️ 改导出表头时**必须连同 `put('成品欠数', …)` 一起改**：两个导出的汇总行是**按表头名定位**的（§5.7），只改其一，合计就会落到空列上。
- **台账主列表列序**：序号 / 下单日期 / 跟单员 / 客户（或客户代码） / 生产单号 / 产品代码 / 产品名称 / 轨道节数 / 产品部件 / 料厚 / 边别 / 产品类型 / 规格 / 表面处理 / 订单数量 / 订单交期 / 外发回厂数(支) / 组装（车间、完成数(支)、预计完成时间）/ 订单数(支) / 成品仓库进销存（已入库数(支)、入库时间、未入库数(支)、已出货数(支)、出货时间、未出货数(支)、库存数量(支)）/ 状态。未入库数、未出货数仍取 `productionOwed`、`deliveryOwed`。
  - 页面订单数量在同一单元格显示原始订单单位（套或支），历史记录单位为空按支显示。外发回厂数按**零件支数**，折算后的订单数、组装和仓储数量按**成品支数**，这些固定单位统一在表头标明。页面与 Excel 主表共用 `LEDGER_QUANTITY_HEADERS`。不走外发的产品显示「—」。悬停外发回厂数可看合计欠数，逐部件欠数在展开行查看。
  - 主列表料厚用 `joinGroupField` 按部件组顺序去重，以「/」并列。产品类型用共享 `formatProductTypes` 显示中文组合。两项缺失时均显示「—」，Excel 主表复用同一口径。
  - 页面与 Excel 主表均用共享 `railSectionLabel` 显示订单产品的轨道节数，缺失时显示「—」。
  - 组装「预计完成时间」取最早一批未完成装配的 `plan_date`；组装完成数悬停提示最近实际完成日，逐批日期仍在展开行。
  - 入库时间取最近一次已确认入向正单日期（含期初，红字冲销本身不作为入库时间）；出货时间同理只取最近一次已确认销售出库正单日期。
  - 页面产品代码取 `item_no`（历史为空时回落 `material_code`），产品名称取订单 `product_name` 原文（历史为空时回落系统拼接型号），产品部件取各部件组类型去重并列。
  - 主列表「边别」取订单产品 `product_side`。卡口产品使用共享 `PRODUCT_SIDE_OPTIONS` 显示「左」「右」或「左右成对」，非卡口产品显示「—」。
- **台账顶部六张汇总卡只展示当前筛选口径的整体合计**，不提供「详情」超链接；逐行明细统一从下方台账展开行查看，避免卡片链接原地跳回当前页的无效操作。
- 台账（`order-ledger.service.ts`，`GET /order/ledger`）**按订单产品行一行**（2026-08-10 由部件组升级），四数**全部实时聚合、不落冗余列**；欠数为负（超产/超发）正常显示负数并高亮，不截断为 0。
  - 每行内嵌 `partGroups[]`（组类型/组型号/生产图号/版本/料厚/组支数/**外发已回货**）随列表一起返回——组数有限（一个产品最多 5 组），一页 20 行也就 60~100 行，一次 IN 查询就够；每展开一行再打一次接口反而更慢。展开行里逐笔流水才走 `GET /order/ledger/detail?orderProductId=`。
  - 台账生产单号在具备 `order` 查看权限时，单击按 `orderId` 在新浏览器标签页打开 `OrderForm` 的只读详情。双击生产单号列复制格内显示的单号并取消本次导航。复制统一走 `utils/clipboard.ts`，支持 HTTP 环境。
  - 主行升到产品级后，一行即一个产品，原先「相邻同产品行跨行合并」的 `span-method` 已整段删除。
  - **台账 Excel** 有「订单跟踪台账」和「部件组明细」两张工作表。主表沿用页面列序和两级表头，依次显示「规格(mm)」「规格(寸)」，在「订单数量」右侧单列「单位」，每个订单产品一行，末尾带合计。明细按 `partGroups[].sideProgress` 成行，按「主表序号」筛选可对应主表「序号」，并保留生产单号、产品代码、产品名称、产品边别、系统订单号、客户 PO#、订单产品行 ID 和部件组 ID。客户图号与颜色遵从业务字段开关。无需外发时回货与欠数留空，历史未分边回货独立成行，对应边别欠数显示「待核」。
  - 台账两张表使用等线、灰色表头、隔行底色、冻结表头和自动列宽。数量列保留数字类型、右对齐并以千分位显示。合计行和待处理状态使用独立样式。
- **台账编号与列头排序**：主列表优先显示业务「生产单号」，缺失时回落系统订单号 `ORD...`；系统订单号仍保留在接口与 Excel 追溯列。支持下单日期、交期、客户、生产单号、产品代码、产品名称、规格、原始数量与主要数量进度排序。字段白名单与类型来自 `shared/src/ledger.ts`，后端固定 SQL 映射，先排序再分页，空值始终置后、产品行 ID 降序兜底。默认/取消排序恢复下单日期降序；切换回第一页，导出透传同一排序，汇总口径不变。
- 台账 SQL 注意：`rows` 是 MySQL 8 保留字，列别名不能用它（已踩）。
- **欠数口径的唯一事实源是 [order-owed.util.ts](apps/server/src/modules/order/order-owed.util.ts)**：入向/出向单据族的 SQL 片段与参数定义在此，台账聚合与订单自动完结共用，**禁止任一处另写**——分叉后会出现「台账显示已交清、订单却挂在进行中」且查不出谁错。
- **订单状态自动同步（§3.1）**：成品出入库「确认」与「红字冲销」后，在**同一事务内**调用 `syncOrderFinishState`——进行中且**全部产品行**发货欠数 ≤ 0 → 自动完结；已完结但任一产品行回正 → 自动重开。要点：
  - 只有出向单据影响发货欠数，入库确认不会误触发；
  - 超发（欠数为负）算已交清；
  - 「完结」只是台账口径**不锁单据**，已完结订单仍可继续出入库，所以回正必须能自动重开，否则订单会被错误地挂在已完结上；
  - 作废订单（9）不参与，更新带 `status` 前置条件防并发覆盖；
  - 结果随接口回传（`finished` / `reopened` 订单号），前端 toast 提示——不提示的话用户会以为订单状态被人偷改了。

**数据可视化大屏（2026-10-05，screen 模块，只读）**

蓝色科幻主题全屏看板（标题「海宝订单数据大屏」）。前端 [views/screen/](apps/web/src/views/screen/index.vue)，后端 `screen.service.ts`。

- **两个入口、同一份数据**：后台顶栏「数据可视化」按钮（`stat:screen`，在「更换主题」左侧，新标签打开）→ `GET /screen/data`；车间电视免登录 → `GET /screen/public-data` + 请求头 `X-Screen-Key`。
- **访问码**：32 字节随机串，`t_system_config.screen_key_hash` **只存 SHA-256 摘要**（实体 `select: false`，完整配置接口不外露），明文只在「系统配置 → 数据大屏」生成当次显示一次；重置即旧码失效，关闭即清空。校验用 `timingSafeEqual`。未开启与码错误回同一句 401，不暴露是否开启。
  - TV 地址形如 `/oms/admin/screen#key=…`，访问码放 **hash**（不发给服务器、不进 Nginx 日志）；页面读到后存 `localStorage hb_oms_screen_key` 并 `history.replaceState` 抹掉 hash。
  - 免登录请求**刻意不走 `utils/request`**（[api/screen.ts](apps/web/src/api/screen.ts) 用原生 fetch）：那里的 401 会刷新 token、跳登录页，电视没有登录态。
  - 路由 `/screen` 是顶层路由、`meta.public: true`，`router.beforeEach` 对它放行无 token 访问——**新增免登录页照此打标，别在守卫里写死路径**。
- **面板分「实时 / 区间」并在标题右侧标注**：实时（进行中订单、双欠数、逾期、成品库存、客户欠数 TOP5、逾期未发货与近期外发回厂滚动列表、呆滞品结存、部件台账档数）不受时间筛选；区间（订单状态分布、主线流转、入库出库与外发回厂趋势、车间产出、区间出库、区间新订单）按业务日期统计。前端缺省「近30天」（滚动窗口——月初/季初选本月、本季只有几天，区间面板几乎全 0，电视上像坏了；服务端不传参时仍缺省本月），最长 366 天（服务端校验）；区间图表全为 0 时盖「所选时间段暂无数据」提示，≤62 天按日分桶否则按月，空桶补 0。
- **口径全部复用，禁止另写**：实时四卡与两张列表直接调 `DashboardService`（`loadCards` / `loadOverdueOrders` / `loadRecentOutsource` 为此改 public，模块已 export；客户欠数 TOP 新增 `loadCustomerOwedTop`，同用 `activeGroupsFrom`、欠数逐产品取正）；成品进出走 `order-owed.util` 单据族（入向含期初，同台账完成数）；装配完成按 `actual_date` 判定、不看 status 列；车间名走 `dictLabeler`。
- **流转节点里「外发」计零件支数**，其余是成品支数（同台账「部件 / 成品」分栏），节点下方单位文字写明，别改成同一单位。
- **画布宽高都铺满视口**（2026-10-05 使用方反馈「只适配了高度」后改）：逻辑高度固定 1080、逻辑宽度 = 视口宽高比 × 1080，再整体 `transform: scale`——16:9 / 21:9 / 32:9 都满屏、字不变形；逻辑宽不足 `MIN_W`(1800，约 4:3、16:10 以下) 时改按宽度缩放、逻辑高度变大，面板纵向拉长。三列按 26:48:26 比例分宽，**别改回固定像素列宽**（宽屏时只会拉长中间列）。标题框 600px **绝对居中**（原先放在 grid 的 `1fr 固定 1fr` 中列，右侧控件一多就把 1fr 撑宽、标题被推偏、控件溢出画布），`MIN_W`=1920 是按「右上角 7 个预设 + 日期框 ≈570px 放进标题框右侧」实测定的——改标题、增减预设按钮后要重新量。日期框宽度只能改 EP 变量 `--el-date-editor-daterange-width`（直接写 width 不生效）。日期弹层深色要把变量写到 `.el-date-range-picker` / `.el-picker-panel` 本身：EP 在这两个元素上**重新声明**了 `--el-datepicker-*`，只写在外层 popper 上会被就近声明遮住（区间格子曾因此一片白）。标题上有白色光影从左往右循环掠过（`::after` 叠同一行字 + `background-clip: text` 的斜向亮带，linear infinite、首尾帧亮带都在字外所以循环无闪；**标题底色刻意是浅天蓝 `#9fd8ff`，别改回近白**——白底字上白光影看不见）。左上角时钟旁有「全屏 / 退出全屏」按钮（Fullscreen API，以 `fullscreenchange` 同步状态；F11 进的浏览器全屏 API 感知不到，属正常）。`AppChart` 为此改用 ResizeObserver 观察容器（window resize 回调里画布还没按新逻辑尺寸重排）；60 秒刷新、页面不可见时跳过；滚动列表复用 `useAutoScroll`；「减少动态效果」下停流动线与滚动。配色**不跟随主题色**（`views/screen/theme.ts`）。
- E2E：`e2e-screen.mjs`（权限 / 参数守卫 / 朴素 SQL 对拍 / 访问码生命周期，37 项）与 `e2e-screen-tv.mjs`（无头 Chrome 走电视路径，8 项）。

**产品汇总查询（M9，「统计分析 → 产品汇总」，财务需求 2026-08-14）**

- 台账的「产品视角」姊妹页：跨订单把「相同产品」归并成一行，双页签（Tab1 累计口径 / Tab2 期间进销存）。后端 `product-summary.service.ts`（order 模块内），接口 `GET /product-summary(/export)(/period)(/period/export)`。
- **「相同产品」= 六要素聚合键**：`productLevelModel` | `railSection` | `dimensionMm` | 料厚签名（`joinGroupField` 按组序去重「/」并列）| `surfaceType` | `color`。trim 后按**字面值**聚合，**刻意不做数值语义归一**（「2.0」≠「2」分两行暴露的是录入不规范，正确动作是回订单修正）；聚合键**恒含颜色**，与 §5.7 显示开关无关（开关是展示开关不是数据口径）。
- **Tab1 复用 `findLedger` 应用层二次聚合，禁止另写聚合 SQL**（§4.4 全项目纪律）；台账口径（排除作废、完成数含期初、红字自然抵扣）自动继承。
  - ⚠️ **`onlyOwed`/`onlyOverdue` 绝不透传 findLedger**：那边是订单行级过滤，会把同产品已交清的订单行剔掉、聚合累计失真；本页「只看有欠数/有库存」一律在**聚合行**上过滤（E2E 有回归用例）。
- **Tab2 期间口径**：按**单据日期**切区间，`期末 = 期初 + 期间入 − 期间出 + 盘点净调整`（同一份流水推算，天然勾稽）；期初 = from 之前全部已确认单据的 `direction×quantity` 净额（**不分族**），期间入/出按 `order-owed.util` 单据族拆分（唯一事实源，禁止另写）。**跨期红字计入红字发生期**（期间数可为负，界面标红）——财务标准处理，别"修"成归属原单期间。全量区间下期末合计 = `t_finished_balance` 合计（E2E 断言）。
- 两个导出各用一个工作表，按「行类型」区分汇总和明细并通过「汇总行编号」关联。颜色列随开关显隐，规格列跟随默认查看单位；保留累计按订单产品行、期间按汇总产品计的 5000 行上限及空结果拒绝规则。
  - 累计表将各订单行的进度数量写入独立于产品汇总指标的列。期间各类行均标明统计起止日期，明细的计入汇总项沿用期间入库、期间出库和盘点调整单据族，计入数量保留符号。期间明细的表面处理和颜色取出入库快照，实际收发时间取成品库存事件，缺失时留空。
- 权限：菜单 `product-summary` 即页面读权限、导出 `product-summary:export`，挂 `analysis` 容器（sort 8，物料与设备之间）；**无迁移、不预置角色**（admin 启动自动补授，其余由管理员在界面授权——授完刷新页面即可，见 §二 权限变更生效方式）。

**送货单打印（2026-08-14，随货发给客户的纸质单）**

车间原本手工填 Excel，且**不同客户版式不同**。现从成品出库单一键出单（打印 + 服务端 PDF）。

- **锚点 = 成品出库单**（`biz_type='sale_outbound'`），一张出库单出一张送货单，**不新建业务表**：出库单就是发货动作本身，客户/生产单号/型号/规格/数量都已快照且受结存守卫，账实一致。取数 `GET /finished-stock/:id/delivery-note`（读权限即菜单码 `finished-stock`），PDF `GET /finished-stock/:id/delivery-note-pdf`（`finished-stock:print`，复用 `PdfService` 渲染前端打印页，同《生产任务单》做法）。
- **纸面渲染只有一份**：[DeliveryNoteSheet.vue](apps/web/src/components/print/DeliveryNoteSheet.vue)，打印页与「系统管理 → 打印模板」预览页共用。空白纸按已发布 `PrintProfileConfig` 动态取纸宽/纸高/边距/偏移/字体/线宽；预印纸走 [PreprintedNoteSheet.vue](apps/web/src/components/print/PreprintedNoteSheet.vue)。服务端 PDF 必须等待 `[data-print-ready="true"]`，不得退回只等待 `.print-sheet`（纸型与分页可能尚未就绪）。
- **纸面缩放预览统一走 [DeliveryNoteSheetPreview.vue](apps/web/src/components/print/DeliveryNoteSheetPreview.vue)**（纸面固定 210mm 宽，塞不进任何页面容器，凡"看效果"的地方都要缩放）：现有两处调用——「系统管理 → 打印模板」页、客户资料编辑弹窗里的「预览」按钮。两边各写一份 ResizeObserver + transform 会让缩放口径漂移，故第二处出现时即抽出（§4.4）。
- **客户资料编辑弹窗的模板预览**：字段旁一个「预览」按钮 → 弹出层显示样例数据渲染的纸面。**刻意不把客户表单改成子页面**——客户资料只有 9 个字段，弹窗够用；人事档案改子页面是因为它有四大段字段（§5.6）。未绑定模板时预览的是全局默认那套，与实际打印的取模板顺序一致。
- **「系统管理 → 打印模板」页**（查看 `system:print-template`、修改 `config:update`）：送货单客户版式仍由前端注册表维护；针式纸型、草稿/发布版本和两类单据默认值走 `/system/print-config`。纸型配置除进纸/成品尺寸外，必须保存 Windows 驱动首选项里的 `driverOrientation`（纵向/横向），以及主表单上的「字体缩放」80–160%（100=正文 12px；不藏进高级配置）。**方向相对的是 Windows 表单自身定义的宽高，不是纸看上去宽不宽**：自定义表单（如针式连续纸 `OMS 9.5x5.5` 定义为 241.3×140）按纸张实际走向定义，必须**纵向**；只有 A4/A5 等按竖长定义的标准纸型打横版才是横向。旧版本缺该字段时由共享包 `printDriverOrientationOf` 推断（标准纸型名且宽 > 高 = 横向，其余纵向），接口只补返回值、不改写历史发布快照；2026-10-15 前曾误写成「宽 ≥ 高 = 横向」，`migration-print-orientation-portrait.sql` 以新发布版本纠正存量。正式单据、设计器试打、校准页点「打印」时一律经 [browser-print.ts](apps/web/src/utils/browser-print.ts) 的 `printWithDriverOrientation` 临时覆盖 `@page`：纵向写 `size: auto`、横向写 `size: landscape`。⚠️ **交互打印不得声明宽 > 高的毫米尺寸**（Chromium 会据此判定横向写入 `DEVMODE` 并隐藏「布局」选项，针式连续纸整页旋转 90°——2026-10-15 前正是此因），**也不得用 `size: portrait`**（CSS 规定其长边竖直，会把宽纸页面框对调成竖长）。页面常驻的精确毫米 `@page` 只供预览与服务端 PDF 使用。五个内置回退纸型不能停用或删除（送货单：`21.8×14cm 针式打印纸`、`A5 打字纸（横向）`；入库单：`A4 打字纸（纵向）`、`21.8×14cm 连续纸`、`A5 横向`），默认纸型不能停用/删除。纸型只做单据类型全局默认，不增加客户绑定。**送货单模板预览、默认纸型设置、正式送货单与入库单打印页的纸型下拉必须共用 `runtime` 返回的选项**：仅取对应单据类型下启用档案的当前发布版本，不读草稿；发布配置完全相同的历史重复档案只显示一次，优先版本号更高、发布时间更新者。纸型档案页仍展示原始档案与版本历史，不能在各页面另写静态纸型数组。发布版本 `config_json` 是不可变快照，迁移或规格纠正也不得原地 `UPDATE` 历史版本；要修正时复制为新版本并更新当前发布指针。
- **纸型草稿表单**按「纸型与走纸」「打印位置」「版式」分组，底部保留保存草稿及发布提示，窄屏字段按可用宽度换行。「打印位置」分别填写左右偏移和上下偏移（mm）。左右偏移负数向左、正数向右，上下偏移负数向上、正数向下，两种打印模式均使用偏移。「版式 → 高级配置」的成品纸面边距仅在空白纸模式下显示，上、下、左、右独立标明，从成品纸面边缘向内留白。切换打印模式保留草稿中的边距数值。
- **套打设计器交互**：左侧可用字段必须拖入纸面添加，不保留点击添加；纸面在可滚动工作区水平、垂直居中，滚轮按鼠标指针所在纸面坐标缩放并保持该点位置稳定。字段落点、元素拖动和右下角缩放均以毫米换算，不能因预览缩放改变保存坐标。
- **耐斯克的「物料编码」与精工的「产品编码」是同一个字段**（产品行 `material_code`，客户方编码），只是客户叫法不同；**取不到时回退「客户图号」**（`CODE_FALLBACK`）——两个号客户都能对上货，印一个总比留空强。该回退**刻意不受 §5.7「客户图号」开关影响**：取值兜底与「要不要展示客户图号这个字段」是两回事，且停用该开关的厂本就不录这个号、回退自然取不到值。
- **送货单与入库单的表面处理 / 颜色口径不同**：两张单的列标题现均为「表面处理」（2026-10-24 使用方要求）。通用送货单取订单产品行的表面处理与颜色并按「表面处理/颜色」拼接（如「喷涂/黑色」），颜色为空时只印表面处理；订单产品行已删除时才回落出库明细快照。入库单仍只优先印表面处理中文名，表面处理为空或 `none` 时回落颜色字段原值。中文由服务端 `dictLabeler` 转，页面与 PDF 同值；该列仍受 §5.7 全局颜色开关控制（本地与线上均为开启）。
- **收货地址优先取订单产品行 `delivery_address`**（2026-09-25；纸面标签 2026-09-26 由「送货地址」改「收货地址」）：同一客户不同订单可能送不同地点，订单上的才是这一次的去处；订单没填才回落客户资料 `t_customer.delivery_address`；一单多个产品行地址不同时去重「；」并列（字段名仍叫 `customerAddress`，前端纸面组件不用改）。交货地址仍为选填，新增/编辑订单提交时不再弹提醒；未填时直接按上述回退规则打印。
- **送货单「产品名称」对分体行带出货形态**（`withRailSuffix` + `railNameSuffixOf`）；整品行保持订单原文、**不补「滑轨」**，但「分体」同样加括号。通用四联/五联的「产品名称」列必须优先取该字段，不得改回系统拼出的 `productModel`；仅在订单产品名称为空时回落产品型号 / 产品要求描述。入库单现与此一致：整品行印原文，分体行仍带外中轨/内轨形态。
- **通用版列序**（2026-10-24）：序号 / **客户PO#**（取 `poNo`，打印展示时去掉订单原值开头重复的字面前缀 `PO#`，不改订单数据；`2PO26070092` 这类正文不受影响）/ 生产单号 / **产品代码**（取 `itemNo`；不再取客户方编码 + 客户图号回落——现役订单客户方编码全空，原先印出来的实际都是客户图号。耐斯克/精工两套客户版仍保持各自的「物料编码 / 产品编码」表头并取客户方编码）/ **产品名称**（取订单 `productName`，不得优先取 `productModel`）/ **料厚** / **规格**（原表头「规格型号」）/ **表面处理**（订单表面处理 + 颜色）/ 单位 / 数量 / 备注。料厚与入库单同一取法（`loadThicknessByProduct`：各部件组料厚按组序去重「/」并列），经 `buildDeliveryRows` 的 `thicknessOf` 注入。列宽是**在单元格内**（含内边距）用纸面字体实测后分配的：16 位 PO# 需 15.2%、10 位单号/编码需 10.1%、「单位」表头 4.5% 会折成两行，改前先实测。
- **三套版式都印生产单号**（2026-09-25 给通用版补上，紧跟「客户PO#」之后；耐斯克版叫「海宝内部单号」、精工版叫「海宝单号」）。⚠️ 现役客户**全部未单独绑定模板、一律走通用版**，通用版缺列就等于所有送货单都缺——调整通用版列时对照这一点。通用版列宽合计须为 100%（含表面处理列）。
- **通用版与两套客户版的版式差异由三个模板字段承载**（2026-08-14 按新版纸质单改）：`metaStyle`（`consignee` = 两行式：收货单位 + 送货单号（2026-09-26 起标签不再带「NO:」）/ **收货地址** + 日期（2026-09-26 由三行式改：原「送货单位（我方公司名）」改印客户收货地址、原第三行我方电话传真与 `contactPhoneLine` 字段一并取消——抬头联系行已有）；`classic` = 客户+电话/地址+日期+NO）、列上的 `flag`（受业务字段开关控制的列，停用即整列不印）。通用版另有两点与客户版不同：**有独立「单位」列**（故数量列只写数字、表头不带 `{unit}`，`hasUnitCol` 判定）、**四联单**说明。
- **版式知识全在前端注册表 [delivery-note.ts](apps/web/src/constants/delivery-note.ts)，服务端一个字都不持有**：候选字段一律给全（PO#/物料编码/产品名称/产品要求描述/型号/规格/数量/生产单号/备注），显示哪几列、列叫什么名、品名取哪个字段，由模板配置决定。**加一套新客户模板 = 加一条纯数据配置**，不改后端、不写迁移。现役四套：`generic` 通用（四联）、`generic5` 通用（五联）、`nsk` 耐斯克-湖北（9 列，含空着的「单价」列供手填，签「业务」）、`jinggong` 精工（7 列，签「发货人」）。⚠️ 两套通用版**只差纸面右侧竖排的联次说明**，故共用 `GENERIC_BASE` 底座——别复制成两份列定义，改了一边忘另一边是迟早的事；`generic` 的编码不可改名（存量客户资料绑的就是它）。联次按全角/连续空格拆成多段沿纸面高度均分；针式短纸面须内收到表右、履带孔左（约 `right:4mm`），**禁止**再贴 `2.5mm`——会打进 LQ 不可印区只留下半个字。短纸面正文字号与 A4 对齐（12px × 纸型 fontScale，针式送货单默认 115%），行数多了走自动分页，不要靠把字收到 9px 来塞进一张。改字号只调纸型并发布，不要改纸面组件 CSS。
- **取模板顺序：客户资料 `t_customer.delivery_template` → 系统配置 `delivery_template_default` → 通用**；打印页可临时切换，**不回写客户资料**。编码在库里**不做值域约束**（值域写死一份就得前后端两处改），取到未知编码时 `deliveryTemplateOf` 回落通用模板而不是报错。
- **数量跟随订单单位**（`piecesToUnitQty`，共享包唯一实现）：全单单位一致时表头写「数量（套）」/「数量/支」（占位符 `{unit}` 由模板自带格式），**混着套与支时表头退化成「数量」、单元格各自带单位、合计分单位并列**——把两种单位加成一个数是错的。
- **含卡口产品的 left/right 在送货单上必须分别成行**（2026-11-02 使用方反馈）：通用版及客户专用版实际使用的产品名称 / 品名 / 型号候选值统一追加「（左）/（右）」；单边无法组成完整一套，数量保持支数并显示单位「支」，不得再把单边支数除 2 折成套。同一产品同一边别跨批次时才合并。实现在 [delivery-note.util.ts](apps/server/src/modules/finished-stock/delivery-note.util.ts) 的 `buildDeliveryRows`。
- **规格用送货单口径 `specTextOf`**：英寸录入印「17寸」、mm 录入印「425mm」，**刻意不用共享包 `formatDimension`**（那个产出 `17"（425mm）` 是内部界面口径，纸面那格只有几个字符宽）。
- 守卫（服务端硬拦，前端按钮同步禁用）：**非销售出库单**（入库/期初/红字都不是对客户的发货动作）、**已作废单**一律拒绝。出库选择、建单、编辑、确认和打印均以解析到的档案名称判断收货方，无档案时使用订单快照。确认时锁定订单并复核草稿明细。同名多码可以同单，地址、电话和模板按明细顺序取首个可识别档案。**草稿单允许打印**（纸质单常先随货走、后确认），页面顶栏标「单据尚未确认」。
- 制单 = 出库单创建人；业务 = 订单业务员；发货人 / 仓库收货人留空手签。**合计行只在最后一页打印**，右侧印单头备注（车间写「共19托」这类装箱信息）；不得在中间页重复整单合计，以免被误认成分页小计并浪费明细空间。
- 打印页是**顶层路由**（`/finished-stock/delivery-note`，不挂 Layout，原因见 router 注释），因此必须自己加载业务开关与运行时纸型。默认档案显示名为 **21.8×14cm 针式打印纸**：Windows 驱动进纸尺寸（含左右打孔边）按 **241.3×140mm（9.5×5.5 英寸）**、驱动方向必须选**纵向**（表单本身已是宽的），撕除打孔边后的成品纸面按 **218×140mm**，送货单内容在进纸页面中水平居中；`A5 打字纸（横向）` 为内置回退（标准 A5 竖长定义，驱动选横向）。方向设反会让整页文字旋转 90° 并缩小；页面顶部提示用户在打印对话框核对纸型与方向。网页不能直接改 EPSON/Windows 已保存的首选项。PDF 的 `profileId/version/templateCode` 必须与屏幕预览一致。「打印模板 → 送货单模板」必须加载当前发布纸型并按成品纸面尺寸预览，不得退回固定 A4。
- **内置送货单的自动分页上限固定为 50**（2026-10-24 修）：实际每页行数仍由隐藏真实纸面测出的可用高度与逐行折行高度决定，50 只是安全上限。旧版把连续纸 / A5 上限写成 6 / 7，导致每页固定只打 6 / 7 行、尚有大量空白就提前换页；存量内置纸型必须通过新发布版本纠正，不得原地改历史版本。管理员只有在确实要提前换页时才调低自动上限。

**入库单打印（2026-08-14，装配完工交仓库收货的内部凭证）**

车间原本手工填一张 A5 的《成品入库单》交仓库，主管/质检/制单三方签字。现从生产入库单一键出单（打印 + 服务端 PDF），做法整体照搬送货单。

- **锚点 = 生产入库单**（`biz_type='inbound'`），**不新建业务表**：入库单据本身就是入库动作，型号/规格/数量都已快照且受装配闸门守卫，账实一致。取数 `GET /finished-stock/:id/inbound-note`（读权限即菜单码 `finished-stock`），PDF `GET /finished-stock/:id/inbound-note-pdf`（`finished-stock:print`）。
- **守卫**：**仅 `inbound` 可打**（期初是上线前存量补录、销售出库是发货、红字是冲销更正，都不是车间实际的入库动作，即便方向也是入库）、**已作废单**、**无明细**一律服务端硬拦，前端按钮同步隐藏/禁用；**草稿单允许打印**（纸质单常先随货走、后确认），页面顶栏标「单据尚未确认」。
- **纸面列与取值口径**（2026-11-02 使用方再次确认）：序号 / 生产单号 / **产品代码**（货号 `item_no`）/ **产品名称**（2026-10-21 起整品行直接打印订单 `product_name` 原文，**不自动补「滑轨」**；分体滑轨行仍由 `withRailSuffix` + `railNameSuffixOf` 带外中轨/内轨形态，避免同名分体行无法区分；名称里的「分体」仍由 `bracketSplitWord` 加全角括号）/ **边别** / **规格**（送货单口径 `specTextOf`）/ **料厚**（各部件组料厚按组序去重「/」并列，`loadThicknessByProduct`，与台账 joinGroupField 同写法）/ **表面处理**（`colorTextOf`：优先印表面处理中文名，空值时回落颜色）/ 单位 / 数量 / **存放位置**（取明细备注）。原「类别」列已删除。单头三项：车间 ｜ **入库日期**（单据日期）｜ 入库单号。签名栏从左到右 **制单 / 质检 / 审核**（原「主管」改名「审核」挪到最右）。11 列列宽合计 100%，边别列所需宽度主要从产品名称与存放位置匀出；A5 只有 128mm，改列宽前必须实测。
- **「入库单号」直接印系统单号**（`FGI260814-0001`），**不加 `NO` 前缀，也不像送货单那样派生日期形态**——内部凭证，印原号才能直接回查到单据。同理**不新增采番**。
- 入库单产品代码、产品名称、表面处理的列宽分别为 15%、20%、9.3%，给含规格后缀的货号留出空间。产品名称的表头居中，明细左对齐。长文本仍按实际纸面折行并参与自动分页。
- **列集合直接写在纸面组件里、不进客户模板注册表**（[InboundNoteSheet.vue](apps/web/src/components/print/InboundNoteSheet.vue)）；纸型尺寸与套打位置则由针式纸型档案管理。入库单同样有全局默认纸型，但没有客户级绑定。「表面处理」列仍受 §5.7 全局颜色开关控制。
- 默认纸型为 **A4 打字纸纵向（210×297mm，驱动方向纵向）**；另保留 **241.3×140mm 驱动进纸 / 218×140mm 成品纸面、驱动方向纵向**的连续纸和 A5 横向（210×148mm，驱动方向横向）供打印时临时切换。页面常驻 `@page { size: 驱动进纸宽mm 驱动进纸高mm; margin: 0 }` 供预览与 `PdfService preferCSSPageSize` 精确出 PDF；用户点「打印」时按纸型档案方向临时覆盖为 `size: auto`（纵向）或 `size: landscape`（横向），实际纸张尺寸由打印对话框所选驱动纸型决定。连续纸成品纸面在驱动页面中居中、四边距在纸面内部实现。
- 多页由应用层先分页，再逐页渲染完整单头、表头和签名栏；单据纸不显示页码。自动分页必须从隐藏的真实纸面测量「纸面内容底部 − 明细表起点 − 表头/合计行/签名栏」得到末页明细可用高度，再按每行实际折行高度分页；送货单中间页不显示合计行，必须把实测的合计行高度加回中间页容量，末页仍预留合计行。`rowsPerPage` 只作每页行数上限，禁止用「基础行高 × 行数」代替物理可用高度；固定分页仍严格按配置行数切页，只隐藏中间页合计。每个 `.print-sheet` 对应一张物理纸并 `break-after: page`，禁止依赖浏览器把一个长表自然劈页，否则会跨连续纸撕纸线且签名栏无法逐页重复。
- **内置 A5 横向及 21.8×14cm 连续纸入库单的自动分页上限为 50**：与送货单一样，一页能排多少行由实测高度和签名栏所需空间决定。存量内置空白纸自动分页仍为 A5 的 8 行或连续纸的 7 行上限时，分别追加修正发布版本，原版本快照保留；固定分页和已自定义的上限沿用各自配置。
- **内置空白连续纸入库单的基础版面宽 215.3mm**。按 241.3mm 进纸宽、每侧 8mm 孔区及 5mm 留白计算，对应 218mm 成品纸面内左右边距各 1.35mm。横向容器按驱动进纸宽渲染并计入两侧孔边，整体使用档案的 −10mm 横向校准。`migration-print-inbound-continuous-offset.sql` 与 `migration-print-inbound-continuous-margins.sql` 依次为仍用旧默认值的内置档案追加发布版本，保留历史版本和自定义校准。
- **连续纸入库单的「存放位置」列向右扩出可用空白的一半**。以横向校准后的表格右缘到成品纸面右缘为可用空白，超过成品纸面右缘的撕边孔带不计入。可用空白为零时沿用原宽。仅末列和表格总宽随之增加，其他可见列的物理宽度保持一致，表面处理列停用时也按可见列的原比例计算。预览、实打、PDF 和自动分页测量共用此布局。
- **三类业务单据的表格单元格必须全部支持自动换行**（2026-10-24）：生产任务单、入库单，以及通用四联/五联、耐斯克、精工等全部送货单模板的 `th/td` 均不得使用 `white-space: nowrap`、省略号或单元格级 `overflow: hidden` 裁掉内容；中文按正常断行，连续 PO#、产品代码、图号、表面处理等在格宽不足时用 `overflow-wrap: anywhere` 兜底。空白纸送货单/入库单折行后的真实行高必须继续参与隐藏纸面的自动分页测量；预印套打的明细格同样保留换行与完整内容，不得静默截字。
- **含卡口产品的 left/right 在入库单上分别成行**（2026-11-02 使用方要求）：使用独立「边别」列显示左 / 右，**不得把边别拼进产品名称**；非卡口显示「—」。单边无法组成完整一套，数量保持支数并显示单位「支」；同一产品同一边别跨批次时才合并。送货单同样按边别分行，但因客户模板列集合不同，将边别拼在品名候选值末尾。两张单共用 [print-note.util.ts](apps/server/src/modules/finished-stock/print-note.util.ts) 的 `mergeByProductSide`、规格 / 单位 / 合计逻辑。
- **纸面「车间」= 单头值优先，为空时回溯装配批次**（2026-08-14 使用部门反馈补）：入库单的 `work_team` 是**选填**的，不填就会印出一张车间空白的单子。装配车间的事实源在**批次级** `t_assembly_batch.workshop`（§5.6：订单环节不安排车间），故按本单涉及的订单产品行聚合，一单来自多个车间时去重并列（`GROUP_CONCAT(DISTINCT …)`，与装配列表、订单跟踪台账的「装配车间」列同一口径）。**回溯不到（未排产/批次没填车间）就留白**给仓管手写，不硬造。车间值由服务端经 `dictLabeler` 转中文后下发（页面与 PDF 同一个值，纸面组件不必再引字典）。
- 制单 = 建单人，质检/审核留空手签；**纸面不印合计行**（模板没有这一行，但 `totals` 照常返回备用）。
- 打印页同为**顶层路由**（`/finished-stock/inbound-note`），§5.7 的「必须自己 `featureStore.load()`」同样适用。

**生产BOM（2026-08-14，production-bom 模块，「工艺管理 → 生产BOM」）**

按生产图号维护的成套物料清单，两表 `t_production_bom`（表头）+ `t_production_bom_item`（物料明细）。

- **纯工艺资料、不参与任何业务流转**：不与订单/外发/装配/成品/台账联动，也不被它们引用（全库仅权限清单与 app.module 引用本模块）。**别把它接进四数或闸门**——要做「按 BOM 算用料/备料」那是 V2 的新需求，得先按 §4.4 设计。
- **唯一业务键 = (生产图号, 版本号)**（`uk_production_bom_drawing_version`），同图号多版本并存。版本经共享包 `normalizeVersion` 归一后比对（与开单信息同口径）；服务端 `assertUnique` 先查、唯一键兜底，冲突报 409。
- **关联全是可空的软关联 + 名称快照**（§5.5 快照原则）：`process_info_id`（开单信息）、`customer_id`+`customer_name`、明细的 `material_id`（部件信息）、`supplier_id`+`supplier_name`。客户/供应商下拉 `allow-create`，主数据没维护到的直接手输；**主数据后续变更不回写已存 BOM**。因为不持有硬引用，**删 BOM 不做引用检查**，删客户/供应商/部件也不受 BOM 牵制。
- 表单的开单信息 / 部件远程选项走 `GET /production-bom/process-options` 与 `/material-options`，**只挂 `production-bom` 菜单码**——同 §2.1 跨页引用思路，建 BOM 的人不必另有开单信息/部件信息菜单。部件选项只列 `status=1`。
- 明细校验：零件名称必填；**「数量/套」与「单耗kg/支」至少一项 > 0**（标准件按个数计、板料按单耗计，两种口径都合法）；单位缺省 `PCS`；`split_left_right` 只是标记，**不像订单那样按左右拆行**。单份 BOM 明细上限 `EXPORT_ROW_LIMIT`(5000)。
- 编辑 = 表头 update + **明细整体删除重建**（同订单口径，§5.6）；明细无审计列、`sort` 按提交顺序重排。
- **不采番、无单据号**：它是主数据，生产图号+版本就是业务键。
- **批量导入**（`production-bom:import`）：
  - 一张平表、一行一条明细；同一 BOM 可**每行重复表头，也可只填首行、下方留空继承**。同一 BOM 的明细**必须连续**，隔开再出现即报「重复分组」——防止两段数据被静默拼成一份。
  - 同一 BOM 各行的客户/产品名称/制表人/制表日期不一致即报错；制表人缺省当前用户、制表日期缺省今天；按生产图号自动挂上开单信息 `process_info_id`。
  - 整批校验通过才落库、逐行错误经 `errors` 回传（§4.3）；「覆盖更新」开关命中已有 (图号, 版本) 时**整份替换**表头与全部明细，不做明细级合并。旧模板「名称」列兼容映射到「零件名称」。
- **导出**（`production-bom:export`，前端走 `useExcelExport` 预检 + 确认）：
  - 批量 `GET /production-bom/export`（支持 `ids` 只导所选）：Sheet1「BOM汇总」列序**与导入模板一致**（导出可直接改完回导），其后每份 BOM 一张 A4 横向正式表。上限 **100 份 BOM**（`BOM_EXPORT_LIMIT`，每份一张 Sheet，多了工作簿不可用）且合计 ≤ 5000 条明细，空结果/超限一律拒绝。
  - 单份 `GET /production-bom/:id/export`：只出正式表、不带汇总页，文件名 `{图号}_{版本}_BOM.xlsx`。
  - ⚠️ 正式表是**手工排版**（自有边框/打印设置 `appendFormalSheet`），不走 `styleSheet`；汇总页仍走 `styleSheet`。
- 权限：菜单 `production-bom`（读）+ `:create` / `:update` / `:delete` / `:import` / `:export`，挂 `process`（sort 2，开单信息之后）；**无迁移授权、不预置角色**，由管理员按需授予。

**部件台账（M5，`t_part_balance` + `t_part_adjust`）**

- **属性锚定、不挂订单**：部件在表面处理前是通用半成品，同属性不分订单，故用 **7 维唯一键**（部件/边别/货号/节数/产品类型组合/料厚/规格）而非订单锚点。
- 7 维**全部 NOT NULL DEFAULT ''/0**：留 NULL 会让 MySQL 唯一键失效（多 NULL 不去重），同一档部件分裂成多行。归一集中在 service 的 `normalizeDimension`，**调用方禁止自行拼**；产品类型组合串必须经共享包 `normalizeProductTypes` 规范化，否则「普通,自锁」与「自锁,普通」会分裂成两行。
- **余量只有一个写入口 `POST /part-stock/adjust`**：按 7 维定位（不存在则建行）累加 `delta` 并写一条 `t_part_adjust` 流水。**刻意不提供「直接设置余量」的接口**——§4.6 要求「不直接改数无痕」，一切变动必须带 delta + 原因，否则事后无法回答「这个数怎么来的」。期初录入与手工调整走同一入口，靠 `source`（opening/manual）区分，期初同样留痕。
- 调整后余量不得为负；`delta` 不接受 0（无意义的空流水）；行锁后累加防并发丢失。
- V1 是**独立参考台账**：不与外发/成品单据联动（§2.1，无报工则无采集点），联动列入 V2（§10）。
- **批量导入导出（2026-08-12）**：导入是**批量调整**而非「设置余量」——模板列是「调整量(±) + 调整原因」，每行按 7 维定位后累加并留一条流水。**模板绝不能给一列「余量」让人填目标值**，那等于绕开流水直接设数，破坏「不直接改数无痕」。整批一个事务、全有全无（累加语义下部分成功会让重提整批的行被加第二次）；「调整后余量为负」也在事务内，触发即整批回滚。
- **必填字段的每个约束都要给中文 message**：字段缺省时多个约束同时失败，只要有一个没给 message，用户看到的就是「must be a string」这类英文（本模块已踩，E2E 抓出）。

**人事档案与员工编码（employee 模块）**

编码规则的权威来源是《海宝五金员工编码管理规则》（行政人事部），双端事实源为共享包 [employee-code.ts](packages/shared/src/employee-code.ts)。

- **10 位纯数字：`2位厂区 + 2位年份标识 + 3位部门 + 3位部门流水号`**，新增员工时由服务端自动生成，`empNo` **客户端传了也不采信**（§5.5 防伪造）。
- **年份标识位**：`2026-01-01`（含）之后入职取公历年份后两位，之前的存量老员工统一 `99`。**99 只是存量标识**——工龄/年假一律以 `hire_date` 为准，禁止从编码反推入职时间。
- **部门编码落在 `t_department.hr_code`（3位），不写死在代码里**：部门是会增减的主数据，硬编码迟早与库对不上。未配 `hr_code` 的部门建档即被拒并提示去「基础数据 → 部门信息」配置。初始映射为规则第三段部门表的 `001`~`011`（生产/仓储/行政人事/业务/品检/技术研发/财务/采购/模具/IT/计划），**两条路径都要给到**：存量库由 `migration-employee-code.sql` 按名称回填（缺的部门自动补建），全新安装由 `seed-data.ts` 的 `DEPARTMENTS` 种下（`db:init` **不跑 migrations**，只种子建库，漏了它新库会一个编码都没有）。**改任一处必须同步另一处**。
- **流水号走 `NumberGeneratorService`**（§5.4），计数键 `EMP:{厂区}{年份}{部门}`。**跨年自动从 001 重来不需要额外逻辑**——年份位变了就是另一个计数键。
- **生成编号需要三项前置信息：厂区 / 入职日期 / 所属部门**，缺一即拒绝并给出「这一项决定第几位」的中文提示。
- **编号终身不变**——注意规则四把这条**限定为「正式员工」**：`update` 恒取库中 `empNo`、无视传入值。⚠️ **跨厂区调动只改 `plant_code`，编码里的厂区位仍是入职时的厂区——两者不一致是设计如此，不是 bug**。
- **非正式用工一律带前缀**（规则五，2026-08-11 由 2 类增补到 4 类）：实习生 `S` / 临时工 `L` / 学徒 `A` / 劳务派遣工 `P`，**只有 `formal` 正式工无前缀**。前缀后方 10 位数字的编排逻辑与正式工完全一致（同一组 `厂区+年份+部门` 共用计数），方便人事统一统计。`intern` 字典项由迁移补入 `emp_type`。**不要给规则未列出的类别发明前缀**（附则：编码架构变更须三方评审）。
- **唯一允许换号的场景是「用工属性变更导致前缀应变」**（规则五：学徒期满转正、派遣工转自有正式工等，均需注销原前缀编号、重新核发，原编号归档留存）。判据用共享包 `needsEmpNoReissue(旧, 新)`（**比较前缀是否变化**，故也覆盖规则没写的 实习生 S → 学徒 A 这类横向变更），且必须由前端显式传 `regenerateEmpNo`（用户在弹窗确认过），服务端二次校验才放行——编号是工牌/考勤/薪资的对账依据，**不做静默改号**。年份位仍取本人入职日期（转正不是重新入职，工龄连续）。
- 离职编号永久封存：流水号只增不减、不回收，天然满足「严禁二次分配」。离职返聘 = 新建档案、生成全新编号；派遣工用工结束同理（劳动关系属外派公司，本厂只登记用工厂区与部门）。
- **岗位不是字典，是主数据**（2026-08-11 由 `hr_position` 字典升级）：`t_employee.position_id` 引用 `t_position.id`，与同表 `dept_id` 同款；列表/详情由 `attachNames` 解析出 `positionName`，**解析时不过滤停用岗位**——岗位停用只是不再进下拉，已挂在员工身上的历史岗位仍要显示得出名字。
  - 岗位下拉走 `GET /position/all`（**跨页引用型只读接口，仅需登录**）：传 `deptId` 回「该部门岗位 + 通用岗位（`dept_id` 为空）」。**通用岗位必须带上**，否则「文员」「司机」这类跨部门岗位在任何部门下都选不到。
  - **过滤只是录入引导，服务端不校验岗位与部门是否匹配**——借调、一人多岗是现实存在的。前端换部门后若已选岗位不在新范围内会**清空并提示**，另有「显示全部岗位」开关兜底。
- **人事档案的录入/编辑是独立子页面**（`/hr/employee/form`，2026-08-11 由弹窗改），原因是字段有基本信息/教育背景/用工属性/车间属性四段，弹窗塞不下。按 §一 前端架构注册在 `constantRoutes` 并带 `meta.activeMenu: '/hr/employee'`，否则侧栏不高亮。

**呆滞品管理（2026-08-11，dull-stock 模块）**

逐批跟踪暂时没有正常去向的整品和部件。用 `t_dull_stock` 保存档案和库存数量，用 `t_dull_stock_flow` 保存库存变动流水。

- **独立台账，与订单跟踪台账四数、成品库存 `t_finished_balance` 完全不联动**：呆滞品已不属于任何订单，它的出入库不影响任何订单欠数，也不进 `/stock-balance` 页。别为了「口径统一」把它接进台账。
- **一行 = 一批呆滞货，刻意不设属性唯一键**：同货号同客户会先后产生多批呆滞，逐批建档才追溯得到来源与处置进度。这正是原纯属性期初行做不到的（靠属性指纹唯一，同属性只能一行）。
- **建档日期是档案属性，不是出入库流水日期**：`filing_date` 记录这批货建立档案 / 纳入呆滞品台账的日期，新建与编辑均必填，并固定放在建档表单第一项（产品代码之前）；列表、导入、导出同步展示，存量按原 `created_at` 的日期回填。期间进出数量仍只看流水的 `flow_date`，不得拿建档日期代替。
- **档案属性含料厚**（2026-11-02）：`t_dull_stock.material_thickness` 为选填文本（如 `2.00`、`1.2×1.0×1.2`），新增/编辑、列表、导入、导出及呆滞品送货单取数同步带出；不能拿规格 `dimension_mm` 代替料厚。
- **四个数**：`结存数 = 期初数 + 入库数 − 出库数`。期初数建档时录、可编辑；**入库数/出库数只由 `createFlow` / `removeFlow` 驱动**，任何地方不得直接写这两列（§4.6「不直接改数无痕」）。流水必须带共享包定义的 `flow_type`：`customer_return` 客户退货（入）、`production_issue` 生产领料（出）、`production_inbound` 生产入库（入）、`shipment` 出货（出）；方向由类型唯一推导，前后端不得再让用户自由组合类型和方向。`flow_date` 默认登记当天，允许补录历史日期，禁止未来日期。
- **单位按行自选 `set`/`piece`**，该行四个数量列一律按本行单位计（这是全局「一律以支为准」的**唯一例外**，因为车间盘点习惯按套报数）；页面与 `GET /summary` 的合计用共享包 `toPieces` **折成支**，汇总口径仍然统一。**已有流水后单位不可改**（改了历史流水记的数含义就变了），服务端硬拒。
- **结存不得为负**：登记出库、编辑期初数、删除入库流水三条路径改完都要复核，为负整笔事务回滚。所有改数路径先对档案行 `SELECT … FOR UPDATE`。
- **流水可整条删除**（与部件台账 `t_part_adjust` 的「只能反向调整」不同——呆滞品是可修正的管理账，不是凭证账）：删除时同事务回滚该笔对累计数的影响。删入库流水会让结存减少，若已出掉就会为负 → 拒绝（说明该删的是那笔出库）。
- **「变动后结存」刻意不落库**：流水可删，存了快照就会在删掉中间一笔后让后续所有行集体失真、还得回填。改由 service 按 `id ASC` 从档案期初数累计推导后返回。
- **月份筛选与月度台账（2026-11-02）**：首次进入与重置月份留空、关闭「只看有结存」并全量加载档案；选择自然月后，前端以 `flowDateFrom=月初 / flowDateTo=月末` 成对查询。列表保留截至月末已建档的全部批次（不能只列本月发生过流水的货），实时计算「月初数 + 客户退货 − 生产领料 + 生产入库 − 出货 + 盘点净调整 = 月末结存」，四类变动同时返回数量与发生日期；顶部按支汇总月初、四类变动及月末结存，导出复用同一口径。月度数不落冗余列；月初数 = 档案期初数 + 月初前全部流水净额。月度视图勾「只看月末有结存」时按**所选月月末**判断，不能拿当前 `balance_qty` 判断。
- 切换月份或清空月份时，重新加载当前页已展开的流水。档案列表、汇总与每个档案的展开明细均按请求顺序丢弃过期响应。
- **产品部件是可选档案属性**（2026-12-12）：`product_part` 允许整品、内轨、中轨、外轨、外中轨、外内轨；它描述该批呆滞库存的形态，不建立订单部件组，也不与订单、成品或部件台账联动。列表和 Excel 显示中文标签，旧档案可为空。
- 呆滞品列表的关键词可匹配产品部件中文名。库存变动、选择出货送货单和删除档案时带出部件供核对。已填部件的呆滞品送货单在品名后标注部件，继续使用现有纸型。
- **批量导入导出（2026-08-12，2026-11-02 补料厚/月报，2026-12-12 增产品部件）**：导入**每行新建一条**（本模块刻意无唯一键，同货号多批各建各的），故**没有「覆盖更新」开关**，重复导入会重复建档——弹窗提示与模板说明页都必须写明这一点。模板只含建档字段（含建档日期、料厚、可选产品部件、期初数），**库存变动不可导入**（它们是流水累计值，唯一写入口是「登记库存变动」）。整批全有全无：部分成功不会把数加错，但用户改完坏行重提整批时成功的那些会**再建一遍**。月份为空导出累计台账；选择月份后导出月初、四类变动的数量/日期与月末结存。Excel 在「客户」与「生产单号」之间列出所选「产品部件」；「表面处理」按 `surface_type` 字典映射中文，兼容历史值 `Galvanized steel` →「镀锌钢」。
- **客户、生产单号均为选填的来源快照，允许同时为空**：部分呆滞品已无法确认原客户或原生产单号，不得为了通过校验逼用户虚构来源；能确认客户 Logo 或来源单号时如实填写。两字段均为纯文本，不关联 `t_customer`、不校验订单是否存在（客户下拉 `allow-create`，主数据没维护到的不挡录入，同外发加工商）。
- 流水是轻量记账行，**不落业务单号、不采番**；`shipment` 出货流水可打印送货单，打印号按 `DSO + 流水日期 + 流水ID` 派生，不新增序列表。送货单复用现有纸型、客户模板与打印页，一笔出货流水对应一张、只取该笔数量；档案客户为空时服务端拒绝打印并提示先补客户。入口与 PDF 受 `dull-stock:print` 权限控制。档案**有流水时禁止删除**（§5.5「被业务引用后限制删除」）。
- 前端「表面处理 → 颜色」**联动带出**（电泳→黑色、喷涂→白色，新增行默认电泳/黑色），映射在 `web/constants/dict.ts` 的 `SURFACE_DEFAULT_COLOR`（仅前端用，不进共享包，服务端不校验）；**用户手改过颜色后不再覆盖**。
- **颜色走本模块自己的开关 `dull_stock_color_enabled`，不受全局 `color_field_enabled` 管**（§5.7）：呆滞品的表面处理+颜色是配套的辨货依据，而全局开关是给「订单/外发口径用不到颜色」的厂关的，合用一个会出现「关了全局颜色、呆滞品认不出货」。页面取值用 `useFeatureFlags().dullStockColorEnabled`，**不要再与 `colorEnabled` 相与**。

**期初录入（M5，opening 模块）**

- **纯编排模块，不自己写库**：成品期初走 `FinishedStockService.createOpeningBalance`（§6 明确「内部走 finished-stock 通道」），部件期初走 `PartStockService.adjustInTx` 且 `source='opening'`。各自另写一套写库逻辑会立刻造成口径分叉，这是本模块存在的唯一理由。
- 成品期初**建单后同事务立即确认**、不留草稿：录入页本身即「确认」语义。单据仍在成品出入库列表可见、可红字冲销纠错，追溯性没丢。
- 成品期初**只有「挂订单行」一种形态**（`orderProductId` 必填，2026-08-10 由部件组升级，与成品明细同锚点）：快照由服务端经 `ProductSnapshotService` 读订单侧，计入台账「完成数」、参与成品欠数。
  - ⚠️ 原「**纯属性行（不挂订单）**」形态已于 **2026-08-11 整体下线**（系统尚未上线，无历史数据需迁移）：已完结订单剩下的成品改由**呆滞品管理**承载——那里能记客户/生产单号、能持续登记后续出入库，而纯属性期初行录进去之后再也动不了（出入库单必须挂订单产品行）。DTO 的九个属性字段、`buildOpeningItems` 的纯属性分支、`attrKeyOf` 均已删除；`t_finished_balance.attr_key` **保留但恒为空串**（它是 `uk_balance` 唯一键的组成部分，删列要连带重建唯一索引，收益不抵风险），列注释已随迁移订正。**新代码不得再产生锚点为 0 的成品明细/余额行。**
- 期初豁免装配闸门（§4.5），但计入台账完成数 —— 与 §5.1 的「完成数含期初 / 闸门排除期初」一致。
- **部件期初整批全有全无**（同一事务）：部件台账是**累加**语义，部分成功后用户改完坏行重提整批，已成功的行会被加第二次、直接把账做错。出错提示带行号，改完整批重提不会重复计数。这也与项目既有导入约定（客户导入「整批校验通过才落库」）一致。
- **「期初补录」开关 `is_opening` 只是个区分标记，不改变任何行为**（2026-08-11 核实并订正文档）：全项目**没有一处代码读它做校验豁免**。订单级客户、生产单号、下单日期及产品级产品名称、订单数量、订单交期等必填与日期先后校验，期初单一律同样执行。它现存的作用只有两个：订单列表打「期初」标签，以及日后统计时可据此剔除期初单。**不影响四数口径**（台账、导出、欠数聚合都不读该字段）。
- **期初只能挂「期初补录」订单**（2026-08-11 补的闸门，双层）：
  - 前端引导——期初页调 `/finished-stock/group-options` 时传 `onlyOpening=true`；交期初值受「查询设置 → 默认日期范围」控制（关闭时留空查全部，启用时取前后半年），选择器只列当前交期范围内 `is_opening=1` 的订单，用户可改宽或清空交期查看旧单（该接口与成品出入库建单共用，**不传 `onlyOpening` 就是全部订单类型**）；
  - 服务端硬闸门——`buildOpeningItems` 逐行校验 `snap.orderIsOpening === 1`，否则拒绝并给出「去哪里开开关 / 正常订单该走哪条路」的指引。
  - **为什么必须拦**：期初豁免装配闸门（§5.1），若能挂到正常订单上，就等于绕过「Σ已完成装配 − Σ已入库」凭空给该订单加完成数与库存。为此 `ProductSnapshotService` 增补了 `orderIsOpening` 字段（§一：下游要新快照列一律加在快照服务里）。

- 口径核算脚本 `pnpm --filter server verify:ledger`：**绕开业务代码**用最朴素 SQL 从原始单据重算四数再比对，两条独立路径算出同一个数才算数。改台账聚合后必须重跑。

**上线试单清理**

- 「系统配置 → 危险操作」用 `config:cleanup` 和有效 `SYS_OPR` / 内置 `admin` 身份双重校验。可按 `t_order.created_at` 的北京时间闭区间或一组完整生产单号定位。生产单号用常见分隔符拆分、去重并逐个区分大小写精确匹配，英文双引号保留单号内的分隔符。预览列出未匹配单号，预览凭证绑定整组单号。须先分页预览，再用同账号短效凭证和「清理」口令二次确认。无全库或单次订单数门槛。
- 按生产单号级联清理时，共用成品单据按已核实的订单及产品行归属拆分。删除试单明细及对应红字明细，含范围外明细的单头继续保留，清理后无明细的关联单头一并删除。共用链出现归属或红字异常时保留该链。按日期级联仍保留触及范围外订单的关联链。独立冲突页及 Excel 共用账号绑定的只读凭证，按当前清理模式显示保留订单与范围外订单，客户栏遵从全局显示开关。
- 按生产单号预览后，同时具备 `config:cleanup` 和 `ledger:export` 的清理操作员可导出全部命中订单的台账。预检与下载用同账号的短效凭证复核命中订单，按台账口径排除已作废订单，复用台账主表与部件组明细的 Excel，单次行数上限与台账导出一致。
- 执行凭证绑定清理模式及完整的可删、保留范围。按成品单头、订单范围和相关行加锁，同事务复核、删除并返回实际数量。成品草稿编辑与新增共用父订单行锁。保留日志、文件、单号序列、主数据与独立库存台账。订单创建时间索引和存量授权由 `migration-business-cleanup.sql` 同步。部件行订单、外发记录产品行索引由 `migration-business-cleanup-links.sql` 同步。

**库存盘点（设计文档 §4.12）**

- 成品、部件、呆滞品沿现有库存身份抽盘或全盘。盘点时按位置计数，汇总到库存行。呆滞品的 `product_part` 随候选、盘点快照、明细及 Excel 清单展示，并可参与关键词筛选；库存身份仍按呆滞品档案行 ID 唯一，不改变库存调整口径。初盘接口隐藏账面数量，差异复盘与确认库存调整是独立权限。
- 呆滞品差异处理、库存调整预览和盘点结果使用开始时的部件快照。呆滞品实盘模板预填「产品部件」列供核对，导入继续兼容不含该列的模板。
- 盘点列表按页签独立保存筛选与分页。盘点单号按字面部分匹配，可叠加台账、范围、状态、建单日期与多词关键词；列表与总数共用服务端条件。文字输入防抖，下拉、日期、清空和重置立即从第一页查询。
- 抽盘范围选择器在条件变更后从第一页自动查询。文字和规格输入复用 `useDebouncedSearch`，清空条件、切换下拉或复选框立即刷新。「重置」恢复默认筛选，保留当前每页条数和已选库存行。
- 删除盘点单复用 `stocktake:manage`。创建人可删除自己的空草稿、从未录入任何计数的已取消单（含日常和停产盘点）。列表、详情和删除接口共用查询条件，检查全部轮次、库存调整和下游引用，计数为 0 同样保留。事务内锁台账及单据后复核资格，同时删除快照和表头，停产取消单累加该批次的 `deleted_task_count`。结案核对现存单数加已删除取消单数等于三个台账，删除操作保留日志。增量结构见 `migration-stocktake-deleted-tasks.sql`。
- 「开始盘点」时记录账面库存并占用范围，两者同事务。库存变动经过同一台账锁并写库存事件。盘点调整及迟到收发更正保留原单、原行、账面库存截止时间与确认日期。已确认凭证通过反向凭证处理。
- 现场盘点清单复用 `stocktake:export` 与导出预检。初盘取整单快照行，差异复盘取需复盘行的各初盘位置。A4 横向单页宽、纵向分页，每页重复单号和表头；实盘数及时间留空，不输出账面数、历史数量或差额。明细序号按完整列表排序，模板序号对应导入模板的行标识。
- 差异清单沿用同一导出权限。待核对清单仅取差异处理阶段已盘且当前差额非零的行；正式盘盈盘亏清单仅取已完成单的确认快照。预检与下载均校验阶段，明细序号沿用完整列表，盘盈与盘亏分别按原单位汇总。
- 未录计数与实盘为零须区分，预览、详情与结果清单均沿用该口径。多个账外行并入同一库存行时，按合计实盘数校验覆盖量。盘中对账和已完成盘点的迟到收发核对均按「点数先、未明确、收发先」排列同秒位置计数。
- 初盘提供「待重新取数」标志供现场处理，账面数量和差额继续盲盘。变动重盘模式的旧账面基准须重新取数后才能保存新计数。仍有待取数的行时禁止提交初盘。异人复盘校验本轮所有初盘记录中的经办人，包含已被更正的位置记录。
- 停产盘点使用 `stocktake:shutdown` 控制开始、复工与结案。同一事务、同一时点建立三个台账的冻结全盘单，沿用当时的复盘规则。现场清点期拦截普通库存写入及装配登记，同批单据可确认自己的库存调整。复工与结案分别留痕，转换时独占全部台账保护行。复工时未完成的盘点单转为按原账面库存截止时间对账，保留行基准、计数、复盘规则和模板行版本，按核实后的差额调整当前结存。三个台账全部完成或取消方可结案。未结案批次只允许一个，结案前可建日常草稿。结构使用 `migration-stocktake-shutdown.sql` 和 `migration-stocktake-resume.sql`，历史已解冻批次同步视为已结案。
- 成品出入库列表及表单以当前停产批次的现场清点状态提示操作人。停产期间允许按原权限创建、编辑和作废草稿。确认、红字冲销及直接生效的期初入库仍在库存写入事务内检查冻结。操作人凭出入库权限即可读取冻结标志。复工即可确认单据，日常盘点仍按原盘中收发规则处理库存变动。
- 盘点净调整只进库存口径。产品期间进销存、呆滞品月报与独立重算同步校验。数据库增量使用 `migration-stocktake.sql`。

### 5.7 业务字段全局开关（2026-08-10）

- 「客户信息」左侧「客户名称」为默认，右侧「客户代码」为开启状态，记录在 `t_system_config.customer_name_hidden`。仅内置 `admin` 与持有内置 `SYS_OPR` 的管理员可用 `config:update` 修改，切换即单独保存。在线后台通过现有 SSE 连接刷新全局开关，断线时由聚焦和轮询补齐。单客户栏使用 `customerDisplayOf`。客户代码优先按关联 ID 解析，未关联订单先按历史原值精确查代码，其次按唯一名称查档案。找不到档案且原值无汉字的历史订单，仅在单客户栏显示原值。同名多码的名称无法判定唯一归属时显示「未关联客户编码」。双列各显示原字段，后台、大屏、打印、PDF、导出共用口径。呆滞品客户关联可空，下拉保留名称和代码双列；无码时单栏展示原名称。开单信息和生产 BOM 的编码版 Excel 可按「客户代码」回导，占位符不作为业务值保存。

厂里用不到的字段可由管理员在「系统配置 → **业务字段**」停用，停用后该字段在**录入框 / 表格列 / Excel 导出列**一并消失。开关列都落在 `t_system_config`（单行表），各开关**互不影响**（下表两个颜色开关也是各管各的，**禁止相与**）：

| 开关列 | 字段 | 影响面（改相关 UI 时对照检查） |
|---|---|---|
| `color_field_enabled` | **颜色**（与「表面处理」配套的业务字段，**非主题色**） | 订单表单、外发件回厂记录（登记页/编辑弹窗/列表）、成品库存列表、台账展开行的「表面处理/颜色」、**台账导出部件组明细与总计划导出**的「颜色」列。呆滞品管理走下面的独立开关 |
| `dull_stock_color_enabled` | **呆滞品颜色**（2026-08-11 加，**独立开关**） | 只管呆滞品管理页的颜色列与建档弹窗 |
| `customer_drawing_no_enabled` | **客户图号**（客户来图图号，**不是**部件组的生产图号 `drawing_no`） | 订单表单、订单列表展开行、**台账导出部件组明细与总计划导出**的「客户图号」列、**生产任务单**（打印页与 PDF）的「客户图号」列 |
| `product_requirement_enabled` | **产品要求描述**（2026-08-13 加；订单产品级 `t_order_product.product_requirement`，客户对该产品的特殊要求文本） | 订单表单（「轨道节数」与「规格」之间）、订单列表展开行、**总计划导出**的「产品要求描述」列 |
| `default_date_filter_enabled` | **默认日期范围**（2026-11-02 加，默认关闭） | 「系统配置 → 查询设置」维护；关闭时相关列表与选择器首次进入 / 重置均全量，启用时交易日期取近六个月、交期取前后半年。经 feature store + `useDefaultDateRange()` 下发；期间进销存不受影响 |

**单位换算（2026-08-14 加，本节唯一的两项非布尔配置）**，同表同接口，但语义不是「启停」：

| 配置列 | 含义 | 影响面 |
|---|---|---|
| `inch_to_mm` | **英寸换算系数**（1 英寸 = N mm），缺省 25（我司口径，非国标 25.4），抽自共享包写死的 `INCH_TO_MM` | 订单表单英寸录入折算、开单信息「10寸」文本归一（前端失焦 + 服务端保存/导入各一次）、全系统「寸」视图显示 |
| `dimension_view_unit` | **规格默认查看单位**（mm / inch） | 首页、订单跟踪台账、订单管理、盘点明细等页面的 mm/寸 切换初值，以及总计划导出的规格列。台账导出的部件组明细使用页面当前单位，直接调用接口未传单位时使用此配置 |
| `order_editor_user_id` | **指定的订单维护账号 ID**，NULL 表示未指定 | 超级管理员在「系统配置 → 数据权限」单独保存。订单列表返回 `canModify` / `canDelete`，详情返回 `editGuard`，见 §2.2 |
| `outsource_edit_roles` / `assembly_edit_roles` / `finished_edit_roles` | **三个模块的修改主管角色**（角色编码逗号分隔，缺省见 §2.2 表） | 「系统配置 → 数据权限」页签多选维护；记录只许创建人与这些角色修改（管理员与超级管理员均不例外，主管受数据范围约束）。前端使用服务端算好的 `canModify`，见 §2.2 |
| `screen_key_hash` | **数据大屏免登录访问码摘要**（2026-10-05 加，SHA-256，NULL=关闭） | 「系统配置 → 数据大屏」页签生成 / 重置 / 关闭（`/system/config/screen-key`），**不进 `PUT /system/config`、不经 features 下发**；实体 `select: false`。见 §5.6 数据大屏块 |
| `delivery_template_default` | **送货单默认模板**（2026-08-14 加） | ⚠️ **编辑入口不在系统配置页**，在「系统管理 → 打印模板」（那里能同时看到每套模板的实际效果）；系统配置页只是把它读进 form 原样回传，别再往「业务字段」Tab 里加回编辑框。只在**客户资料未单独绑定模板**时兜底，取模板顺序：客户资料 `t_customer.delivery_template` → 本配置 → 通用模板。见 §5.6 送货单块 |
| `home_owed_scroll_speed` / `home_outsource_scroll_speed` / `screen_overdue_scroll_speed` / `screen_outsource_scroll_speed` / `changelog_scroll_speed` | **自动滚动速度**（2026-10-17 加，px/秒，5～60，默认均为 22） | 「系统配置 → 滚动速度」逐列表维护首页两张表、大屏两张表与系统更新日志弹窗；首页与日志经 feature store 响应式生效，大屏两项速度随登录/免登录大屏数据返回 |

- ⚠️ **改系数不重算已落库的 `dimension_mm`**（核心不变式，E2E 有断言）：存储值永远是权威，只影响「之后的录入折算」与「所有寸视图的显示」。配置页提示里必须写明这句，否则管理员会以为历史数据跟着变。
- 共享包三个换算函数（`toMm` / `formatDimensionView` / `normalizeDimensionText`）都接**可选** `factor`，不传即用 `INCH_TO_MM`；调用方一律从配置传值，**不要再直接引常量**。系数为 0/负数/NaN 时 `safeFactor` 回落缺省值（除零会让整页规格变 Infinity）。
- 列表的 mm/寸 切换统一走 [useDimensionView.ts](apps/web/src/composables/useDimensionView.ts)：初值取配置、异步到达要 watch；**用户本次会话手动切过后 `touched` 置位，配置的后续变化不再顶掉他的选择**。首页和盘点明细的规格表头共用 `AppDimensionToggle`。
- ⚠️ [stores/feature.ts](apps/web/src/stores/feature.ts) 的缓存与拉取校验**必须按 `DEFAULTS` 同键的类型判断**（`typeof cached[k] === typeof DEFAULTS[k]`），不能写死 `'boolean'`——否则新增的数字/字符串配置会被静默丢弃、永远停在默认值。

- **语义是「录入与展示」开关，不是数据清理开关**（本节最重要的一条）：停用**不删除**库中既有值，重新开启原样恢复。
  - 服务端**刻意不在写入侧剥离字段值**——订单更新是整体重建，停用期间编辑一张老订单会把历史值永久洗掉；
  - 前端只隐藏输入框，`p.color` / `p.customerDrawingNo` / `editForm.color` 仍随表单原样回传。改这两处任一都会破坏该不变式。
  - 订单列表的**关键字搜索仍匹配** `customer_drawing_no`（`order.service.ts`）：搜索是"能不能搜到"，与"展不展示"是两回事，不随开关变。
- **服务端只在导出侧读开关**（`SystemConfigService.getFeatureFlags()`，**唯一读取入口**）：导出文件由服务端生成，前端的显隐管不到。导出列用条件展开 `...(flag ? [col] : [])` 增减。
  - 为此把两个导出的**汇总行改成按表头名定位**（`columns.findIndex(c => c.header === …)`），不再数手写空串——列数会随开关变化，位置写死必错位。**再加可选列时沿用这个写法**。
  - 原生 `<table>` 里加可选列时（订单列表展开行），`<th>` 与 `<td>` 必须挂**同一个条件**，否则 rowspan 结构会整体错位。
- 前端读取链路：`GET /system/config/features`（仅需登录，§2.1）→ `stores/feature.ts`（**localStorage 缓存**，首屏先用上次的值渲染避免列闪现；接口失败保留缓存值；缺省一律启用）→ `composables/useFeatureFlags.ts`。**布局层统一拉一次**（`layout/index.vue` 的 `onMounted`），页面禁止自己请求；管理员保存配置后页面再拉一次，本人即时生效、他人刷新生效。
  - ⚠️ **唯一例外：不在 Layout 下的顶层路由**（现役只有生产任务单打印页 `/order/print`）必须**自己确保加载**（`featureStore.loaded ? skip : load()`）。新标签页打开、以及服务端 PDF 渲染都是全新页面上下文，没有 Layout 兜底、localStorage 里也没缓存，不自己拉就会退回默认值「启用」——管理员停用了字段，导出的单据上却照印。
- **新增字段开关照此模式**（改动点固定 6 处）：迁移 `migration-field-switches.sql` 追加一列 + `01-schema.sql` + entity 列 + DTO `@IsIn([0,1])` + `getFeatureFlags()` 加一个布尔 + `FeatureFlags` 接口/`stores/feature.ts` 的 `DEFAULTS`/`useFeatureFlags()` 各加一项 + 配置页「业务字段」Tab 加一行。store 与 composable 已按键名遍历，加项不用改逻辑（非布尔配置同此模式，只是 DTO 校验与 `DEFAULTS` 的类型换成对应类型）。
- **不要**改成 key-value 配置表——单行表加列在这个体量下更直白，且能给每列写 COMMENT。

---

## 六、里程碑进度

| 里程碑 | 内容 | 状态 |
|---|---|---|
| M1 骨架 | monorepo、登录/权限/菜单、基础数据（客户资料含批量导入、开单信息、部件信息、字典）、共享包 | ✅ 已完成 |
| M2 订单 | 订单四级 CRUD、附件、组按类型自动展开部件、图号带入工艺、状态机 | ✅ 已完成 |
| M3 外发 | ~~发坯单~~ → **外发件回厂记录**（2026-08-10 两轮简化定型：一行=一次回厂，无单据无状态） | ✅ 已完成 |
| M3.5 装配 | 装配批次 CRUD（一个产品多批 + 卡口分边、计划/实际完成时间+数量）、装配管理页、可入库量接口与闸门守卫 | ✅ 已完成 |
| M4 出入库+台账 | 出入库单、确认/红字冲销（支持部分冲销）、**装配入库闸门**（复用 `assembly-quota.util.ts`）、balance、成品库存、**订单跟踪台账** + 口径核算脚本 | ✅ 已完成 |
| M5 期初+看板 | 补录订单、成品/部件期初、部件台账、首页看板、台账展开与合并、台账 Excel 导出、新手引导、操作手册**全部完成** | ✅ 已完成 |
| M6 锚点分层 | 装配/成品/台账由部件组升到**订单产品行**，外发保持部件组；台账改「产品级主行 + 部件组展开」，两个导出改产品级；新增 `ProductSnapshotService` | ✅ 已完成（2026-08-10） |
| M7 呆滞品 | 「成品期初（不挂订单）」拆分为独立的**呆滞品管理**模块（档案 + 库存变动流水两表、四个数、单位套/支、流水可删）；档案带建档日期与料厚，流水细分客退/领料/生产入库/出货，可按月份汇总导出并由出货流水打印送货单；成品期初收敛为只能挂订单 | ✅ 已完成（2026-08-11；2026-11-02 月度台账与送货单） |
| M8 分体出货 | 产品行 `is_split` 开关承载「一支滑轨拆多行下单」（外中轨/内轨分开出货不组装）：形态由组构成推导、产品级型号统一走 `productLevelModel`（口径见 §5.2/§5.6；原「单部件分体行免装配」已于 2026-08-13 取消） | ✅ 已完成（2026-08-12） |
| M9 产品汇总 | 财务需求：新一级菜单「统计分析」下的**产品汇总**双页签（Tab1 跨订单相同产品累计汇总，复用 findLedger 二次聚合；Tab2 按单据日期的期间进销存，期末=期初+入−出）；六要素聚合键、两个单表对账导出（口径见 §5.6 产品汇总块） | ✅ 已完成（2026-08-14） |
| 库存盘点 | 日常全盘 / 抽盘，跨台账停产全盘、现场复工、补录复盘及独立结案，见设计文档 §4.12 | ✅ 已完成（2026-12-06） |

期间另行完成（非里程碑）：菜单四个一级重构、设备信息模块、部门信息模块、更新日志与系统配置移植（**审批管理永不移植**——OMS 无审核流）、部件信息/开单信息两次改名改版、深色侧栏主题、订单表单国旗国家下拉、**送货单打印**（多客户模板）、**入库单打印**、**出入库单针式纸型与套打配置**、**生产BOM**（工艺管理下的成套物料清单主数据）、**数据可视化大屏**（只读，车间电视免登录访问码）——口径均见 §5.6 与设计文档 §4.10。

---

## 七、跨会话开发协作约定（多 AI 模型协作）

1. **本文件是唯一权威工程规范，设计文档是唯一权威业务口径**。每次会话开始处理代码任务前先读这两份；与之冲突的旧代码写法不作为效仿依据。
2. **同步更新义务**：新增功能、调整架构、新增单号前缀/权限点/状态枚举/迁移脚本后，必须在同一次会话内更新本文件对应章节（尤其 §5.4 单号表、§5.6 不变式、§六 里程碑进度）。
3. **多方案冲突处理**：同类功能存在多种实现时，以本文件规定为准写新代码；旧代码是否重构按「工作量 × 复杂度 × 重要性」评估后列入 §九 风险清单逐步处理，**禁止顺手大范围重构**。
4. **提交与部署节奏**：用户明确说"提交部署/推送部署"才推送并上线；说"先提交本地/暂不推送"则只本地提交。改动多主题时**拆分提交**，不要把无关改动混进一个 commit。
5. **会话结束快照**：每次会话结束前输出简短【变更快照】：改动文件清单、新增迁移/权限点、口径变化、遗留待办。

---

## 八、部署与运维

生产环境为阿里云 ECS `120.79.138.198`（Ubuntu + PM2 + Nginx + MySQL），与 hb-mes、QMS **同机共存**，hb-oms 全部挂 `/oms/` 路径前缀。完整运维手册见 [README.md](./README.md)。关键事实：

| 项 | 路径/配置 |
|---|---|
| 代码目录 | `/var/www/hb-oms/app`（`git archive main \| ssh ... tar -x -C` 同步） |
| **后台前端产物** | **`/var/www/hb-oms/web-dist`** → `location /oms/admin/` |
| 前台静态站 | `/var/www/hb-oms/site` → `location /oms/` |
| 后端进程 | PM2 `hb-oms-server`，`127.0.0.1:8100` → `location /oms/api/` |
| 通告 SSE | 精确路径 `location = /oms/api/announcement/stream`：关闭 `proxy_buffering`，读写超时 360 秒 |
| 上传文件 | `/var/www/hb-oms/app/apps/server/uploads` → `location /oms/uploads/` |
| Nginx 配置 | `/etc/nginx/conf.d/hb-mes.conf`（与 hb-mes/QMS 共用 server 块） |
| 部署脚本 | `deploy/deploy-oms-app.sh`（幂等：生成 .env → install+build → db:init/db:migrate → PM2 → Nginx location 只增不改） |

**部署三条铁律**：

1. **前端 dist 必须上传到 `/var/www/hb-oms/web-dist/`**，不是代码目录下的 `app/apps/web/dist/`——传错位置会出现"部署脚本成功但线上不生效"的假象（已踩过）。部署后必须 `curl` 线上 `index.html` 比对入口 JS 哈希确认生效。
2. **前端只在本地构建**：服务器同时跑 MySQL / hb-mes / QMS / OnlyOffice，内存紧张，`vite build` 压缩阶段易 OOM 卡死。禁止在服务器上跑 web 构建。
3. **修改 Nginx 严禁影响 hb-mes 与 QMS 的既有 location**；只增不改，改前备份 + `nginx -t`。

标准部署链：

```bash
pnpm --filter @hb-oms/web build
git push origin main
git archive main | ssh root@120.79.138.198 "tar -x -C /var/www/hb-oms/app"
tar -C apps/web/dist -czf - . | ssh root@120.79.138.198 "rm -rf /var/www/hb-oms/web-dist/assets && tar -xzf - -C /var/www/hb-oms/web-dist"
ssh root@120.79.138.198 "bash /var/www/hb-oms/app/deploy/deploy-oms-app.sh"
```

代码仓库：https://gitee.com/lbk168/hb-oms.git（推送依赖本机凭据管理器，**任何情况下都不要在命令或文件中拼接明文密码**）。

---

## 九、待办与风险清单

| # | 事项 | 说明 | 状态 |
|---|---|---|---|
| 1 | M3.5 装配模块 | 闸门口径已做成唯一实现 [assembly-quota.util.ts](apps/server/src/modules/assembly/assembly-quota.util.ts)；**M4 入库确认必须 import 复用，禁止另写 SQL**。已用临时建表的方式提前验证过闸门口径（含期初/出库不参与、红字回补、左右隔离、三条守卫回滚），M4 建表后自动生效 | ✅ 已完成 |
| 2 | 订单跟踪台账 | 已上线，四数口径由 `verify:ledger` 独立重算核对 | ✅ 已完成 |
| 2a | 订单自动完结/重开 | §3.1 状态机的自动边，出入库确认/冲销后同事务同步；口径与台账共用 order-owed.util | ✅ 已完成（2026-08-07） |
| 2b | 部件台账 part-stock | 两表 + 模块 + 页面已落地；余量唯一写入口是 `POST /part-stock/adjust`（带 delta + 原因走流水），期初与手工调整共用并靠 `source` 区分。**M5 期初模块请复用该通道，勿另写余量写入**。调整原因前端收敛为下拉（期初补录/盘盈盘亏/录错纠正/其他，选其他补填具体原因、落库为「其他：xxx」）；**后端仍不做枚举校验**——「其他」本就是自由文本、期初模块也传自己的文案，校验只能退化成「非空」，加了无意义。选项在 `web/constants/dict.ts`（仅前端用，不进共享包） | ✅ 已完成（2026-08-08） |
| 2c | 期初录入 opening | 成品期初（挂订单）+ 部件期初 + 订单「期初补录」开关全部落地，部件期初整批全有全无。**「成品期初（纯属性 / 不挂订单）」已于 2026-08-11 下线**，改由呆滞品管理承载（见 2o） | ✅ 已完成（2026-08-07） |
| 2d | 首页看板 dashboard | `GET /dashboard/summary` + 首页四卡三列表已落地（§5.2；全屏大屏另见 2ab）。**欠数口径复用 order-owed.util 的单据族 SQL**，与台账、订单自动完结同一事实源；两处刻意的差异见 dashboard.service 头注释（看板只看进行中 + 欠数逐组取正） | ✅ 已完成（2026-08-07） |
| 2e | 台账 Excel 导出 | `GET /order/ledger/export`（权限 `ledger:export`，`@SkipTransform` 返回文件流）复用 `findLedger`。主表跟随页面列序和分组表头，末尾带合计；部件组明细通过「主表序号」回查，字典值转中文。超过 5000 个订单产品行时拒绝导出 | ✅ 已完成（2026-08-08） |
| 2f | 台账行内展开 | 已落地。主列表按订单产品一行，展开走独立接口 `GET /order/ledger/detail?orderProductId=`（**按需加载**，不随列表返回——一页几十行全查三张流水太重），口径与台账主表一致（成品只取已确认单据、装配按 actual_date 派生完成态）；部件组属性和逐部件外发进度随主行返回并在展开区展示 | ✅ 已完成（2026-08-08；产品级改造 2026-08-10） |
| 2g | 新手引导 | 已补成完整业务主线十步（首页看板→订单→外发→装配→出入库→台账→物料→基础数据→系统管理），章节顺序与操作手册一一对应；过时文案（工艺信息/物料档案/「首页后续将展示」）一并订正；版本号递增到 `hb_mes_tour_done_v2` 让老用户重看。**踩坑**：引导目标多为二级菜单，父级 sub-menu 折叠时节点在 DOM 里但尺寸 0×0，el-tour 会把气泡定位到左上角空白；又因 el-menu 开了 `unique-opened`（手风琴）逐个 open 会互相顶掉。解法是引导期间把 `unique-opened` 置 false 并一次性展开全部相关父级、等 360ms 过渡结束再 startTour，结束时恢复手风琴并只留当前路由的父级 | ✅ 已完成（2026-08-08） |
| 2h | 操作手册 | `apps/web/public/manual.html` 已落地：11 章按业务时间线组织（快速上手→录订单→外发→装配→出入库→台账→看板→期初→基础数据→管理员→FAQ），顶栏搜索 + 侧栏目录 + 滚动高亮，纯静态零依赖。用户面板「操作手册」改指 `${import.meta.env.BASE_URL}manual.html`（**不要写死路径**——生产 base 是 `/oms/admin/`、开发是 `/`，写死任一个都会在另一端 404）。**功能改动涉及用户操作时须同步更新手册对应章节** | ✅ 已完成（2026-08-08） |
| 2i | 审计追溯全面补齐 | 六件套补到 t_dict/t_department/t_role/t_permission/t_user/t_changelog/t_order_product/t_order_part_group/t_outsource_item，写入统一走 audit.util；新增全局组件 AuditInfo（列表悬浮图标 + 详情审计条）。豁免表与整体重建型子表口径见 §5.5 | ✅ 已完成（2026-08-08） |
| 2j | 查看权限 / 只读角色 | 各模块 GET 接口挂菜单权限点（此前全裸）、新增 `access_type`、角色树改 check-strictly + 仅授只读、`normalizePermissionIds` 服务端兜底、看板加 `stat:dashboard`。口径见 §2.1 | ✅ 已完成（2026-08-08） |
| 2k | 外发取消发出环节 | 使用部门要求：发货不过磅、不留发出记录，外发单只跟踪计划/实际回货与回货数量。删发外日期两列与发出重量/单重，发出数量改「应回数量」作回齐基准；状态机改 1待回货→3部分回货→4已回齐；`outsource:send` 权限点下线。口径见 §5.6 | ✅ 已完成（2026-08-10） |
| 2l | 外发收敛为回厂流水 | 第二轮简化：连发坯单也取消，三表塌缩为 `t_outsource_part`（一行=一次回厂）。删打印页/单号采番/6 个权限点；首页右卡改「近期外发回厂」。口径见 §5.6 | ✅ 已完成（2026-08-10） |
| 2m | 业务字段全局开关 | 系统配置新增「业务字段」Tab，现有两个开关：**颜色**（与表面处理配套的业务字段）、**客户图号**（非部件组生产图号）。**录入展示开关 ≠ 数据清理**：停用不删既有数据、编辑不洗历史值。前端走 feature store + `useFeatureFlags`，后端只在导出侧读开关并把两个导出的汇总行改为按表头名定位。口径与新增开关的 6 处改动点见 §5.7 | ✅ 已完成（2026-08-10） |
| 2n | 跟踪锚点分层 | 装配 / 成品明细 / 成品余额 / 入库闸门 / 台账主行 由**部件组升到订单产品行**，外发件回厂**保持部件组**；台账改「产品级主行 + 部件组展开」，两个 Excel 导出改产品级（按组铺行会让合计翻倍）；新增 `ProductSnapshotService` 与组级快照分层。迁移 `migration-product-level-tracking.sql` 带「清空只生效一次」守卫（已实测重跑不清数据）。口径见 §5.2 | ✅ 已完成（2026-08-10） |
| 2s | 岗位性质三值 + 职级主数据 + 岗位批量操作 | 岗位性质由布尔 `is_manager` 升级为三值（普通/管理/**技术**岗）；职级由字典升级为独立主数据 `t_job_level`（**按序列分等级**：管理 4 档 / 技术 4 档 / 普通 4 档，质检员分初中高即此意），配「基础数据 → 职级管理」页，岗位的职级须与性质同序列（前端过滤 + 服务端硬校验）；岗位新增批量导入（整批校验 + 覆盖更新开关）/ 导出 / 批量删除（逐条尝试、不整批回滚）。⚠️ 又一次踩到「前序迁移把已删种子种回来」——`migration-job-level.sql` 的种子段已清空 | ✅ 已完成（2026-08-12） |
| 2w | 生产任务单打印页 + 服务端 PDF | 订单列表「导出单据」→ A4 打印页（页头 + 产品行表格 rowspan 合并 + `otherReq` 富文本图文 + 贴底签名栏）；「导出PDF」由服务端 `PdfService` 用无头浏览器渲染同一张打印页直接回传文件（点一下即下载，不弹打印对话框）。新增 `puppeteer-core` 依赖与 `PRINT_BASE_URL` 配置，部署脚本自动装 Chrome。⚠️ 内存纪律与「打印页不挂 Layout」的原因见 §5.6 订单块 | ✅ 已完成（2026-08-13） |
| 2v | 产品要求描述字段 + 客户图号移位 | 订单产品级新增 `product_requirement`（迁移 `migration-product-requirement.sql`），表单位置在「轨道节数」与「规格」之间；配套开关 `product_requirement_enabled` 走 §5.7 六处模式（migration-field-switches.sql 追加），影响面：订单表单 / 订单列表展开行 / 总计划导出。「客户图号」输入框移到「产品名称」与「产品类型」之间（纯布局，字段不动） | ✅ 已完成（2026-08-13） |
| 2u | 免装配下线 + 入库单车间 + 呆滞品交互 | ① **免装配整体下线**（使用部门反馈：内轨也要装配自身小零件）：删共享包 `needsAssemblyGate`、快照 `splitParts` 字段、`assemblyExempt`/`exempt` 全链路，分体行一律建批次受闸门，台账装配两列恒出数字；`verify:ledger`【3】同步去豁免。② 入库单「班组」改「**车间**」下拉（字典 assembly_workshop 补**装九**；列名 `work_team` 不动，历史自由文本原样回显）、「机台号」停用录入（列保留，编辑不覆写历史值）。③ 呆滞品：产品类型多选不折叠、单位改复选框单选默认套、数量框内嵌单位后缀、出入库原因按方向分列并新增「销售出库」。迁移 `migration-assembly-required-workshop9.sql`（注释订正+字典行） | ✅ 已完成（2026-08-13） |
| 2t | 成品库存批量导入 / 导出 | 成品库存页新增两个按钮。**导出**：复用 `findBalance`（不另写聚合 SQL），颜色列随 §5.7 开关增减，末尾汇总行**按表头名定位**，空结果/超限一律拒绝。**导入**：⚠️ 关键设计——**不直写 `t_finished_balance`**，Excel 行汇成一张 FGO 期初单走 `createOpeningBalance`，由单据驱动余额（§5.6 核心不变式），录错可红字冲销；模板**预填**可录期初的产品行（含卡口按左右拆行）只留数量待填，「产品行ID + 订单号」交叉核对防串行，整批全有全无。顺带把台账导出的私有 `loadDictLabels` 抽成公共 [dict-label.util.ts](apps/server/src/common/utils/dict-label.util.ts)（§4.4 第二处相似实现即抽公共）。E2E `e2e-stock-balance.mjs` 70 项全过 | ✅ 已完成（2026-08-13） |
| 2q | 岗位主数据 + 人事表单子页面 | 岗位由字典 `hr_position` 升级为「基础数据 → 岗位管理」独立主数据 `t_position`（岗位编码/所属部门/职级/是否管理岗/编制人数，列表带在岗人数并超编标红）；`t_employee.position` → `position_id`，下拉按部门过滤且含通用岗位、被引用禁删。人事档案录入改为独立子页面 `/hr/employee/form`（四段字段弹窗塞不下）。⚠️ 迁移时踩到：`migration-employee.sql` 原本每次都重种 hr_position 字典，导致本迁移删掉后又复活，已回头摘除（§三「删列迁移必须加固前序迁移」的同类问题） | ✅ 已完成（2026-08-11） |
| 2p | 员工编码自动生成 | 按《海宝五金员工编码管理规则》落地：新增员工自动生成 `2位厂区+2位年份标识+3位部门+3位流水号`，非正式人员带 S/L 前缀。新增 `t_employee.plant_code` 与 `t_department.hr_code`（部门编码放主数据、不写死），共享包 `employee-code.ts` 为双端事实源，流水号复用 `NumberGeneratorService`。编号终身不变（跨厂区调动只改 plant_code），唯一例外是试用转正显式换发。口径见 §5.6 | ✅ 已完成（2026-08-11） |
| 2o | 呆滞品管理 | 「成品期初（不挂订单）」拆成独立模块：`t_dull_stock` + `t_dull_stock_flow` 两表，跟踪 期初/入库/出库/结存 四个数，新增客户与生产单号、单位可选套/支、表面处理联动带出颜色、流水可删并回滚累计数。**独立台账，不与订单台账/成品库存联动**。原纯属性期初形态前后端整体删除（系统未上线，无数据需迁移），成品期初收敛为只能挂订单。口径见 §5.6 | ✅ 已完成（2026-08-11） |
| 2r | 期初可挂正常订单（口径漏洞） | 期初豁免装配闸门，而选择器与服务端都不看 `is_opening`，于是在正常新订单上录期初 = 绕过「Σ已完成装配 − Σ已入库」凭空加库存与完成数。已双层堵死：`group-options` 加 `onlyOpening` 参数（期初页传 true）+ `buildOpeningItems` 逐行硬校验 `orderIsOpening===1`；`ProductSnapshotService` 增补 `orderIsOpening` 快照列。口径见 §5.6 | ✅ 已完成（2026-08-11） |
| 3 | 部件台账 V1 定位 | 仅"期初 + 手工调整留痕"的参考台账，**不与外发/入库单据自动联动**（无报工则无采集点），联动列入 V2 | 📘 已定口径 |
| 4 | 订单变更流程 | 被下游引用的订单可「更正」（原地更新 + 结构守卫 + 回写下游快照 + 操作日志留痕）。创建人可编辑本人订单，指定账号、管理员与内置超级管理员维护全公司订单，口径见 §2.2、§5.6。变更单据化（留变更单、审批）仍列入 V2 | 📘 已定口径 |
| 4a | 出货流程（业务发货通知 → 财务审核 → 仓库出库） | 使用方反馈后已完成**方案评估**，含「销售出库必须挂发货通知单」上线开关，写在设计文档 **§11.1**，**待实施**。实施前须先确认 4 条前置决策——尤其与决策 #2「不做审核流」冲突，需修订为「只在发货处做单级审核」 | ⏳ 待实施 |
| 4b | 业务记录修改与订单可见范围 | 订单、外发回厂记录、装配批次、成品出入库草稿按 §2.2 校验修改权。跟单员的订单可见范围见 §2.3 | ✅ 已完成 |
| 4c | 呆滞品、部件台账、开单信息等其余可编辑数据 | 仍是「有模块按钮权限即可改任何人的记录」（未纳入 §2.2）。需要时照 §2.2 加一个模块键即可 | ⬜ 待定 |
| 5 | 外发回货验收(FQC) | V1 仅用备注承载，不独立建模 | 📘 V1 不做 |
| 6 | 外购零配件台账 | V1 不涉及（不建台账、不做出入库） | 📘 V1 不做 |
| 2x | 产品汇总查询 | 「统计分析 → 产品汇总」双页签落地（M9）：Tab1 复用 findLedger 聚合（onlyOwed 聚合后过滤的坑见 §5.6）、Tab2 期间口径复用 order-owed 单据族；权限 `product-summary(:export)` 不预置角色 | ✅ 已完成（2026-08-14） |
| 2y | 送货单打印 | 成品出库单一键出送货单（打印页 + 服务端 PDF），版式按客户套模板。锚出库单不新建表；**版式全在前端注册表**（加客户模板 = 加一条纯数据配置）；普通产品数量跟随订单单位、混合单位表头退化；含卡口左右分别成行并标注边别，单边按支显示。权限 `finished-stock:print`（迁移按持有 `:create` 的角色补授）。口径见 §5.6 送货单块 | ✅ 已完成（2026-08-14；左右分行 2026-11-02） |
| 2z | 入库单打印 | 生产入库单一键出入库单（打印页 + 服务端 PDF），交仓库收货签字。默认纸型为 A4 打字纸纵向，并保留 21.8×14cm 连续纸（驱动进纸 9.5×5.5 英寸）与 A5 横向可选；锚入库单不新建业务表、单号不派生；仅 `inbound` 可打；卡口产品按左/右分行并用独立「边别」列标识，单边按支显示；与送货单的共用取数件抽到 `print-note.util.ts`。权限复用 `finished-stock:print` | ✅ 已完成（2026-08-14；针式纸型 2026-10-13；A4 默认 2026-10-15；左右分行 2026-11-02） |
| 2aa | 生产BOM | 「工艺管理 → 生产BOM」：按 (生产图号, 版本) 维护成套物料清单，表头 + 明细两表（迁移 `migration-production-bom.sql`）；可从开单信息/部件信息带入、客户与供应商软关联 + 快照；批量导入（表头可留空继承、覆盖更新整份替换）+ 批量/单份正式表导出。纯工艺资料，不参与业务流转。口径见 §5.6 生产BOM块 | ✅ 已完成（2026-08-14） |
| 2ab | 数据可视化大屏 | 蓝色科幻主题只读大屏（screen 模块）：后台按钮 `stat:screen` + 车间电视免登录访问码（只存摘要、hash 传码）；实时/区间两类面板、时间范围筛选（≤366 天）；口径全部复用 DashboardService 与 order-owed.util。口径见 §5.6 数据大屏块 | ✅ 已完成（2026-10-05） |
| 7 | 事务写法约定 | 默认 `dataSource.transaction(mgr => ...)`；仅需悲观锁/手动控制提交时用 QueryRunner，并注释说明原因 | 📘 已定约定 |
| 8 | 前端大 chunk 告警 | vite build 提示主包 > 500KB，暂未做代码分割；影响首屏但不影响功能，需要时再治理 | ⬜ 低优先级 |
