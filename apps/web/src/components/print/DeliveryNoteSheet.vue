<template>
  <article
    class="print-sheet"
    data-print-sheet
    :class="[
      `print-sheet--${tpl.code}`,
      { 'print-sheet--compact': isCompactPaper },
    ]"
    :style="sheetStyle"
  >
    <!-- ==================== 抬头 ==================== -->
    <header class="doc-heading">
      <div class="doc-heading__main">
        <h1>{{ COMPANY_FULL_NAME }}</h1>
        <h2>送货单</h2>
      </div>
      <!-- 耐斯克版在标题右上角另印一次单号，精工版没有这一栏（版式差异见模板注册表） -->
      <div v-if="tpl.showDocNoInTitle" class="doc-heading__no">送货单编号：{{ note.deliveryNo }}</div>
      <p class="doc-contact">{{ tpl.contactLine }}</p>
    </header>

    <!-- ==================== 客户信息（两种版式，见模板注册表 metaStyle） ==================== -->
    <div v-if="tpl.metaStyle === 'consignee'" class="doc-meta doc-meta--consignee">
      <!-- 通用版（2026-09-26 起两行）：收货单位 + 送货单号NO / 收货地址 + 日期。
           原第二行「送货单位（我方公司名）」改印客户收货地址，原第三行我方电话传真取消（抬头联系行已有） -->
      <div class="doc-meta__row">
        <div class="doc-meta__item doc-meta__item--grow">
          <span class="doc-meta__label">收货单位：</span>
          <span class="doc-meta__value">{{ customerLabel }}</span>
        </div>
        <div class="doc-meta__item">
          <span class="doc-meta__label">送货单号：</span>
          <span class="doc-meta__value doc-meta__value--sm">{{ note.deliveryNo }}</span>
        </div>
      </div>
      <div class="doc-meta__row">
        <div class="doc-meta__item doc-meta__item--grow">
          <!-- 取数口径：订单交货地址优先，订单没填回落客户资料送货地址（服务端 customerAddress） -->
          <span class="doc-meta__label">收货地址：</span>
          <span class="doc-meta__value">{{ note.customerAddress }}</span>
        </div>
        <div class="doc-meta__item">
          <span class="doc-meta__label">日期：</span>
          <span class="doc-meta__value doc-meta__value--sm">{{ dateText }}</span>
        </div>
      </div>
    </div>
    <div v-else class="doc-meta doc-meta--classic">
      <!-- 客户专用版（耐斯克 / 精工）：客户 + 电话 / 地址 + 日期 + NO -->
      <div class="doc-meta__row">
        <div class="doc-meta__item doc-meta__item--grow">
          <span class="doc-meta__label">客户</span>
          <span class="doc-meta__value">{{ customerLabel }}</span>
        </div>
        <div class="doc-meta__item doc-meta__item--wide">
          <span class="doc-meta__label">电话：</span>
          <span class="doc-meta__value doc-meta__value--sm">{{ note.customerPhone }}</span>
        </div>
      </div>
      <div class="doc-meta__row">
        <div class="doc-meta__item doc-meta__item--grow">
          <span class="doc-meta__label">地址</span>
          <span class="doc-meta__value">{{ note.customerAddress }}</span>
        </div>
        <div class="doc-meta__item">
          <span class="doc-meta__label">日期：</span>
          <span class="doc-meta__value doc-meta__value--sm">{{ dateText }}</span>
        </div>
        <div class="doc-meta__item">
          <span class="doc-meta__label">NO:</span>
          <span class="doc-meta__value doc-meta__value--sm">{{ note.deliveryNo }}</span>
        </div>
      </div>
    </div>

    <!-- ==================== 明细表（列集合由模板决定） ==================== -->
    <table class="note-table" data-print-detail-table>
      <colgroup>
        <col v-for="(c, i) in cols" :key="`col${i}`" :style="{ width: c.width }" />
      </colgroup>
      <thead data-print-table-head>
        <tr>
          <th v-for="(c, i) in cols" :key="`th${i}`">{{ headerOf(c) }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in note.rows" :key="r.seq" data-print-detail-row>
          <td v-for="(c, i) in cols" :key="`td${i}`" :class="cellClass(c)">{{ cellOf(r, c) }}</td>
        </tr>
        <!-- 补空行到模板要求的最少行数：纸质单版式固定，货少时也不该缩成半张表 -->
        <tr v-if="measurement" data-print-row-probe aria-hidden="true">
          <td v-for="(c, i) in cols" :key="`probe${i}`">{{ c.key === 'seq' ? '1' : '' }}</td>
        </tr>
        <tr v-for="n in blankRowCount" :key="`blank${n}`">
          <td v-for="(c, i) in cols" :key="`bt${i}`" :class="cellClass(c)">
            {{ c.key === 'seq' ? note.rows.length + n : '' }}
          </td>
        </tr>
        <tr v-if="showTotal" class="total-row" data-print-table-foot>
          <td :colspan="totalLabelSpan" class="c"><b>合计</b></td>
          <td class="c"><b>{{ totalText }}</b></td>
          <!-- 合计行右侧：单头备注（车间在这里写「共19托」这类装箱信息） -->
          <td v-if="totalRestSpan > 0" :colspan="totalRestSpan" class="pre">{{ note.remark }}</td>
        </tr>
      </tbody>
    </table>

    <!-- ==================== 签名栏 ==================== -->
    <footer class="doc-signatures" data-print-signatures>
      <div v-for="(s, i) in tpl.signatures" :key="`sign${i}`">
        {{ s }}：<span class="sign-value">{{ signValue(s) }}</span>
      </div>
    </footer>
    <div v-if="footerNoteParts.length" class="doc-side-note" aria-hidden="true">
      <span v-for="(part, i) in footerNoteParts" :key="`copy${i}`" class="doc-side-note__part">{{ part }}</span>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { DeliveryNote, DeliveryNoteRow } from '@/api/finished-stock';
import { COMPANY_FULL_NAME } from '@/constants/company';
import {
  deliveryPoText,
  deliveryTemplateOf,
  footerNotePartsOf,
  type DeliveryColumn,
} from '@/constants/delivery-note';
import { useFeatureFlags } from '@/composables/useFeatureFlags';
import { customerDisplayOf } from '@hb-oms/shared';
import type { PrintProfileConfig } from '@/api/print-config';
import { printPaperBodyOf } from '@/utils/print-paper';

/**
 * 《送货单》动态纸面（AGENTS.md §5.6「送货单打印」）。无纸型参数时保留 A4 作为模板缩略预览兜底。
 *
 * **打印页与「系统管理 → 打印模板」预览页共用这一个组件**——两处各写一份渲染，
 * 迟早出现「预览好好的、打出来不是那样」。组件只管把 `note` 按 `templateCode`
 * 指定的版式画出来，不取数、不管工具栏、不管打印动作。
 *
 * 三条尺寸纪律与《生产任务单》一致，**改一处要同步另一处**：
 *   1. 字体栈必须带 Linux 中文回落——服务端 PDF 由无头 Chrome 渲染，
 *      那台机器没有 SimSun，缺回落项整张单据的中文会变成豆腐块（线上实测踩过）；
 *   2. 屏幕纸面与打印纸面等高（297mm − 上下 7mm = 283mm），否则预览是骗人的；
 *   3. 类名 `.print-sheet` 是服务端 PdfService 判断「渲染完成」的选择器，不能改名。
 */
const props = withDefaults(defineProps<{
  note: DeliveryNote;
  /** 模板编码；取不到时 deliveryTemplateOf 回落通用模板 */
  templateCode: string;
  profileConfig?: PrintProfileConfig;
  measurement?: boolean;
  /** 多页单据只在末页显示合计；模板预览和测量纸面默认仍显示。 */
  showTotal?: boolean;
}>(), {
  showTotal: true,
});

const paperBody = computed(() => props.profileConfig
  ? printPaperBodyOf(props.profileConfig.paper)
  : null);
const isCompactPaper = computed(() => {
  const body = paperBody.value;
  return Boolean(body && body.widthMm <= 230 && body.heightMm <= 160);
});
const sheetStyle = computed(() => {
  const c = props.profileConfig;
  if (!c) return {};
  const body = paperBody.value!;
  return {
    '--paper-width': `${body.widthMm}mm`, '--paper-height': `${body.heightMm}mm`,
    '--page-offset-x': `${body.offsetXmm}mm`, '--page-offset-y': `${body.offsetYmm}mm`,
    '--margin-top': `${c.margins.top}mm`, '--margin-right': `${c.margins.right}mm`,
    '--margin-bottom': `${c.margins.bottom}mm`, '--margin-left': `${c.margins.left}mm`,
    '--offset-x': `${c.offset.x}mm`, '--offset-y': `${c.offset.y}mm`,
    '--font-scale': String(c.style.fontScale / 100), '--border-width': `${c.style.borderWidthPt}pt`,
  };
});

const tpl = computed(() => deliveryTemplateOf(props.templateCode));
const footerNoteParts = computed(() => footerNotePartsOf(tpl.value.footerNote));

/**
 * 实际要印的列：剔除被业务字段开关停用的（§5.7——停用的字段在录入框/表格列/导出列
 * 一并消失，打印列同理）。
 * ⚠️ 打印页是顶层路由、没有 Layout 兜底，开关由它自己 `featureStore.load()`；
 * 服务端渲染 PDF 时走的也是那条路径，所以这里读到的值与页面一致。
 */
const { colorEnabled, customerNameHidden } = useFeatureFlags();
const customerLabel = computed(() => {
  const note = props.note;
  if (customerNameHidden.value && note.customerCodeLabels?.length) return note.customerCodeLabels.join('、');
  return customerDisplayOf(note, customerNameHidden.value, note.bizType === 'dull_stock_shipment');
});
const cols = computed(() =>
  tpl.value.columns.filter((c) => !c.flag || (c.flag === 'colorEnabled' && colorEnabled.value)),
);

/**
 * 模板是否有独立的「单位」列（通用版有）。有的话数量列只写数字、表头也只写「数量」，
 * 不再往单元格里塞单位后缀——那是**没有**单位列时才需要的补偿。
 */
const hasUnitCol = computed(() => cols.value.some((c) => c.key === 'unitLabel'));

/** 日期：纸质单写成 2026/8/13（不补前导零） */
const dateText = computed(() => {
  const [y, m, d] = String(props.note.docDate ?? '').slice(0, 10).split('-');
  return y && m && d ? `${y}/${Number(m)}/${Number(d)}` : '';
});

/**
 * 数量列表头：全单单位一致时印「数量（套）」，混着套与支时退化成「数量」
 * ——单元格那时会各自带上单位后缀（见 cellOf），表头再写死一种单位就是错的。
 */
function headerOf(col: DeliveryColumn): string {
  if (col.key !== 'qty') return col.label;
  const unit = props.note.unitLabel;
  return unit ? col.label.replace('{unit}', unit) : '数量';
}

function cellClass(col: DeliveryColumn) {
  return { c: col.align === 'center', pre: !!col.pre };
}

function cellOf(row: DeliveryNoteRow, col: DeliveryColumn): string {
  if (col.key === 'seq') return String(row.seq);
  // 单价等系统内无对应字段的列：留白供手填
  if (col.key === 'blank') return '';
  if (col.key === 'qty') {
    // 有独立单位列时只写数字；没有才在混合单位的情况下补单位后缀
    if (hasUnitCol.value) return String(row.qty);
    return props.note.unitConsistent ? String(row.qty) : `${row.qty}${row.unitLabel}`;
  }
  const pick = (k: keyof DeliveryNoteRow) => String(row[k] ?? '').trim();
  let v = pick(col.key as keyof DeliveryNoteRow);
  // 品名列的回落链：主字段没录不留空格，依次退到备选字段（见模板注册表）
  if (!v && col.fallbackKeys) {
    for (const k of col.fallbackKeys) {
      v = pick(k);
      if (v) break;
    }
  }
  if (col.key === 'poNo') return deliveryPoText(v);
  return v;
}

const blankRowCount = computed(() => props.profileConfig?.pagination.strategy === 'auto'
  ? 0
  : Math.max(0, (props.profileConfig?.pagination.rowsPerPage ?? tpl.value.minRows) - props.note.rows.length));

/** 数量列位置：合计行按它拆成「合计 | 合计数 | 备注」三格（按过滤后的列算，否则会错位） */
const qtyIndex = computed(() => {
  const i = cols.value.findIndex((c) => c.key === 'qty');
  // 模板没定义数量列时退到最后一列，至少不会让 colspan 算成负数
  return i >= 0 ? i : cols.value.length - 1;
});
const totalLabelSpan = computed(() => Math.max(1, qtyIndex.value));
const totalRestSpan = computed(() => cols.value.length - qtyIndex.value - 1);

/**
 * 合计文本：全单单位一致时只有一个数；混着套与支时**分别合计并列**
 * （如 `100套 / 50支`）——把两种单位加成一个数是错的。
 */
const totalText = computed(() => {
  const totals = props.note.totals ?? [];
  if (!totals.length) return '';
  if (props.note.unitConsistent) return String(totals[0].qty);
  // 混合单位时仍要标单位——即便有单位列，合计只有一格，不写单位就分不清哪个数是什么
  return totals.map((t) => `${t.qty}${t.unitLabel}`).join(' / ');
});

/**
 * 签名栏取值：系统内已知的人直接印出来，其余现场手签。
 * 「制单」= 开这张出库单的人；「业务」= 订单业务员；
 * 「发货人」「仓库收货人」系统里没有对应字段，留空。
 */
function signValue(label: string): string {
  if (label === '制单') return props.note.creatorName ?? '';
  if (label === '业务') return props.note.salesman ?? '';
  return '';
}
</script>

<style scoped>
/*
 * 纸型尺寸、内边距、偏移与缩放来自已发布配置。flex 列布局 + 签名栏 margin-top:auto：内容不满一页时签名栏被推到页面底部
 * （对照纸质单）；行数多到跨页时签名栏自然跟在正文之后。
 *
 * ⚠️ **屏幕纸面必须与打印纸面等高，否则预览是骗人的**：297mm(A4) − 上下内边距 7mm×2
 * = 内容区 283mm，与下面 @media print 里的 `min-height: 283mm`（padding 归 0、
 * 由 @page margin 接管）完全一致。改任一处都要同步另一处。
 */
.print-sheet {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  position: relative;
  width: var(--paper-width, 210mm);
  height: var(--paper-height, 297mm);
  min-height: var(--paper-height, 297mm);
  margin: 0 auto 12mm;
  padding: var(--margin-top, 7mm) var(--margin-right, 5mm) var(--margin-bottom, 7mm) var(--margin-left, 5mm);
  overflow: hidden;
  background: #fff;
  color: #111;
  /*
   * 字体栈必须**跨平台**：前段是 Windows/macOS 的宋体（用户在浏览器里打印时用），
   * 后段是 Linux 的中文字体——服务端 PDF 由无头 Chrome 渲染，那台机器上没有 SimSun，
   * 缺了 Linux 回落项会让**整张单据的中文全变成豆腐块**（生产任务单已实测踩过）。
   */
  font-family: SimSun, 'Songti SC', 'Noto Serif CJK SC', 'Noto Sans CJK SC',
    'WenQuanYi Zen Hei', 'Microsoft YaHei', serif;
  font-size: calc(12px * var(--font-scale, 1));
  line-height: 1.5;
}

/* 9.5×5.5 连续纸与 A5 都属于短纸面：压缩纵向留白，但字号对齐 A4，针式实打才看得清。
 * 行数变多由自动分页按实测行高拆页，不要再靠把字收到 9px 来塞进一张。 */
.print-sheet--compact {
  font-size: calc(12px * var(--font-scale, 1));
  line-height: 1.35;
}

.print-sheet--compact .doc-heading__main h1 {
  font-size: calc(20px * var(--font-scale, 1));
  letter-spacing: 1px;
}

.print-sheet--compact .doc-heading__main h2 {
  margin-top: 0.8mm;
  font-size: calc(17px * var(--font-scale, 1));
  letter-spacing: 4px;
}

.print-sheet--compact .doc-heading__no {
  font-size: calc(12px * var(--font-scale, 1));
}

.print-sheet--compact .doc-contact {
  margin-top: 1.4mm;
  font-size: calc(11px * var(--font-scale, 1));
}

.print-sheet--compact .doc-meta {
  margin-top: 2.2mm;
}

.print-sheet--compact .doc-meta__row {
  column-gap: 3mm;
  margin-bottom: 1mm;
}

.print-sheet--compact .note-table {
  margin-top: 1.8mm;
  /* 联次右移后表可加宽；仍给竖排文字留缝，避免备注格顶上。 */
  width: calc(100% - 6.5mm);
}

.print-sheet--compact .note-table th,
.print-sheet--compact .note-table td {
  height: auto;
  min-height: 8mm;
  padding: 0.7mm 0.8mm;
  line-height: 1.25;
}

.print-sheet--compact .total-row td {
  font-size: calc(12px * var(--font-scale, 1));
}

.print-sheet--compact .doc-signatures {
  gap: 4mm;
  padding-top: 4mm;
  font-size: calc(12px * var(--font-scale, 1));
}

/* 通用版列数最多，单元格略收内边距，字号仍与正文一致。 */
.print-sheet--compact.print-sheet--generic .note-table th,
.print-sheet--compact.print-sheet--generic .note-table td,
.print-sheet--compact.print-sheet--generic5 .note-table th,
.print-sheet--compact.print-sheet--generic5 .note-table td {
  padding: 0.55mm 0.6mm;
}
.print-sheet > :not(.doc-side-note) { position: relative; left: var(--offset-x, 0); top: var(--offset-y, 0); }

/* ===== 抬头 ===== */
.doc-heading { position: relative; text-align: center; }
.doc-heading__main h1 { margin: 0; font-size: calc(20px * var(--font-scale, 1)); font-weight: 700; letter-spacing: 1px; }
.doc-heading__main h2 { margin: 1.5mm 0 0; font-size: calc(17px * var(--font-scale, 1)); font-weight: 700; letter-spacing: 6px; }
/* 标题右上角的单号（仅部分客户版式有） */
.doc-heading__no { position: absolute; top: 0; right: 0; font-size: calc(12px * var(--font-scale, 1)); }
.doc-contact { margin: 2mm 0 0; font-size: calc(11px * var(--font-scale, 1)); }

/* ===== 客户信息 ===== */
.doc-meta { margin-top: 3mm; }
.doc-meta__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 36mm 34mm;
  align-items: end;
  column-gap: 5mm;
  margin-bottom: 1.5mm;
}
/*
 * 客户专用版：左侧客户/地址固定收窄到 100mm，让电话、日期、NO 连同值区整组左移；
 * 最后一列吃掉剩余宽度，给 YYYYMMDD-0001 留足空间。
 */
