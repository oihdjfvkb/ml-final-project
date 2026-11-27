/** Optional single-table sorting, independent of submission and scheduled sync. */
function installAutoSort_(book, sheet, config, firstDataRow = 2) {
  const setting = config.autoSort;
  const index = id => config.columns.findIndex(column => column.id === id) + 1;
  const spec = {sheetId: sheet.getSheetId(), width: config.columns.length, firstDataRow,
    column: index(setting.column), ascending: setting.ascending,
    waitFor: [...new Set([setting.column, ...setting.waitFor])].map(index)};
  PropertiesService.getScriptProperties().setProperty('autoSort:' + book.getId(), JSON.stringify(spec));
  const exists = ScriptApp.getProjectTriggers().some(trigger =>
    trigger.getHandlerFunction() === 'sortTableOnEdit_' && trigger.getTriggerSourceId() === book.getId());
  if (!exists) ScriptApp.newTrigger('sortTableOnEdit_').forSpreadsheet(book).onEdit().create();
}

function sortTableOnEdit_(event) {
  if (!event || !event.source || !event.range) return;
  const spec = readAutoSort_(event.source.getId());
  if (!spec) return;
  const sheet = event.range.getSheet();
  const firstDataRow = spec.firstDataRow ?? 2;
  if (sheet.getSheetId() !== spec.sheetId || event.range.getLastRow() < firstDataRow || event.range.getColumn() > spec.width) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    if (PropertiesService.getScriptProperties().getProperty('inputPending:' + event.source.getId())) return;
    sortEditedRows_(sheet, spec, event.range.getRow(), event.range.getLastRow());
  } finally { lock.releaseLock(); }
}

function readAutoSort_(bookId) {
  const text = PropertiesService.getScriptProperties().getProperty('autoSort:' + bookId);
  return text ? JSON.parse(text) : null;
}

function sortEditedRows_(sheet, spec, firstEditedRow, lastEditedRow) {
  const firstDataRow = spec.firstDataRow ?? 2;
  const first = Math.max(firstDataRow, firstEditedRow);
  const rows = sheet.getRange(first, 1, lastEditedRow - first + 1, spec.width).getValues();
  if (rows.some(row => spec.waitFor.some(column => row[column - 1] === '' || row[column - 1] === null))) return;
  const last = sheet.getLastRow();
  if (last > firstDataRow) sheet.getRange(firstDataRow, 1, last - firstDataRow + 1, spec.width)
    .sort({column: spec.column, ascending: spec.ascending});
}
