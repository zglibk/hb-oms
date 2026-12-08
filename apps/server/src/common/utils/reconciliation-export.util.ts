import { PRODUCT_SIDE_OPTIONS, sideLabel } from '@hb-oms/shared';
import type { CellValue, Worksheet } from 'exceljs';
import { createWorkbook, styleSheet } from './excel.util';

interface ReconciliationColumns {
  recordSide?: '部件边别' | '批次边别' | '流水边别';
  visible: string[];
  additional: string[];
}

const WIDTH_LIMITS: Record<string, number> = {
  行类型: 15,
  生产单号: 21,
  产品代码: 18,
  产品名称: 24,
  产品边别: 13,
  部件边别: 13,
  批次边别: 13,
  流水边别: 13,
};

/** 冻结定位字段，常用列靠前，附加列默认展开并可按 Excel 列分组收起。 */
export function createReconciliationSheet(name: string, columns: ReconciliationColumns) {
  const identity = ['行类型', '生产单号', '产品代码', '产品边别'];
  if (columns.recordSide) identity.push(columns.recordSide);
  const workbook = createWorkbook();
  const sheet = workbook.addWorksheet(name, {
    views: [{ state: 'frozen', xSplit: identity.length, ySplit: 1, showGridLines: false }],
  });
  const visible = [...identity, ...columns.visible];
  sheet.columns = [...visible, ...columns.additional].map((header) => ({ header, key: header }));
  sheet.properties.outlineLevelCol = 1;
  sheet.properties.outlineProperties = { summaryBelow: true, summaryRight: false };
  for (const column of sheet.columns.slice(visible.length)) {
    column.outlineLevel = 1;
  }
  return { workbook, sheet };
}

export function finishReconciliationSheet(sheet: Worksheet, summaryType: string, totals?: Record<string, CellValue>): void {
  // 合计位于筛选范围之外，筛选和排序只涉及业务数据行。
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: sheet.rowCount, column: sheet.columnCount } };
  const totalRow = totals && sheet.addRow({ 行类型: '合计', ...totals });
  const views = sheet.views;
  styleSheet(sheet, { autoRowHeight: true });
  sheet.views = views;

  const header = sheet.getRow(1);
  header.height = 24;
  header.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } };
  });
  for (const column of sheet.columns) {
    // 筛选按钮需要额外空间，限制标识列宽以免冻结区太宽。
    column.width = Math.min((column.width ?? 0) + 3, WIDTH_LIMITS[column.key ?? ''] ?? Infinity);
  }

  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const typeCell = row.getCell(1);
    const isTotal = row === totalRow;
    const emphasized = isTotal || typeCell.value === summaryType;
    if (!emphasized) typeCell.alignment = { ...typeCell.alignment, indent: 1 };
    row.eachCell({ includeEmpty: emphasized }, (cell) => {
      if (typeof cell.value === 'number') cell.alignment = { ...cell.alignment, horizontal: 'right' };
      if (!emphasized) return;
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: isTotal ? 'FFE3E3E3' : 'FFE3EEE8' } };
      cell.font = { ...cell.font, bold: true };
      cell.border = { ...cell.border, top: { style: 'thin', color: { argb: isTotal ? 'FFA6A6A6' : 'FF8EA99A' } } };
    });
  });
}

export function exportProductSide(socket: boolean, productSide: string | null | undefined): string {
  if (!socket) return '';
  return PRODUCT_SIDE_OPTIONS.find(({ value }) => value === productSide)?.label ?? '';
}

/** 产品应分边但历史流水未记边别时，保留原记录并提示核对。 */
export function exportRecordSide(socket: boolean, side: string | null | undefined): string {
  return sideLabel(side) || (socket ? '历史未分边' : '通用');
}
