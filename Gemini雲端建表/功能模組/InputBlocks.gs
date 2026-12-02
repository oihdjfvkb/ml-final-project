/** Render configured input blocks and dispatch their allowed spreadsheet actions. */
function writeInputBlocks_(book, sheet, config, firstRow, firstDataRow) {
  if (!config.inputBlocks?.length) return;
  const blocks = config.inputBlocks.map((block, index) => {
    const row = firstRow + 4 * index;
    const fields = block.fields.map(id => config.columns.find(column => column.id === id));
    const width = fields.length + 1;
    if (sheet.getMaxColumns() < width) sheet.insertColumnsAfter(sheet.getMaxColumns(), width - sheet.getMaxColumns());
    sheet.getRange(row, 1).setValue(literalCell_(block.label)).setFontWeight('bold');
    sheet.getRange(row + 1, 1, 1, width).setValues([[...fields.map(column =>
      literalCell_(column.label + (block.required.includes(column.id) ? ' *' : ''))), '勾選送出']])
      .setFontWeight('bold').setBackground('#DCE9F5');
    fields.forEach((column, i) => applyColumnValidation_(sheet, column, i, row + 2, 1));
    sheet.getRange(row + 2, width).insertCheckboxes();
    sheet.getRange(row + 3, 1).setValue('填寫後勾選送出');
    return {...block, inputRow: row + 2, width};
  });
  saveJson_('inputBlocks:' + book.getId(), {
    sheetId: sheet.getSheetId(), firstDataRow, columns: config.columns, blocks,
  });
  const exists = ScriptApp.getProjectTriggers().some(trigger =>
    trigger.getHandlerFunction() === 'submitInputBlockOnEdit_' && trigger.getTriggerSourceId() === book.getId());
  if (!exists) ScriptApp.newTrigger('submitInputBlockOnEdit_').forSpreadsheet(book).onEdit().create();
}

function inputBlockRecord_(columns, block, input) {
  const byId = new Map(columns.map((column, i) => [column.id, i]));
  const record = columns.map(() => '');
  block.fields.forEach((id, i) => {
    const index = byId.get(id);
    const column = columns[index];
    const value = input[i];
    if (column.date && !isBlank_(value)) {
      requireThat_(value instanceof Date && Number.isFinite(value.getTime()), '請輸入有效日期：' + column.label);
      record[index] = value;
    } else {
      record[index] = checkedValue_(column, value, block.required.includes(id));
    }
  });
  requireThat_(record.some(value => !isBlank_(value)), '請至少填寫一個欄位');
  return record;
}

function appendInputRecord_(sheet, spec, record, pendingKey, inputRow) {
  // 記錄待確認的資料，讓中斷後重試時能辨認是否已寫入。
  const {columns, firstDataRow} = spec;
  const digest = values => Utilities.base64Encode(Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, JSON.stringify(values)));
  const fingerprint = digest(record);
  const properties = properties_();
  const saved = properties.getProperty(pendingKey);
  let pending = saved ? JSON.parse(saved) : null;
  if (pending) {
    requireThat_(pending.inputRow === inputRow && pending.fingerprint === fingerprint,
      '上一筆提交尚未確認，請核對明細並用原區塊及原內容重試');
  } else {
    const count = sheet.getLastRow() - firstDataRow + 1;
    const existing = count > 0 ? sheet.getRange(firstDataRow, 1, count, columns.length).getValues() : [];
    let row = existing.length - 1;
    while (row >= 0 && existing[row].every((value, index) => (columns[index].timeFrom || columns[index].calculation) || value === '')) row--;
    pending = {row: firstDataRow + row + 1, fingerprint, inputRow};
  }
  const row = pending.row;
  if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), row - sheet.getMaxRows());
  const destination = sheet.getRange(row, 1, 1, columns.length);
  const current = destination.getValues()[0].map((value, i) => (columns[i].timeFrom || columns[i].calculation) ? '' : value);
  const formulas = destination.getFormulas()[0];
  requireThat_(formulas.every((value, i) => !value || columns[i].timeFrom || columns[i].calculation),
    '提交位置已有其他公式，請核對下方明細');
  if (saved && digest(current) === fingerprint) return row;
  requireThat_(current.every(value => value === ''), '提交位置已有其他資料，請核對下方明細');
  // Alias the native service so cloud.py's SpreadsheetApp. rewrite leaves it intact.
  // Edit events supply a native sheet, including in Sheets API builds.
  const nativeSpreadsheet = SpreadsheetApp;
  columns.forEach((column, i) =>
    applyColumnValidation_(sheet, column, i, row, 1, () => nativeSpreadsheet.newDataValidation()));
  if (!saved) saveJson_(pendingKey, pending);
  destination.setValues([record.map((value, i) => columns[i].calculation ? calculationFormula_(columns, columns[i].calculation, row) : columns[i].timeFrom ?
    timeFormula_(columns, columns[i].timeFrom, row) : literalCell_(value))]);
  nativeSpreadsheet.flush();
  return row;
}

function submitInputBlockOnEdit_(event) {
  // 只有勾選指定的送出格時，才讀取並處理輸入區資料。
  if (!event?.source || !event.range || event.value !== 'TRUE') return;
  const range = event.range;
  if (range.getNumRows() !== 1 || range.getNumColumns() !== 1) return;
  const bookId = event.source.getId();
  const saved = properties_().getProperty('inputBlocks:' + bookId);
  if (!saved) return;
  const spec = JSON.parse(saved);
  const sheet = range.getSheet();
  if (sheet.getSheetId() !== spec.sheetId) return;
  const block = spec.blocks.find(item => item.inputRow === range.getRow() && item.width === range.getColumn());
  if (!block) return;
  withLock_(() => {
    if (range.getValue() !== true || range.getFormula()) return;
    const inputs = sheet.getRange(block.inputRow, 1, 1, block.width);
    const status = sheet.getRange(block.inputRow + 1, 1);
    const pendingKey = 'inputPending:' + bookId;
    let row;
    try {
      const snapshot = inputs.getValues()[0];
      requireThat_(inputs.getFormulas()[0].every(value => !value), '輸入區請填寫純值');
      const record = inputBlockRecord_(spec.columns, block, snapshot);
      requireThat_(block.action === 'append', '不支援的寫入動作');
      row = appendInputRecord_(sheet, spec, record, pendingKey, block.inputRow);
      if (JSON.stringify(inputs.getValues()[0]) === JSON.stringify(snapshot)) {
        inputs.setValues([[...block.fields.map(() => ''), false]]);
      } else {
        range.setValue(false);
      }
      const nativeSpreadsheet = SpreadsheetApp;
      nativeSpreadsheet.flush();
      properties_().deleteProperty(pendingKey);
    } catch (error) {
      range.setValue(false);
      status.setValue(literalCell_('未能確認提交：' + error.message));
      return;
    }
    status.setValue('已新增一筆明細');
    const sort = readAutoSort_(bookId);
    if (sort) sortEditedRows_(sheet, sort, row, row);
  });
}
