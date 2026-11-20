// Build a Sheets API spreadsheets.create body from the approved quick-mode settings.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const engine = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, 'Engine.gs'), 'utf8'), engine);
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const plan = engine.validateConfig_(input.config);
if (plan.config.mode !== 'quick') throw new Error('只接受建立單表模式');

function cell(value) {
  if (value === null || value === '') return {};
  const field = typeof value === 'number' ? 'numberValue' :
    typeof value === 'boolean' ? 'boolValue' : 'stringValue';
  return { userEnteredValue: { [field]: value } };
}

function textWidth(value) {
  return String(value ?? '').split(/\r?\n/).reduce((max, line) => {
    let pixels = 0;
    for (const character of line) {
      pixels += character.codePointAt(0) > 255 ? 16 : 8;
    }
    return Math.max(max, pixels);
  }, 0);
}

function gridSheet(title, rows, widths, rules = []) {
  const rowCount = Math.max(1000, rows.length);
  const columnCount = Math.max(26, widths.length);
  const grid = rows.map((values, rowIndex) => ({
    values: values.map(value => ({
      ...value,
      userEnteredFormat: rowIndex === 0
        ? { textFormat: { bold: true }, wrapStrategy: 'WRAP' }
        : { wrapStrategy: 'WRAP' },
    })),
  }));
  for (const { column, end, rule } of rules) {
    for (let index = 1; index < end; index++) {
      const row = grid[index] ??= { values: [] };
      while (row.values.length <= column) row.values.push({});
      row.values[column].dataValidation = rule;
    }
  }
  const data = [{ rowData: grid, columnMetadata: widths.map(pixelSize => ({ pixelSize })) }];
  return { properties: { title, gridProperties: { rowCount, columnCount, frozenRowCount: 1 } }, data };
}

const { columns } = plan.config;
const rows = [columns.map(column => cell(column.label)), ...plan.rows.map(row => row.map(cell))];
const widths = columns.map((column, index) => {
  if (column.options) {
    return Math.max(145, Math.min(640, 48 + Math.max(
      textWidth(column.label), ...column.options.map(textWidth),
    )));
  }
  return plan.rows.reduce((width, row) => Math.max(width, Math.min(320, 30 + textWidth(row[index]))),
    Math.max(145, Math.min(320, 48 + textWidth(column.label))));
});

const rules = columns.flatMap((column, index) => {
  if (column.options) {
    return [{
      column: index,
      end: column.dropdownRows === 'data' ? rows.length : Math.max(1000, rows.length),
      rule: {
        condition: { type: 'ONE_OF_LIST', values: column.options.map(userEnteredValue => ({ userEnteredValue })) },
        strict: true,
        showCustomUi: true,
      },
    }];
  }
  if (!column.integer) return [];
  const ref = engine.columnLetter_(index) + '2';
  const [min, max] = column.integer;
  const formula = '=OR(ISBLANK(' + ref + '),IF(ISNUMBER(' + ref + '),AND(' +
    ref + '=INT(' + ref + '),' + ref + '>=' + min + ',' + ref + '<=' + max + '),FALSE))';
  return [{
    column: index,
    end: Math.max(1000, rows.length),
    rule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: formula }] }, strict: true },
  }];
});

const sheets = [gridSheet('資料', rows, widths, rules)];
const statistics = engine.statisticsPlan_(plan);
if (statistics.length) {
  const header = ['項目', '分組', '結果'];
  const resultRows = [header.map(cell), ...statistics.map(([label, group, formula]) =>
    [cell(label), cell(group), { userEnteredValue: { formulaValue: formula } }])];
  const statsWidths = [145, 96, 120].map((minimum, index) => {
    const content = [header[index], ...statistics.map(row => index === 2 ? '尚無資料' : row[index])];
    return content.reduce((width, value) => Math.max(width, Math.min(480, textWidth(value) + 32)), minimum);
  });
  sheets.push(gridSheet('統計', resultRows, statsWidths));
}
process.stdout.write(JSON.stringify({
  properties: { title: input.title, timeZone: 'Asia/Taipei' },
  sheets,
}));
