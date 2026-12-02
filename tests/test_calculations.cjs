const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ctx = vm.createContext({});
for (const name of ['Engine.gs','Calculations.gs','Time.gs','Google.gs']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../Gemini雲端建表/功能模組', name),'utf8'),ctx);
}
const columns = [{id:'qty',label:'數量'},{id:'price',label:'單價'},
  {id:'amount',label:'金額',calculation:{op:'multiply',args:[{column:'qty'},{column:'price'}]}},
  {id:'ratio',label:'比例',calculation:{op:'percent',args:[{column:'amount'},{value:100}],onError:'zero'}}];
const config = {mode:'quick',title:'運算',columns,rows:[]};
assert.doesNotThrow(()=>ctx.validateConfig_(config));
assert.equal(ctx.calculationFormula_(columns,columns[2].calculation,7),'=IFERROR(IF(OR(A7="",B7=""),"",(A7*B7)),"")');
assert.equal(ctx.calculationFormula_(columns,columns[3].calculation,7),'=IFERROR(IF(OR(C7=""),"",(C7/100)),0)');
assert.throws(()=>ctx.validateConfig_({...config,columns:[...columns.slice(0,2),{...columns[2],calculation:{op:'add',args:[{column:'ratio'},{value:1}]}}]}));
assert.throws(()=>ctx.validateConfig_({...config,rows:[[2,3,6,'']]}));
assert.throws(()=>ctx.validateConfig_({...config,columns:[{id:'bad',label:'錯誤',calculation:{op:'IMPORTXML',args:[{value:'url'}]}}]}));
assert.equal(ctx.calculationFormula_(columns,{op:'if',args:[{value:true},{value:'a"b'},{value:0}]},2),'=IFERROR(IF(TRUE,"a""b",0),"")');
const writes=[],formats=[];
ctx.writeTimeColumns_({getMaxRows:()=>10,getRange:(...range)=>({setFormulas:f=>writes.push({range,f}),setNumberFormat:f=>formats.push(f)})},columns,9);
assert.equal(writes.length,2); assert.equal(writes[0].f.length,2); assert.deepEqual(formats,['0.00%']);
const split={...config,mode:'submit',columns:[{id:'owner',label:'負責人'},...columns,{id:'status',label:'狀態'}],rows:[['a@example.com',2,3,'','','未送出']],workflow:{assigneeColumn:'owner',statusColumn:'status',keys:['owner'],editColumns:['price'],required:[],allowAssigneeSubmit:true,allowOwnerSubmit:true}};
assert.doesNotThrow(()=>ctx.validateConfig_(split));
assert.throws(()=>ctx.validateConfig_({...split,workflow:{...split.workflow,editColumns:['amount']}}));
const formula=ctx.calculationFormula_(split.columns,columns[2].calculation,2);
const ratio=ctx.calculationFormula_(split.columns,columns[3].calculation,2);
const tab=f=>({rows:1,sheet:{getRange:r=>r===1 ? {getValues:()=>[split.columns.map(c=>c.label)]} : {getFormulas:()=>[['','','',f,ratio,'']],getValues:()=>[['a@example.com',2,3,6,.06,'未送出']]}}});
assert.doesNotThrow(()=>ctx.readGroup_(split,[tab(formula)]));
assert.throws(()=>ctx.readGroup_(split,[tab('=999')]));
console.log('PASS: chained formulas, percent format, blank/error guards, injection/cycle rejection and split formula integrity');
