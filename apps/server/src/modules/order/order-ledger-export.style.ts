import type { FillPattern, Worksheet } from 'exceljs';

const QUANTITY_HEADERS = new Set([
  '订单数量', '订单数(支)', '外发回厂数', '外发欠数', '组装完成数', '已入库数', '未入库数',
  '已出货数', '未出货数', '库存数量', '部件数量(支)', '已回货(支)', '外发欠数(支)',
]);
const CENTERED_HEADERS = new Set([
  '下单日期', '订单交期', '入库时间', '出货时间', '组装预计完成时间', '最近实际完成', '单位',
  '跟单员', '业务员', '状态', '产品边别', '组类型', '部件边别', '版本', '料厚',
]);
const HIGHLIGHTS = [
  { header: '状态', text: '逾期', background: 'FFFCE4E2', foreground: 'FF982F30' },
  { header: '状态', text: '已交清', background: 'FFE4F1E8', foreground: 'FF256448' },
  { header: '外发欠数(支)', text: '待核', background: 'FFFFEFD5', foreground: 'FF855710' },
];

function fill(argb: string): FillPattern {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb } };
}

/** 单表排版完成后，设置台账数量格式和状态提示。 */
export function styleLedgerExportFields(sheet: Worksheet, lastDataRow: number): void {
  for (const { key } of sheet.columns) {
    if (!key) continue;
    const isQuantity = QUANTITY_HEADERS.has(key);
    if (!isQuantity && !CENTERED_HEADERS.has(key)) continue;
    const column = sheet.getColumn(key);
    if (isQuantity) column.width = (column.width ?? 0) + 2;
    column.eachCell((cell, rowNumber) => {
      if (rowNumber === 1) return;
      if (isQuantity) cell.numFmt = '#,##0';
      cell.alignment = { ...cell.alignment, horizontal: isQuantity ? 'right' : 'center' };
    });
  }

  const firstDataRow = 2;
  if (lastDataRow < firstDataRow) return;
  for (const [ruleIndex, { header, text, background, foreground }] of HIGHLIGHTS.entries()) {
    const column = sheet.getColumn(header).letter;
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
