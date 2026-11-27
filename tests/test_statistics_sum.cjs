const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../Gemini雲端建表/功能模組/Engine.gs'), 'utf8'), ctx);
function formulas(statistics) {
  return ctx.statisticsPlan_({config: {statistics}, byId: new Map([['kind', 0], ['amount', 1]]), rows: [['收入', 100.5], ['支出', 20], ['收入', 30]]});
}
assert.equal(formulas([{label:'總額', type:'sum', column:'amount', filters:[]}])[0][2], "=SUM('資料'!B2:B)");
const filtered = formulas([{label:'收入', type:'sum', column:'amount', filters:[{column:'kind', equals:'收入'}]}]);
assert.equal(filtered[0][2], '=SUMIFS(\'資料\'!B2:B,\'資料\'!A2:A,"=收入")');
const grouped = formulas([{label:'分類金額', type:'sum', column:'amount', groupBy:'kind', filters:[]}]);
assert.equal(grouped.length, 2);
assert.equal(grouped[1][1], '支出');
assert.equal(grouped[1][2], '=SUMIFS(\'資料\'!B2:B,\'資料\'!A2:A,"=支出")');
assert.equal(formulas([{label:'平均', type:'average', column:'amount', filters:[]}])[0][2], '=IFERROR(AVERAGE(\'資料\'!B2:B),"尚無資料")');
console.log('PASS: sum, filtered sum, grouped sum, existing average');
const net = formulas([
  {label:'收入', type:'sum', column:'amount', filters:[{column:'kind', equals:'收入'}]},
  {label:'支出', type:'sum', column:'amount', filters:[{column:'kind', equals:'支出'}]},
  {label:'結餘', type:'difference', minuend:'收入', subtrahend:'支出', filters:[]},
]);
assert.equal(net[2][2], '=C2-C3');
assert.throws(() => formulas([{label:'結餘', type:'difference', minuend:'不存在', subtrahend:'不存在', filters:[]}]));
console.log('PASS: net balance references and missing source rejection');
const emptyLedger = ctx.statisticsPlan_({
  config: {
    columns: [{id:'payment', options:['現金', '信用卡']}, {id:'amount'}],
    statistics: [{label:'支付工具加總', type:'sum', column:'amount', groupBy:'payment', filters:[]}],
  },
  byId: new Map([['payment', 0], ['amount', 1]]),
  rows: [],
});
assert.equal(emptyLedger.length, 2);
assert.equal(emptyLedger[0][1], '現金');
const writes = [];
const sheet = {
  getMaxColumns: () => 26, getMaxRows: () => 100,
  getRange: (row, column) => ({
    setValues(values) { writes.push({row, column, values}); return this; },
    setFormulas(values) { writes.push({row, column, formulas: values}); return this; },
    setFontWeight() { return this; }, setBackground() { return this; }, setWrap() { return this; },
  }),
  setFrozenRows() {}, setColumnWidth() {},
};
ctx.SpreadsheetApp = {newDataValidation: () => ({setAllowInvalid() { return this; }})};
vm.runInContext(fs.readFileSync(path.join(__dirname, '../Gemini雲端建表/功能模組/Google.gs'), 'utf8'), ctx);
const sameSheetPlan = {
  config: {mode:'quick', statisticsPlacement:'top', columns:[{id:'kind',label:'類別'},{id:'amount',label:'金額'}],
    statistics:[
      {label:'收入',type:'sum',column:'amount',filters:[{column:'kind',equals:'收入'}]},
      {label:'支出',type:'sum',column:'amount',filters:[{column:'kind',equals:'支出'}]},
      {label:'結餘',type:'difference',minuend:'收入',subtrahend:'支出',filters:[]},
    ]},
  rows: [['收入', 150], ['支出', 50]],
  byId: new Map([['kind',0],['amount',1]]),
};
ctx.writeMasterTable_({insertSheet() { throw new Error('Unexpected statistics tab'); }}, sheet, sameSheetPlan);
assert.equal(writes.find(write => write.values?.[0]?.[0] === '類別').row, 6);
assert.equal(writes.find(write => write.values?.[0]?.[0] === '收入' && write.values[0][1] === 150).row, 7);
const topFormulas = writes.find(write => write.formulas);
assert.equal(topFormulas.row, 2);
assert.match(topFormulas.formulas[0][0], /B7:B.*A7:A/);
assert.equal(topFormulas.formulas[2][0], '=C2-C3');
assert.equal(emptyLedger[1][2], '=SUMIFS(\'資料\'!B2:B,\'資料\'!A2:A,"=信用卡")');
