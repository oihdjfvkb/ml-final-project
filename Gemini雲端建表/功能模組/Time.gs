/** Compose user-selected time parts without changing their input columns. */
function timeFormula_(columns, source, row) {
  const cell = id => columnLetter_(columns.findIndex(column => column.id === id)) + row;
  const hour = cell(source.hour);
  const minute = source.minute ? cell(source.minute) : '0';
  const checks = [hour + '=""', 'NOT(ISNUMBER(' + hour + '))', hour + '<>' + 'INT(' + hour + ')'];
  checks.push(hour + '<' + (source.period ? 1 : 0), hour + '>' + (source.period ? 12 : 23));
  if (source.minute) checks.push(minute + '=""', 'NOT(ISNUMBER(' + minute + '))', minute + '<>INT(' + minute + ')', minute + '<0', minute + '>59');
  let convertedHour = hour;
  if (source.period) {
    const period = cell(source.period);
    const choices = Object.entries(source.periodOffsets).flatMap(([label, offset]) => [
      '"' + label.replace(/"/g, '""') + '"', String(offset),
    ]);
    convertedHour = 'MOD(' + hour + ',12)+SWITCH(' + period + ',' + choices.join(',') + ',NA())';
  }
  return '=IFERROR(IF(OR(' + checks.join(',') + '),"",TEXT(TIME(' + convertedHour + ',' + minute + ',0),"hh:mm")),"")';
}

function writeTimeColumns_(sheet, columns, firstDataRow, rowCount) {
  if (columns.some(c => c.calculation)) writeCalculationColumns_(sheet, columns, firstDataRow, rowCount);
  const count = rowCount === undefined ? sheet.getMaxRows() - firstDataRow + 1 : rowCount;
  if (count < 1) return;
  columns.forEach((column, index) => {
    if (!column.timeFrom) return;
    const formulas = Array.from({length: count}, (_, offset) => [timeFormula_(columns, column.timeFrom, firstDataRow + offset)]);
    sheet.getRange(firstDataRow, index + 1, count).setFormulas(formulas);
  });
}
