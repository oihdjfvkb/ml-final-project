/** Safe same-row calculations; configuration never contains executable formula text. */
function calculationFormula_(columns, spec, row) {
  const values = spec.args.map(arg => arg.column ? columnLetter_(columns.findIndex(c => c.id === arg.column)) + row :
    typeof arg.value === 'string' ? '"' + arg.value.replace(/"/g, '""') + '"' :
    typeof arg.value === 'boolean' ? (arg.value ? 'TRUE' : 'FALSE') : String(arg.value));
  const binary = {add: '+', subtract: '-', multiply: '*', divide: '/', percent: '/', eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<='};
  let expression;
  if (binary[spec.op]) expression = '(' + values.join(binary[spec.op]) + ')';
  else if (spec.op === 'if') expression = 'IF(' + values.join(',') + ')';
  else expression = ({abs:'ABS', round:'ROUND', min:'MIN', max:'MAX', and:'AND', or:'OR', not:'NOT'}[spec.op]) + '(' + values.join(',') + ')';
  const missing = spec.args.filter(a => a.column).map(a => columnLetter_(columns.findIndex(c => c.id === a.column)) + row + '=""');
  if (missing.length) expression = 'IF(OR(' + missing.join(',') + '),"",' + expression + ')';
  return '=IFERROR(' + expression + ',' + (spec.onError === 'zero' ? '0' : '""') + ')';
}

function writeCalculationColumns_(sheet, columns, firstDataRow, rowCount) {
  const count = rowCount === undefined ? sheet.getMaxRows() - firstDataRow + 1 : rowCount;
  if (count < 1) return;
  columns.forEach((column, index) => {
    if (!column.calculation) return;
    const range = sheet.getRange(firstDataRow, index + 1, count);
    range.setFormulas(Array.from({length: count}, (_, i) => [calculationFormula_(columns, column.calculation, firstDataRow + i)]));
    if (column.calculation.op === 'percent') range.setNumberFormat('0.00%');
  });
}
