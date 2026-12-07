import type { FillPattern, Row, Worksheet } from 'exceljs';
import { styleSheet } from '../../common/utils/excel.util';

const HEADER_COLOR = 'FFD9D9D9';
const HEADER_TEXT_COLOR = 'FF303030';
const QUANTITY_HEADERS = new Set([
  '订单数量', '订单数(支)', '外发回厂数', '外发欠数', '完成数', '已入库数', '未入库数',
  '已出货数', '未出货数', '库存数量', '部件数量(支)', '已回货(支)', '外发欠数(支)',
]);
const CENTERED_HEADERS = new Set([
  '下单日期', '订单交期', '入库时间', '出货时间', '预计完成时间', '最近实际完成', '单位',
  '跟单员', '业务员', '状态', '产品边别', '组类型', '边别', '版本', '料厚',
]);
const HIGHLIGHTS = [
  { header: '状态', text: '逾期', background: 'FFFCE4E2', foreground: 'FF982F30' },
  { header: '状态', text: '已交清', background: 'FFE4F1E8', foreground: 'FF256448' },
  { header: '外发欠数(支)', text: '待核', background: 'FFFFEFD5', foreground: 'FF855710' },
];

function fill(argb: string): FillPattern {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb } };
}

/** 复用通用等线与自动列宽，并统一台账主表和部件组明细的视觉口径。 */
export function styleLedgerExportSheet(sheet: Worksheet, headers: string[], headerRows: number, total?: Row): void {
  const centerColumns = headers.flatMap((header, index) => CENTERED_HEADERS.has(header) ? [index + 1] : []);
  styleSheet(sheet, {
    headerRow: headerRows,
    widthFromRow: headerRows,
    autoRowHeight: true,
    centerColumns,
  });

  for (let rowNumber = 1; rowNumber <= headerRows; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    row.height = rowNumber === 1 ? 24 : 22;
    row.eachCell({ includeEmpty: true }, (cell) => {
      // 纵向合并的普通标题和分组标题使用同一灰底，第二行分组子标题略浅。
      const isGroupChild = rowNumber > 1 && !cell.isMerged;
      cell.fill = fill(isGroupChild ? 'FFEDEDED' : HEADER_COLOR);
      cell.font = { ...cell.font, bold: true, color: { argb: HEADER_TEXT_COLOR } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    });
  }

  // 在内容宽度上为明细表的筛选按钮和数量的千分位分隔符留出空间。
  const filterPadding = sheet.autoFilter ? 3 : 0;
  headers.forEach((header, index) => {
    const column = sheet.getColumn(index + 1);
    const isQuantity = QUANTITY_HEADERS.has(header);
    column.width = (column.width ?? 0) + filterPadding + (isQuantity ? 2 : 0);
    if (!isQuantity) return;
    column.eachCell((cell, rowNumber) => {
      if (rowNumber <= headerRows) return;
      cell.numFmt = '#,##0';
      cell.alignment = { ...cell.alignment, horizontal: 'right' };
    });
  });

  if (total) {
    total.height = 23;
    total.eachCell({ includeEmpty: true }, (cell) => {
      cell.fill = fill('FFE3E3E3');
      cell.font = { ...cell.font, bold: true, color: { argb: HEADER_TEXT_COLOR } };
      cell.border = { ...cell.border, top: { style: 'thin', color: { argb: 'FFA6A6A6' } } };
    });
  }

  const firstDataRow = headerRows + 1;
  const lastDataRow = total ? total.number - 1 : sheet.rowCount;
  if (lastDataRow < firstDataRow) return;
  for (const [ruleIndex, { header, text, background, foreground }] of HIGHLIGHTS.entries()) {
    const index = headers.indexOf(header);
    if (index < 0) continue;
    const column = sheet.getColumn(index + 1).letter;
    sheet.addConditionalFormatting({
      ref: `${column}${firstDataRow}:${column}${lastDataRow}`,
      rules: [{
        type: 'expression',
        priority: ruleIndex + 1,
        formulae: [`${column}${firstDataRow}="${text}"`],
        style: { fill: fill(background), font: { bold: true, color: { argb: foreground } } },
      }],
    });
  }
}