.doc-meta--classic .doc-meta__row {
  grid-template-columns: 100mm 34mm minmax(44mm, 1fr);
}
/*
 * 通用版只有两栏（左：单位/电话，右：单号/日期），且标签更长（「送货单号：」，2026-09-26 起不再带「NO:」），
 * 故标签列改为 auto 自适应，不能沿用客户专用版那 10mm 的固定标签列。
 */
.doc-meta--consignee .doc-meta__row { grid-template-columns: minmax(0, 1fr) 62mm; }
.doc-meta--consignee .doc-meta__item { grid-template-columns: auto minmax(0, 1fr); }
.doc-meta__item {
  display: grid;
  grid-template-columns: 10mm minmax(0, 1fr);
  align-items: end;
  column-gap: 2mm;
  min-width: 0;
}
.doc-meta__item--grow {
  grid-column: 1;
  grid-template-columns: 8mm minmax(0, 1fr);
}
/* 电话占满右侧两列；下一行再由日期与 NO 各占一列，左侧值区因此上下等宽。 */
.doc-meta__item--wide { grid-column: 2 / -1; }
.doc-meta__label {
  font-weight: 700;
  white-space: nowrap;
  text-align: right;
}
/* 值区带下划线，形态与纸质单的填空格一致 */
/*
 * 抬头信息栏的值区**一律不画下划线**（2026-08-14 使用方要求，三套模板一致）：
 * 客户、地址、单号、日期这些都是系统直接印出来的值，不是留给人手写的填空格，
 * 划一条横线反而像没填完。别再按纸质单的样子把 border-bottom 加回来。
 */
