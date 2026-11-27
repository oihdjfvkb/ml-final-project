const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '../Gemini雲端建表/功能模組');
const ctx = vm.createContext({});
for (const file of ['Engine.gs', 'Time.gs']) vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),ctx);
const columns = [{id:'period',label:'時段',options:['上午','下午']},
  {id:'hour',label:'時',integer:[1,12]}, {id:'minute',label:'分',integer:[0,59]},
  {id:'time',label:'時間',timeFrom:{hour:'hour',minute:'minute',period:'period',periodOffsets:{上午:0,下午:12}}}];
const config={mode:'quick',title:'時間測試',columns,rows:[]};
assert.doesNotThrow(()=>ctx.validateConfig_(config));
const formula=ctx.timeFormula_(columns,columns[3].timeFrom,9);
assert.match(formula,/MOD\(B9,12\)\+SWITCH\(A9,"上午",0,"下午",12,NA\(\)\)/);
assert.match(formula,/C9>59/);
assert.match(formula,/B9<1/);
const twentyFour=ctx.timeFormula_(columns,{hour:'hour'},2);
assert.match(twentyFour,/B2>23/);
assert.match(twentyFour,/TIME\(B2,0,0\)/);
const writes=[];
ctx.writeTimeColumns_({getMaxRows:()=>10,getRange:(...range)=>({setFormulas: formulas=>writes.push({range,formulas})})},columns,9);
assert.equal(JSON.stringify(writes[0].range),JSON.stringify([9,4,2]));
assert.equal(writes[0].formulas[0][0],formula);
assert.throws(()=>ctx.validateConfig_({...config,columns:[...columns.slice(0,3),{...columns[3],timeFrom:{hour:'missing'}}]}));
assert.throws(()=>ctx.validateConfig_({...config,rows:[['上午',9,30,'09:30']]}));
console.log('PASS: 12/24 hour formula, minute limits, optional minute, row offsets and invalid references');
const splitColumns = [{id:'owner',label:'負責人'}, {id:'key',label:'編號'}, ...columns, {id:'status',label:'狀態'}];
const split = {mode:'submit', title:'分表時間', columns:splitColumns,
  rows:[['a@example.com','1','','','','','未送出']],
  workflow:{assigneeColumn:'owner',statusColumn:'status',keys:['key'],editColumns:['period','hour','minute'],required:['hour'],allowAssigneeSubmit:true,allowOwnerSubmit:true}};
assert.doesNotThrow(()=>ctx.validateConfig_(split));
assert.throws(()=>ctx.validateConfig_({...split,workflow:{...split.workflow,editColumns:['hour','time']}}));
const splitWrites=[];
ctx.writeTimeColumns_({getMaxRows:()=>1000,getRange:(...range)=>({setFormulas: formulas=>splitWrites.push({range,formulas})})},splitColumns,2,1);
assert.deepEqual(Array.from(splitWrites[0].range),[2,6,1]);
vm.runInContext(fs.readFileSync(path.join(root,'Google.gs'),'utf8'),ctx);
const expected=ctx.timeFormula_(splitColumns,splitColumns[5].timeFrom,2);
const makeTab=(f)=>({rows:1,sheet:{getRange:(row)=>row===1 ? {getValues:()=>[splitColumns.map(c=>c.label)]} : {getFormulas:()=>[['','','','','',f,'']],getValues:()=>[['a@example.com','1','上午',9,30,'09:30','未送出']]}}});
assert.doesNotThrow(()=>ctx.readGroup_(split,[makeTab(expected)]));
assert.throws(()=>ctx.readGroup_(split,[makeTab('=1')]));
assert.throws(()=>ctx.readGroup_(split,[makeTab('')]));
console.log('PASS: split mode bounded formulas, protected computed column and formula verification');
