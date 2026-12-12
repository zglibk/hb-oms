import { BadRequestException, Injectable } from '@nestjs/common';
import {
  DIMENSION_UNIT, STOCKTAKE_CUTOFF_LABEL, STOCKTAKE_DIFFERENCE_REPORTS, STOCKTAKE_LEDGER_LABEL, STOCKTAKE_STATE,
  dullStockProductPartLabel, formatDimensionView, formatProductTypes, isStocktakeDifference, normalizeStocktakeLocation, partTypeLabel, railSectionLabel, sideLabel, stocktakeDispositionLabel,
  type StocktakeDifferenceLayout, type StocktakeExportLayout, type StocktakeLedger,
} from '@hb-oms/shared';
import { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { CustomerDisplayService } from '../../common/services/customer-display.service';
import { addTipsSheet, cellString, createWorkbook, EXPORT_ROW_LIMIT, importRejected, loadFirstSheet, styleSheet } from '../../common/utils/excel.util';
import { SystemConfigService } from '../system-config/system-config.service';
import { StocktakeService } from './stocktake.service';
import type { StockIdentity } from './stocktake-stock.service';
import { SaveStocktakeCountRowDto } from './dto/stocktake.dto';

const COUNT_STAGE_LABEL = { initial: '初盘', recount: '复盘' } as const;
type CountStage = keyof typeof COUNT_STAGE_LABEL;
type StocktakeDetail = Awaited<ReturnType<StocktakeService['detail']>>;
const COUNT_TIME_HEADER = '实盘时间';
const PRODUCT_PART_HEADER = '产品部件';
const PRODUCT_PART_INDEX = 6;
const LEFT_ALIGNED_HEADERS = new Set(['产品代码', '产品名称 / 部件', PRODUCT_PART_HEADER, '生产单号', '客户', '客户代码']);
const COUNT_TEMPLATE_HEADERS = [
  '序号', '行版本', '盘点单号', '阶段标识', '产品代码', '产品名称',
  '单位', '位置', '实盘数量', COUNT_TIME_HEADER, '同秒收发（点数先/收发先）',
];
const DULL_COUNT_TEMPLATE_HEADERS = [
  ...COUNT_TEMPLATE_HEADERS.slice(0, PRODUCT_PART_INDEX), PRODUCT_PART_HEADER,
  ...COUNT_TEMPLATE_HEADERS.slice(PRODUCT_PART_INDEX),
];

@Injectable()
export class StocktakeExcelService {
  constructor(
    private readonly stocktake: StocktakeService,
    private readonly systemConfig: SystemConfigService,
    private readonly customerDisplay: CustomerDisplayService,
  ) {}

  async export(id: number, countOnly: boolean, stage?: CountStage, layout?: StocktakeExportLayout) {
    const task = await this.stocktake.detail(id);
    if (layout === 'field-sheet') return this.exportFieldSheet(task, countOnly, stage);
    if (layout) {
      if (stage) throw new BadRequestException('差异清单不能同时指定初盘或复盘模板');
      return this.exportDifferences(task, countOnly, layout);
    }
    if (!stage && task.state === STOCKTAKE_STATE.COUNT) return this.exportInitialRecords(task, countOnly);
    const isDull = task.ledger === 'dull';
    const resultHeaders = [
      '盘点单号', '行标识', '产品代码', '产品名称', ...(isDull ? [PRODUCT_PART_HEADER] : []),
      '单位', '账面数', '实盘数', '差额', '原因',
    ];
    const headers = stage ? (isDull ? DULL_COUNT_TEMPLATE_HEADERS : COUNT_TEMPLATE_HEADERS) : resultHeaders;
    const productCells = (source: StockIdentity) => {
      const cells = [source.itemNo, source.productName || partTypeLabel(source.partType)];
      if (isDull) cells.push(dullStockProductPartLabel(source.productPart));
      return cells;
    };
    const rows = task.rows.filter((row) => stage !== 'recount' || row.needsRecount);
    const data = stage ? rows.flatMap((row) => {
      const locations = row.initialCounts.length ? row.initialCounts.map((count) => count.location) : ['默认位置'];
      return locations.map((location) => [row.id, row.version, task.docNo, COUNT_STAGE_LABEL[stage], ...productCells(row.source),
        row.unit === 'set' ? '套' : '支', location, '', '', '']);
    }) : rows.map((row) => [
      task.docNo, row.id, ...productCells(row.source), row.unit === 'set' ? '套' : '支',
      row.comparisonBookQty ?? '',
      row.final?.actual ?? '',
      row.final?.delta ?? '', row.reason ?? '',
    ]);
    if (countOnly) return { total: data.length };
    if (!data.length || data.length > EXPORT_ROW_LIMIT) {
      throw new BadRequestException(`导出数量须在 1 至 ${EXPORT_ROW_LIMIT} 行之间`);
    }
    const workbook = createWorkbook();
    const sheet = workbook.addWorksheet(stage ? '实盘录入' : '盘点结果');
    sheet.addRow(headers);
    data.forEach((row) => sheet.addRow(row));
    if (stage) sheet.getColumn(headers.indexOf(COUNT_TIME_HEADER) + 1).numFmt = '@';
    const centerColumns = headers.flatMap((header, index) =>
      header === '产品代码' || header === '产品名称' ? [] : [index + 1],
    );
    styleSheet(sheet, stage ? { centerColumns } : undefined);
    if (stage) {
      const tips: Array<[string, string]> = [
        [COUNT_TIME_HEADER, '填写现场清点时的北京时间，格式为 YYYY-MM-DD HH:mm:ss。停产盘点复工后补录，按现场记录填写原实盘时间。'],
        ['数量', '未盘留空，已清点且无实物填写 0。分位置时复制该行并修改位置、数量和实盘时间。'],
        ['序号和行版本', '随模板生成，保持原值。模板过期时重新下载。'],
        ['阶段标识', '系统按模板类型填入「初盘」或「复盘」，保持原值。'],
        ['表头', '保留首行的列名和顺序。'],
      ];
      if (isDull) tips.push([PRODUCT_PART_HEADER, '用于核对呆滞品批次，保留预填值。']);
      addTipsSheet(workbook, tips);
    }
    return { buffer: Buffer.from(await workbook.xlsx.writeBuffer()), filename: `${task.docNo}-${sheet.name}.xlsx` };
  }

  private async identityColumns(ledger: StocktakeLedger, sources: StockIdentity[]) {
    const { customerNameHidden, dimensionViewUnit, inchToMm } = await this.systemConfig.getFeatureFlags();
    const customer = await this.customerDisplay.formatter(sources, false, customerNameHidden);
    const productionNo = (source: StockIdentity) => source.productionNo || (ledger === 'dull' ? source.source : '') || '';
    const showOrderNo = sources.some((source) => !productionNo(source) && source.orderNo);
    const dimHeader = dimensionViewUnit === DIMENSION_UNIT.INCH ? '规格(寸)' : '规格(mm)';
    const sourceColumns: Array<{ header: string; printWidth: number; pick: (source: StockIdentity) => string; optional?: boolean }> = [
      { header: '产品代码', printWidth: 15, pick: (source) => source.itemNo ?? '' },
      { header: '产品名称 / 部件', printWidth: 18, pick: (source) => source.productName || partTypeLabel(source.partType) },
      { header: PRODUCT_PART_HEADER, printWidth: 10, pick: (source) => dullStockProductPartLabel(source.productPart), optional: ledger !== 'dull' },
      { header: '生产单号', printWidth: 16, pick: productionNo, optional: true },
      { header: '订单号', printWidth: 14, pick: (source) => showOrderNo ? source.orderNo ?? '' : '', optional: true },
      { header: customer.hidden ? '客户代码' : '客户', printWidth: 12, pick: customer.label, optional: true },
      { header: '批次', printWidth: 11, pick: (source) => source.batchNo ?? '', optional: true },
      { header: '边别', printWidth: 6, pick: (source) => sideLabel(source.side) },
      { header: dimHeader, printWidth: 10, pick: (source) => formatDimensionView(source.dimensionMm || null, dimensionViewUnit, inchToMm) },
      { header: '料厚', printWidth: 7, pick: (source) => source.materialThickness ?? '', optional: true },
      { header: '节数', printWidth: 7, pick: (source) => railSectionLabel(source.railSection), optional: true },
      { header: '产品类型', printWidth: 12, pick: (source) => formatProductTypes(source.productType), optional: true },
      { header: '来源', printWidth: 13, pick: (source) => ledger === 'dull' ? '' : source.source ?? '', optional: true },
    ];
    return sourceColumns.filter((column) => !column.optional || sources.some(column.pick));
  }

  private async exportFieldSheet(task: StocktakeDetail, countOnly: boolean, stage?: CountStage) {
    if (!stage || task.state !== (stage === 'initial' ? STOCKTAKE_STATE.COUNT : STOCKTAKE_STATE.REVIEW)) {
      throw new BadRequestException('盘点阶段已改变，请刷新盘点单后再下载现场清单');
    }
    // 保留整单明细序号。复盘只发差异行，每个待核对的位置独占一行。
    const lines = task.rows.flatMap((row, index) => {
      if (stage === 'recount' && !row.needsRecount) return [];
      const locations = stage === 'initial' ? [''] : row.initialCounts.map(count => count.location);
      return [{ row, serial: index + 1, locations }];
    });
    const total = lines.reduce((sum, line) => sum + line.locations.length, 0);
    if (countOnly) return { total };
    if (!total || total > EXPORT_ROW_LIMIT) throw new BadRequestException(`现场清单须有 1 至 ${EXPORT_ROW_LIMIT} 行可打印明细`);

    const columns = await this.identityColumns(task.ledger, lines.map(({ row }) => row.source));
    const workbook = createWorkbook();
    const sheet = workbook.addWorksheet('现场盘点清单');
    const stageName = COUNT_STAGE_LABEL[stage];
    const ledgerName = STOCKTAKE_LEDGER_LABEL[task.ledger];
    const scope = task.shutdownId ? '停产全盘' : task.fullScope ? '日常全盘' : '日常抽盘';
    sheet.addRow([`现场盘点清单（${stageName}）`]);
    sheet.addRow([`盘点单号：${task.docNo}　　 台账：${ledgerName}　　 范围：${scope}　　 ${STOCKTAKE_CUTOFF_LABEL}：${task.cutoffAt?.slice(0, 19) ?? '—'}`]);
    sheet.addRow(['逐处填写位置、实盘数量和北京时间（精确到秒）。未盘留空，确认无实物填 0。多处存放可另纸续记，并注明单号和明细序号。']);
    const headers = ['明细序号', '模板序号', ...columns.map(c => c.header), '单位', '位置', '实盘数量', COUNT_TIME_HEADER];
    const widths = [10, 10, ...columns.map(c => c.printWidth), 6, 15, 12, 23];
    sheet.addRow(headers);
    for (const { row, serial, locations } of lines) {
      const identity = [serial, row.id, ...columns.map(c => c.pick(row.source)), row.unit === 'set' ? '套' : '支'];
      for (const location of locations) sheet.addRow([...identity, location, null, null]);
    }
    const centerColumns = headers.flatMap((header, i) => LEFT_ALIGNED_HEADERS.has(header) ? [] : [i + 1]);
    styleSheet(sheet, { headerRow: 4, autoWidth: false, autoRowHeight: true, stripe: false, centerColumns });
    widths.forEach((w, i) => { sheet.getColumn(i + 1).width = w; });
    for (let i = 1; i <= 3; i++) sheet.mergeCells(i, 1, i, headers.length);
    const title = sheet.getCell('A1');
    title.font = { ...title.font, bold: true, size: 16 };
    title.alignment = { vertical: 'middle', horizontal: 'center' };
    sheet.getRow(1).height = 27;
    sheet.getRow(2).height = 21;
    sheet.getRow(3).height = 19;
    Object.assign(sheet.pageSetup, {
      paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
      printTitlesRow: '1:4', printArea: `A1:${sheet.getColumn(headers.length).letter}${sheet.rowCount}`,
      margins: { left: 0.25, right: 0.25, top: 0.3, bottom: 0.5, header: 0.15, footer: 0.25 },
    });
    sheet.headerFooter.oddFooter = '&L盘点人（签名）________________&R第 &P 页 / 共 &N 页';
    return { buffer: Buffer.from(await workbook.xlsx.writeBuffer()), filename: `${task.docNo}-${ledgerName}-现场盘点清单-${stageName}.xlsx` };
  }

  private async exportDifferences(task: StocktakeDetail, countOnly: boolean, layout: StocktakeDifferenceLayout) {
    const { state, title } = STOCKTAKE_DIFFERENCE_REPORTS[layout];
    if (task.state !== state) throw new BadRequestException(`当前盘点阶段无法下载「${title}」，请刷新盘点单`);
    const lines = task.rows.flatMap((row, index) => isStocktakeDifference(state, row) ? [{ row, serial: index + 1 }] : []);
    if (countOnly) return { total: lines.length };
    if (!lines.length) throw new BadRequestException(state === 'posted' ? '本单无盘盈盘亏' : '本单无待核对差异');
    if (lines.length > EXPORT_ROW_LIMIT) throw new BadRequestException(`差异清单超过单次导出上限 ${EXPORT_ROW_LIMIT} 行`);

    const confirmed = state === 'posted';
    const ledger = STOCKTAKE_LEDGER_LABEL[task.ledger];
    const columns = await this.identityColumns(task.ledger, lines.map(({ row }) => row.source));
    const headers = ['明细序号', '盘点单号', '台账', ...columns.map(c => c.header), '单位', '账面数', '实盘数',
      '盘盈数量', '盘亏数量', '差异原因', '账外成品去向', confirmed ? '确认状态' : '核对状态'];
    const workbook = createWorkbook();
    const sheet = workbook.addWorksheet(title);
    sheet.addRow(headers);
    const totals = new Map<string, { count: number; gain: number; loss: number }>();
    for (const { serial, row } of lines) {
      const { book, actual, delta } = confirmed
        ? { book: row.postedBookQty!, actual: row.postedActualQty!, delta: row.finalDelta! } : row.final!;
      const gain = Math.max(0, delta);
      const loss = Math.max(0, -delta);
      const unit = row.unit === 'set' ? '套' : '支';
      const subtotal = totals.get(unit) ?? { count: 0, gain: 0, loss: 0 };
      subtotal.count++;
      subtotal.gain += gain;
      subtotal.loss += loss;
      totals.set(unit, subtotal);
      let status = '待确认';
      if (confirmed) {
        status = '已确认';
        if (row.postings.some(p => p.action === 'reverse')) status += ' · 已冲销';
        if (row.postings.some(p => p.action === 'correct')) status += ' · 有补单更正';
      } else if (row.needsRefresh) status = '待重新取数';
      else if (row.needsRecount && !row.recountComplete) status = '待复盘';
      else if (row.recountComplete) status = '已复盘 · 待确认';
      sheet.addRow([serial, task.docNo, ledger, ...columns.map(c => c.pick(row.source)), unit, book, actual,
        gain || null, loss || null, row.reason ?? '', stocktakeDispositionLabel(row.disposition), status]);
    }
    const centerColumns = headers.flatMap((header, i) => LEFT_ALIGNED_HEADERS.has(header) || header === '差异原因' ? [] : [i + 1]);
    styleSheet(sheet, { centerColumns, autoRowHeight: true });
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: sheet.rowCount, column: headers.length } };
    Object.assign(sheet.pageSetup, { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:1' });

    const summary = workbook.addWorksheet('差异汇总');
    summary.addRow(['盘点单号', '台账', '清单', '单位', '差异行数', '盘盈数量', '盘亏数量']);
    for (const [unit, subtotal] of totals) summary.addRow([task.docNo, ledger, title, unit, subtotal.count, subtotal.gain, subtotal.loss]);
    styleSheet(summary, { centerColumns: [1, 2, 3, 4, 5, 6, 7] });
    return { buffer: Buffer.from(await workbook.xlsx.writeBuffer()), filename: `${task.docNo}-${ledger}-${title}.xlsx` };
  }

  private async exportInitialRecords(task: StocktakeDetail, countOnly: boolean) {
    const total = task.rows.reduce((sum, row) => sum + Math.max(1, row.initialCounts.length), 0);
    if (countOnly) return { total };
    if (!total || total > EXPORT_ROW_LIMIT) {
      throw new BadRequestException(`导出数量须在 1 至 ${EXPORT_ROW_LIMIT} 行之间`);
    }
    const columns = await this.identityColumns(task.ledger, task.rows.map(row => row.source));
    const workbook = createWorkbook();
    const sheet = workbook.addWorksheet('初盘记录');
    const headers = [
      '序号', '盘点单号', ...columns.map((column) => column.header), '单位',
      '位置', '实盘数量', COUNT_TIME_HEADER, '操作人', '同秒收发', '状态',
    ];
    sheet.addRow(headers);
    for (const row of task.rows) {
      const identity = [row.id, task.docNo, ...columns.map((column) => column.pick(row.source)), row.unit === 'set' ? '套' : '支'];
      const counts = row.initialCounts.length ? row.initialCounts : [undefined];
      for (const count of counts) {
        const countedAt = count?.countedAt ?? '';
        const sameSecond = countedAt.endsWith('.000001') ? '点数先' : countedAt.endsWith('.999999') ? '收发先' : '';
        sheet.addRow([...identity, count?.location ?? '', count?.qty ?? '', countedAt.slice(0, 19), count?.operatorName ?? '', sameSecond, count ? '已初盘' : '未盘']);
      }
    }
    const centerColumns = headers.flatMap((header, index) => LEFT_ALIGNED_HEADERS.has(header) ? [] : [index + 1]);
    styleSheet(sheet, { centerColumns });
    return { buffer: Buffer.from(await workbook.xlsx.writeBuffer()), filename: `${task.docNo}-初盘记录.xlsx` };
  }

  async import(id: number, stage: 'initial' | 'recount', buffer: Buffer, user: CurrentUserPayload) {
    const sheet = await loadFirstSheet(buffer);
    if (sheet.rowCount > EXPORT_ROW_LIMIT + 1) throw new BadRequestException(`单次最多导入 ${EXPORT_ROW_LIMIT} 行`);
    const header = sheet.getRow(1);
    const hasProductPartColumn = cellString(header.getCell(PRODUCT_PART_INDEX + 1)) === PRODUCT_PART_HEADER;
    const headers = hasProductPartColumn ? DULL_COUNT_TEMPLATE_HEADERS : COUNT_TEMPLATE_HEADERS;
    const mismatch = headers.findIndex((title, index) => cellString(header.getCell(index + 1)) !== title);
    if (mismatch !== -1) {
      throw new BadRequestException(`Excel 第 ${mismatch + 1} 列表头应为「${headers[mismatch]}」，请使用下载的导入模板`);
    }
    header.eachCell((cell, column) => {
      if (column > headers.length && cellString(cell)) {
        throw new BadRequestException(`Excel 第 ${column} 列为多余表头，请使用下载的导入模板`);
      }
    });

    const task = await this.stocktake.detail(id);
    const lineMap = new Map(task.rows.map((line) => [line.id, line]));
    const rows: SaveStocktakeCountRowDto[] = [];
    const errors: string[] = [];
    const positions = new Set<string>();
    const timeColumn = headers.indexOf(COUNT_TIME_HEADER) + 1;
    sheet.eachRow((row, index) => {
      if (index === 1) return;
      const texts = Array.from({ length: headers.length }, (_, column) => cellString(row.getCell(column + 1)));
      const [idText, versionText, doc, rowStage, code] = texts;
      const [unit, location, qty, timeText, precedence] = texts.slice(PRODUCT_PART_INDEX + Number(hasProductPartColumn));
      const excelDate = row.getCell(timeColumn).value;
      // Excel 序列日期无时区。ExcelJS 用 UTC 表达单元格上的墙上时间。
      const time = excelDate instanceof Date ? excelDate.toISOString().slice(0, 19).replace('T', ' ') : timeText;
      if (!qty && !time) return;
      const lineId = Number(idText);
      const version = Number(versionText);
      const line = lineMap.get(lineId);
      if (line && hasProductPartColumn && task.ledger === 'dull'
        && texts[PRODUCT_PART_INDEX] !== dullStockProductPartLabel(line.source.productPart)) {
        errors.push(`Excel 第 ${index} 行的产品部件与盘点行不符，请恢复模板预填值`);
        return;
      }
      const position = `${lineId}:${normalizeStocktakeLocation(location)}`;
      if (doc !== task.docNo || rowStage !== COUNT_STAGE_LABEL[stage] || !line || code !== (line.source.itemNo ?? '').trim()
        || unit !== (line.unit === 'set' ? '套' : '支') || version !== line.version
        || !location.trim() || location.length > 96 || positions.has(position)
        || !/^\d+$/.test(qty) || Number(qty) > 2147483647 || !time
        || precedence && !['点数先', '收发先'].includes(precedence)) {
        errors.push(`Excel 第 ${index} 行的单号、阶段、行版本、产品、单位、位置、数量或实盘时间有误`);
        return;
      }
      positions.add(position);
      rows.push({ lineId, version, location, qty: Number(qty), countedAt: time,
        sameSecond: precedence === '点数先' ? 'before' : precedence === '收发先' ? 'after' : undefined });
    });
    if (errors.length) throw importRejected(errors, rows.length + errors.length);
    if (!rows.length) throw new BadRequestException('未找到已填写数量和实盘时间的盘点行');
    return this.stocktake.saveCounts(id, { stage, rows }, user);
  }
}
