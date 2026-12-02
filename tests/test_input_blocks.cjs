const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const properties = new Map();
const columns = [
  {id: 'hour', label: '小時', integer: [0, 23]},
  {id: 'item', label: '項目', options: ['報到']},
  {id: 'time', label: '時間', timeFrom: {hour: 'hour'}},
];
const block = {label: '新增紀錄', fields: ['item', 'hour'], required: ['item'], action: 'append', inputRow: 3, width: 3};
const rows = new Map([[3, ['報到', 9, true]], [8, ['', '', '']], [9, ['', '', '']]]);
const formulaRows = new Map([[8, ['', '', '=FORMULA()']], [9, ['', '', '=FORMULA()']]]);
let writes = 0;
let validations = 0;
let failAfterWrite = false;
class NativeValidation {}
const sheet = {
  getSheetId: () => 1,
  getLastRow: () => 9,
  getMaxRows: () => 10,
  getRange(row, column, height) {
    return {
      getValues: () => Array.from({length: height}, (_, i) => [...(rows.get(row + i) || ['', '', ''])]),
      getFormulas: () => [formulaRows.get(row) || ['', '', '']],
      setValues([values]) {
        if (row >= 8) {
          writes++;
          assert.match(values[2], /TIME\(A8,0,0\)/);
          rows.set(row, [values[0], values[1], '09:00']);
        } else rows.set(row, Array.from(values));
      },
      setValue: value => rows.set(row, [value]),
      setDataValidation(rule) {
        assert.ok(rule instanceof NativeValidation, 'native range requires a native validation rule');
        validations++;
      },
    };
  },
};
const context = vm.createContext({
  PropertiesService: {getScriptProperties: () => ({
    getProperty: key => properties.get(key),
    setProperty: (key, value) => properties.set(key, value),
    deleteProperty: key => properties.delete(key),
  })},
  LockService: {getScriptLock: () => ({waitLock() {}, releaseLock() {}})},
  readAutoSort_: () => null,
  FileScopedSheets_: {
    newDataValidation() { throw new Error('unexpected Sheets API validation on an edit event'); },
    flush() { throw new Error('unexpected Sheets API flush on an edit event'); },
  },
  SpreadsheetApp: {
    newDataValidation() {
      return {
        setAllowInvalid() { return this; },
        requireFormulaSatisfied() { return this; },
        requireValueInList() { return this; },
        build() { return new NativeValidation(); },
      };
    },
    flush() {
      if (failAfterWrite) {
        failAfterWrite = false;
        throw new Error('模擬寫入後中斷');
      }
    },
  },
  Utilities: {
    newBlob: value => ({getBytes: () => Buffer.from(value)}),
    DigestAlgorithm: {SHA_256: 'sha256'},
    computeDigest: (algorithm, value) => crypto.createHash(algorithm).update(value).digest(),
    base64Encode: value => value.toString('base64'),
  },
});
const root = path.join(__dirname, '../Gemini雲端建表/功能模組');
for (const file of ['Engine.gs', 'Time.gs', 'Google.gs', 'InputBlocks.gs']) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  vm.runInContext(source.replaceAll('SpreadsheetApp.', 'FileScopedSheets_.'), context);
}
const {inputRow, width, ...setting} = block;
assert.doesNotThrow(() => context.validateConfig_({
  mode: 'quick', title: '測試', columns, rows: [], inputBlocks: [setting],
}));
assert.throws(() => context.inputBlockRecord_(columns, block, ['', 9]), /請填寫/);
assert.throws(() => context.inputBlockRecord_(columns, block, ['報到', 25]), /整數超出/);
properties.set('inputBlocks:book', JSON.stringify({sheetId: 1, firstDataRow: 8, columns, blocks: [block]}));
const event = {
  source: {getId: () => 'book'},
  value: 'TRUE',
  range: {
    getNumRows: () => 1, getNumColumns: () => 1, getSheet: () => sheet,
    getRow: () => 3, getColumn: () => 3,
    getValue: () => rows.get(3)[2], getFormula: () => '',
    setValue: value => { rows.get(3)[2] = value; },
  },
};
failAfterWrite = true;
context.submitInputBlockOnEdit_(event);
assert.deepEqual(rows.get(3), ['報到', 9, false]);
assert.match(rows.get(4)[0], /模擬寫入後中斷/);
assert.equal(writes, 1);
rows.get(3)[2] = true;
context.submitInputBlockOnEdit_(event);
context.submitInputBlockOnEdit_(event);
assert.deepEqual(rows.get(8), [9, '報到', '09:00']);
assert.deepEqual(rows.get(3), ['', '', false]);
assert.equal(writes, 1);
assert.equal(validations, 2);
assert.equal(properties.has('inputPending:book'), false);
console.log('PASS: input order, required fields, formula rows, interrupted submission and duplicate edit events');