.doc-meta__value {
  display: block;
  min-width: 0;
  padding: 0 1mm 0.5mm;
}
.doc-meta__value--sm { white-space: nowrap; }

/* ===== 明细表 ===== */
.note-table {
  /* 右侧固定留出联次说明区，避免备注栏边框紧贴竖排文字。 */
  width: calc(100% - 2mm);
  margin-top: 2.5mm;
  border-collapse: collapse;
  table-layout: fixed;
}
.note-table th,
.note-table td {
  height: 9mm;
  border: var(--border-width, 1px) solid #333;
  padding: 1.2mm 1.5mm;
  vertical-align: middle;
  /*
   * 所有表头与明细格都必须能自动折行。优先在空格/标点换行；连续的客户编码、
   * 表面处理等字符串实在放不下时才允许在任意位置断开，不能再用 nowrap 把内容裁出格子。
   * 折行后的实际行高会由隐藏纸面测量，并参与应用层自动分页。
   */
  white-space: normal;
  word-break: normal;
  overflow-wrap: anywhere;
}
.note-table th { font-weight: 700; text-align: center; }
.note-table .c { text-align: center; }
/* 品名/备注是多行文本，保留换行 */
.note-table .pre { white-space: pre-wrap; overflow-wrap: anywhere; }
.total-row td { font-size: calc(13px * var(--font-scale, 1)); }

