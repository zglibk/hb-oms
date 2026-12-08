import { appendFile, open } from 'node:fs/promises';
import { join } from 'node:path';
import { addAbortSignal } from 'node:stream';
import { finished } from 'node:stream/promises';
import { stream } from 'exceljs';
import { STOCK_DIRECTION } from '@hb-oms/shared';
import { excelCellWidth, excelColumnWidth, styleExcelRow } from '../../common/utils/excel.util';

const EXCEL_SHEET_ROWS = 1_048_576;
type ExportCells = Array<string | number>;

export interface FinishedExportRow {
  values: ExportCells;
  quantity: number;
  reversed: number;
  direction: number;
  confirmed: boolean;
}

interface FinishedExportSheet {
  name: string;
  path: string;
  widest: number[];
  totals: ExportCells[];
}

/** 先按批暂存数据并计算列宽，供流式写表时使用。Excel 单表满后续写下一张。 */
export async function stageFinishedExportSheets(
  directory: string,
  name: string,
  direction: number | undefined,
  headers: string[],
  batches: AsyncIterable<FinishedExportRow[]>,
  signal?: AbortSignal,
): Promise<FinishedExportSheet[]> {
  const sheets: FinishedExportSheet[] = [];
  const capacity = EXCEL_SHEET_ROWS - (direction === undefined ? 5 : 3);
  const quantityColumn = headers.indexOf('数量(支)');
  const reversedColumn = headers.indexOf('已冲销(支)');
  let current: FinishedExportSheet | undefined;
  let rowCount = 0;
  let qty = 0;
  let reversed = 0;
  let confirmedIn = 0;
  let confirmedOut = 0;

  const measure = (sheet: FinishedExportSheet, values: ExportCells) => {
    values.forEach((value, index) => {
      sheet.widest[index] = Math.max(sheet.widest[index], excelCellWidth(value));
    });
  };
  const addTotals = (sheet: FinishedExportSheet) => {
    const addTotal = (caption: string, quantity: number, reversedQty?: number) => {
      const values: ExportCells = headers.map(() => '');
      values[0] = caption;
      values[quantityColumn] = quantity;
      if (reversedQty !== undefined) values[reversedColumn] = reversedQty;
      measure(sheet, values);
      sheet.totals.push(values);
    };
    addTotal('合计', qty, reversed);
    if (direction !== STOCK_DIRECTION.OUT) addTotal('已确认入库合计', confirmedIn);
    if (direction !== STOCK_DIRECTION.IN) addTotal('已确认出库合计', confirmedOut);
    if (direction === undefined) addTotal('已确认净变动', confirmedIn - confirmedOut);
  };

  for await (const batch of batches) {
    signal?.throwIfAborted();
    for (let start = 0; start < batch.length;) {
      if (!current || rowCount === capacity) {
        if (current) addTotals(current);
        const number = sheets.length + 1;
        current = {
          name: number === 1 ? name : `${name}-${number}`,
          path: join(directory, `${name}-${number}.jsonl`),
          widest: headers.map(excelCellWidth),
          totals: [],
        };
        sheets.push(current);
        rowCount = qty = reversed = confirmedIn = confirmedOut = 0;
      }
      const sheet = current;
      const count = Math.min(batch.length - start, capacity - rowCount);
      const lines = batch.slice(start, start + count).map((row) => {
        measure(sheet, row.values);
        qty += row.quantity;
        reversed += row.reversed;
        if (row.confirmed && row.direction === STOCK_DIRECTION.IN) confirmedIn += row.quantity;
        if (row.confirmed && row.direction === STOCK_DIRECTION.OUT) confirmedOut += row.quantity;
        return JSON.stringify(row.values);
      });
      await appendFile(sheet.path, `${lines.join('\n')}\n`, { mode: 0o600 });
      rowCount += count;
      start += count;
    }
  }
  if (current) addTotals(current);
  return sheets;
}

/** 逐行提交到 XLSX，工作簿和完整文件均不驻留业务进程内存。 */
export async function writeFinishedExportWorkbook(
  path: string,
  sheets: FinishedExportSheet[],
  headers: string[],
  centered: ReadonlySet<number>,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const file = await open(path, 'wx', 0o600);
  const output = file.createWriteStream();
  if (signal) addAbortSignal(signal, output);
  const done = finished(output);
  done.catch(() => {}); // 写入过程中的磁盘错误统一在逐行检查及收尾时抛出。
  const workbook = new stream.xlsx.WorkbookWriter({ stream: output, useStyles: true });
  workbook.creator = '海宝五金 OMS';
  try {
    for (const entry of sheets) {
      const sheet = workbook.addWorksheet(entry.name, { views: [{ state: 'frozen', ySplit: 1, showGridLines: false }] });
      sheet.columns = headers.map((header, index) => ({ header, width: excelColumnWidth(entry.widest[index]) }));
      styleExcelRow(sheet.getRow(1), headers.length, centered, { header: true });
      sheet.getRow(1).commit();

      const writeRow = (values: ExportCells, bold = false) => {
        signal?.throwIfAborted();
        if (output.errored) throw output.errored;
        const row = sheet.addRow(values);
        styleExcelRow(row, headers.length, centered, { bold, stripeColor: row.number % 2 === 1 ? 'FFEAF2F8' : undefined });
        row.commit();
      };
      const input = await open(entry.path, 'r');
      try {
        for await (const line of input.readLines()) writeRow(JSON.parse(line));
      } finally {
        await input.close();
      }
      entry.totals.forEach((values) => writeRow(values, true));
      sheet.commit();
    }
    // 若底层流在最后一行后失败，竞争结束事件，防止工作簿等待已经关闭的流。
    await Promise.race([workbook.commit(), done]);
    await done;
  } finally {
    output.destroy();
    await done.catch(() => {});
  }
}
