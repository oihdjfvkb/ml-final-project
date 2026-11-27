const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const properties = new Map(), sorts = [];
let created = 0, released = 0, triggers = [], values = [['2026-11-28','午餐',100]];
const ctx = vm.createContext({
  PropertiesService: {getScriptProperties: () => ({setProperty:(k,v)=>properties.set(k,v),getProperty:k=>properties.get(k)})},
  ScriptApp: {getProjectTriggers:()=>triggers,newTrigger:()=>({forSpreadsheet:()=>({onEdit:()=>({create:()=>{created++;triggers=[{getHandlerFunction:()=> 'sortTableOnEdit_', getTriggerSourceId:()=> 'book'}];}})})})},
  LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock:()=>released++})},
});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../Gemini雲端建表/功能模組/AutoSort.gs'),'utf8'),ctx);
const book={getId:()=> 'book'}, sheet={getSheetId:()=>1,getLastRow:()=>4,
  getRange:(...args)=>({getValues:()=>values,sort:rule=>sorts.push({args,rule})})};
const config={columns:[{id:'date'},{id:'item'},{id:'amount'}],autoSort:{column:'date',ascending:false,waitFor:['item','amount']}};
ctx.installAutoSort_(book,sheet,config);ctx.installAutoSort_(book,sheet,config);
assert.equal(created,1);
const event={source:book,range:{getSheet:()=>sheet,getRow:()=>2,getLastRow:()=>2,getColumn:()=>3}};
ctx.sortTableOnEdit_(event);
assert.equal(JSON.stringify(sorts[0]),JSON.stringify({args:[2,1,3,3],rule:{column:1,ascending:false}}));
values=[['2026-11-28','',100]];ctx.sortTableOnEdit_(event);assert.equal(sorts.length,1);
ctx.sortTableOnEdit_({...event,range:{...event.range,getLastRow:()=>1}});assert.equal(sorts.length,1);
assert.equal(released,2);
console.log('PASS: idempotent trigger, whole-row sort, direction, incomplete row and header skip');