/* ===== 签名栏（margin-top:auto 把它顶到页面底部，见 .print-sheet 的 flex 说明） ===== */
.doc-signatures {
  display: flex;
  justify-content: space-around;
  gap: 10mm;
  margin-top: auto;
  padding-top: 10mm;
  break-inside: avoid;
}
.sign-value {
  display: inline-block;
  min-width: 24mm;
  border-bottom: var(--border-width, 1px) solid #333;
  text-align: center;
}

/*
 * 联次说明：按联拆成多段，沿纸面高度均分竖排。
 * 针式 9.5×5.5 进纸含左右履带孔，成品纸面居中后右缘只剩约 12mm 孔边；
 * 整段文字再贴 right:2.5mm 会打进不可印区，只留下半个字。短纸面把栏位内收到表右、孔左。
 */
.doc-side-note {
  position: absolute;
  top: calc(var(--margin-top, 7mm) + var(--offset-y, 0mm));
  bottom: calc(var(--margin-bottom, 7mm) - var(--offset-y, 0mm));
  right: calc(2.5mm - var(--offset-x, 0mm));
  display: flex;
  flex-direction: column;
  justify-content: space-evenly;
  align-items: center;
  width: 5mm;
  overflow: visible;
  pointer-events: none;
  z-index: 2;
}
.doc-side-note__part {
  writing-mode: vertical-rl;
  text-orientation: upright;
  white-space: nowrap;
  font-size: calc(11px * var(--font-scale, 1));
  line-height: 1;
  letter-spacing: 0.6px;
}

