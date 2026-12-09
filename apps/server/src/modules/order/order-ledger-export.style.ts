import type { FillPattern, Row, Worksheet } from 'exceljs';
import { LEDGER_QUANTITY_HEADERS } from '@hb-oms/shared';
import { styleSheet } from '../../common/utils/excel.util';

const QUANTITY_HEADERS = new Set([
  ...Object.values(LEDGER_QUANTITY_HEADERS), '部件数量(支)', '已回货(支)', '外发欠数(支)',
]);
const CENTERED_HEADERS = new Set([
  '序号', '主表序号', '下单日期', '订单交期', '入库时间', '出货时间', '预计完成时间', '最近实际完成',
  '跟单员', '业务员', '车间', '状态', '边别', '产品边别', '产品类型', '组类型', '部件边别', '版本', '料厚',
]);
const HIGHLIGHTS = [
  { header: '状态', text: '逾期', background: 'FFFCE4E2', foreground: 'FF982F30' },
  { header: '状态', text: '已交清', background: 'FFE4F1E8', foreground: 'FF256448' },
  { header: '外发欠数(支)', text: '待核', background: 'FFFFEFD5', foreground: 'FF855710' },
];

function fill(argb: string): FillPattern {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb } };
}

/** 台账主表和部件组明细共用的表头、数量和状态样式。 */
export function styleLedgerExportSheet(sheet: Worksheet, headers: string[], headerRows: number, total?: Row): void {
  const centerColumns = headers.flatMap((header, index) => CENTERED_HEADERS.has(header) ? [index + 1] : []);
  styleSheet(sheet, { headerRow: headerRows, widthFromRow: headerRows, autoRowHeight: true, centerColumns });

  for (let rowNumber = 1; rowNumber <= headerRows; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    row.height = rowNumber === 1 ? 24 : 22;
    row.eachCell({ includeEmpty: true }, (cell) => {
      const isGroupChild = rowNumber > 1 && !cell.isMerged;
      cell.fill = fill(isGroupChild ? 'FFEDEDED' : 'FFD9D9D9');
      cell.font = { ...cell.font, bold: true, color: { argb: 'FF303030' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    });
  }

  const filterPadding = sheet.autoFilter ? 3 : 0;
  headers.forEach((header, index) => {
    const column = sheet.getColumn(index + 1);
    const isQuantity = QUANTITY_HEADERS.has(header);
    const quantityPadding = header === LEDGER_QUANTITY_HEADERS.orderQty ? 4 : 2;
    column.width = (column.width ?? 0) + filterPadding + (isQuantity ? quantityPadding : 0);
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
      cell.font = { ...cell.font, bold: true, color: { argb: 'FF303030' } };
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
