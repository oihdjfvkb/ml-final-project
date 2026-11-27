const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '../Gemini雲端建表/功能模組');
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(root, 'Engine.gs'), 'utf8'), ctx);
const base = {mode:'quick', title:'記帳', columns:[{id:'day', label:'日期', date:true}], rows:[], statistics:[]};
assert.doesNotThrow(() => ctx.validateConfig_(base));
assert.throws(() => ctx.validateConfig_({...base, rows:[['2026-11-28']]}));
assert.throws(() => ctx.validateConfig_({...base, columns:[{id:'day',label:'日期',date:true,integer:[1,3]}]}));
const calls = [];
const chain = {setAllowInvalid: () => chain, requireDate: () => { calls.push('requireDate'); return chain; }, build: () => 'dateRule'};
ctx.SpreadsheetApp = {newDataValidation: () => chain};
vm.runInContext(fs.readFileSync(path.join(root, 'Google.gs'), 'utf8'), ctx);
const range = {setValues: () => range, setFontWeight: () => range, setBackground: () => range, setWrap: () => range,
  setNumberFormat: format => {calls.push(format); return range;}, setDataValidation: rule => {calls.push(rule); return range;}};
const sheet = {getMaxColumns: () => 26, getMaxRows: () => 20, getRange: () => range,
  setFrozenRows: () => {}, setColumnWidth: () => {}};
ctx.writeTable_(sheet, base.columns, [], 'quick');
assert.deepEqual(calls, ['requireDate', 'yyyy-mm-dd', 'dateRule']);
console.log('PASS: date configuration and validation setup');