.print-sheet--compact .doc-side-note {
  top: calc(3mm + var(--offset-y, 0mm));
  bottom: calc(3mm - var(--offset-y, 0mm));
  /* 约 4mm：相对 6mm 稍向右，仍躲开履带孔与 LQ 右不可印区（禁止再贴 2.5mm）。 */
  right: calc(4mm - var(--offset-x, 0mm));
  width: 7mm;
}
.print-sheet--compact .doc-side-note__part {
  /* 基线 11px：115% 缩放后约 12.6px，仍落在四联均分槽内。 */
  font-size: calc(11px * var(--font-scale, 1));
  letter-spacing: 0.4px;
}
/* 五联槽位更矮：10px 才能让最长的「第二联收款依据（红）」落在均分高度内。 */
.print-sheet--compact.print-sheet--generic5 .doc-side-note__part {
  font-size: calc(10px * var(--font-scale, 1));
  letter-spacing: 0;
}

/* ===== 打印：纸面自身的打印态（页面容器与 @page 由调用方管） ===== */
@media print {
  .print-sheet {
    width: var(--paper-width, 210mm);
    /*
     * 撑满一页让签名栏贴底：A4 297mm − 上下页边距 7mm×2 = 283mm 可用高度，
     * 与屏幕纸面的内容区严格相等。别往上加——设成正好等于可用高度时，
     * 任何一点渲染舍入都会溢出成第二页空白（生产任务单已实测）。
     */
    height: var(--paper-height, 297mm);
    min-height: var(--paper-height, 297mm);
    /* 水平 auto 居中：纸张与纸型一致时等同左偏移 page-offset-x，换了纸也不会贴左 */
    margin: var(--page-offset-y, 0) auto 0;
    padding: var(--margin-top, 7mm) var(--margin-right, 5mm) var(--margin-bottom, 7mm) var(--margin-left, 5mm);
    box-shadow: none;
    print-color-adjust: exact;
    break-after: page;
  }

  .note-table tr { break-inside: avoid; }
}
</style>
