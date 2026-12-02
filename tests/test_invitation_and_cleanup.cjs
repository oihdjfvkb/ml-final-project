// Runs the real mail composition and cleanup code against in-memory Google services.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const appDir = path.join(__dirname, '..', 'Gemini雲端建表');
const owner = 'owner@example.invalid';
const recipient = 'professor@example.invalid';
const jobId = 'test-job-6e7b97ba5bcb40bba0f7bbce9f66877f';

function harness() {
  const props = new Map([
    ['PROTOTYPE_ADMIN_EMAIL', owner], ['revision:ready-job', jobId], ['revision:guide-id', 'guide-id'],
    ['prototype:assignee-submission-job', jobId],
    ['prototype:sync:current', JSON.stringify({id: 'current', jobId})],
    ['prototype:sync:other', JSON.stringify({id: 'other', jobId: 'another-job'})],
  ]);
  const propertyService = {
    getProperty: key => props.get(key) ?? null,
    setProperty: (key, value) => { props.set(key, value); return propertyService; },
    deleteProperty: key => props.delete(key),
    getProperties: () => Object.fromEntries(props),
  };
  const files = new Map();
  for (const [id, type] of [['master-id', 'application/vnd.google-apps.spreadsheet'], ['child-id', 'application/vnd.google-apps.spreadsheet'], ['guide-id', 'text/plain'], ['unrelated-id', 'application/vnd.google-apps.spreadsheet']]) {
    files.set(id, {
      id, type, name: '相同的檔名', owner, trashed: false, content: '',
      getId() { return this.id; }, getName() { return this.name; }, getUrl() { return 'https://docs.google.com/' + this.id; },
      getMimeType() { return this.type; }, getOwner() { return {getEmail: () => this.owner}; },
      isTrashed() { return this.trashed; }, setTrashed(value) { this.trashed = value; },
      addEditor(email) { this.editor = email; },
      getBlob() { return {getDataAsString: () => this.content}; },
      setContent(value) { this.content = value; },
    });
  }
  const sent = [], deletedTriggers = new Set();
  const triggers = [['current', 'scheduledSync_'], ['other', 'scheduledSync_'], ['submit', 'processAssigneeSubmissions_'], ['unrelated', 'unrelatedHandler']]
    .map(([id, handler]) => ({getUniqueId: () => id, getHandlerFunction: () => handler}));
  let active = owner;
  const context = vm.createContext({
    PropertiesService: {getScriptProperties: () => propertyService},
    Session: {getActiveUser: () => ({getEmail: () => active}), getEffectiveUser: () => ({getEmail: () => owner})},
    LockService: {getScriptLock: () => ({waitLock() {}, releaseLock() {}})},
    DriveApp: {getFileById: id => { assert.ok(files.has(id)); return files.get(id); }, getFilesByName: () => { throw Error('Cleanup must not search by name'); }},
    ScriptApp: {getService: () => ({getUrl: () => 'https://script.google.com/macros/s/test/exec'}), getProjectTriggers: () => triggers.filter(t => !deletedTriggers.has(t.getUniqueId())), deleteTrigger: t => deletedTriggers.add(t.getUniqueId())},
    Utilities: {newBlob: value => ({getBytes: () => Buffer.from(value)})},
    MailApp: {sendEmail: (...args) => sent.push(args)},
    EXPECTED_WEB_OWNER: owner, BUILD_REVISION: {fileTitle: '成績登記表'}, console,
  });
  for (const relative of ['功能模組/Engine.gs', '功能模組/Google.gs', 'Web初始化.gs']) {
    vm.runInContext(fs.readFileSync(path.join(appDir, relative), 'utf8'), context);
  }
  const job = {
    owner, status: 'ready', masterId: 'master-id', count: 1,
    config: {title: '成績登記表', mode: 'sync',
      columns: [{id: 'professor', label: '教授'}, {id: 'email', label: '信箱'}, {id: 'score', label: '成績'}, {id: 'status', label: '狀態'}],
      rows: [['陳教授', recipient, null, null]],
      workflow: {assigneeColumn: 'email', editColumns: ['score'], statusColumn: 'status', allowAssigneeSubmit: true, allowOwnerSubmit: true, minutes: 10, invitation: {subject: '{{欄位:教授}}成績填寫通知', body: '請填寫：{{分表連結}}'}},
    },
  };
  const group = {fileId: 'child-id', assignee: recipient, delivery: 'none'};
  props.set('prototype:job:' + jobId, JSON.stringify(job));
  props.set('prototype:group:' + jobId + ':0', JSON.stringify(group));
  context.masterContext_ = () => ({rows: job.config.rows});
  return {context, props, files, sent, deletedTriggers, job, group, setActive: value => { active = value; }};
}

// Exercise the real guide generator across independently selectable workflows.
const guide = harness();
guide.job.config.workflow.allowOwnerSubmit = false;
const existingGuide = guide.files.get('guide-id');
existingGuide.name = '成績登記表_使用說明.txt';
existingGuide.content = '既有說明及已寄送的邀請紀錄';
function usageGuide(count = 1) {
  guide.job.count = count;
  guide.props.set('prototype:job:' + jobId, JSON.stringify(guide.job));
  return guide.context.buildUsageGuide_({jobId, count, masterUrl: 'https://docs.google.com/master'});
}
let usage = usageGuide();
assert.ok(usage.baseGuideText.indexOf('【承辦人】先寄出填寫邀請') < usage.baseGuideText.indexOf('【填寫者】開啟分表並填寫'));
assert.ok(usage.baseGuideText.indexOf('【填寫者】開啟分表並填寫') < usage.baseGuideText.indexOf('【承辦人】查看回收結果'));
assert.match(usage.baseGuideText, /退回補正/);
assert.match(usage.baseGuideText, /每 10 分鐘/);
assert.doesNotMatch(usage.baseGuideText, /需要代送時/);
assert.equal(usage.guideText, existingGuide.content, 'Existing invitation audit records must remain untouched');
guide.job.config.workflow.allowAssigneeSubmit = false;
guide.job.config.workflow.allowOwnerSubmit = true;
delete guide.job.config.workflow.minutes;
usage = usageGuide();
assert.match(usage.baseGuideText, /這份表由承辦人確認送出/);
assert.match(usage.baseGuideText, /需要代送時/);
assert.doesNotMatch(usage.baseGuideText, /退回補正|每 10 分鐘|本次已選用定時同步/);
guide.job.config.workflow.allowOwnerSubmit = false;
assert.match(usageGuide().baseGuideText, /沒有啟用正式送出/);
guide.job.config.statistics = [{id: 'count'}];
usage = usageGuide(0);
assert.match(usage.baseGuideText, /這次建立的是單表/);
assert.match(usage.baseGuideText, /查看統計/);
assert.doesNotMatch(usage.baseGuideText, /寄送邀請|【填寫者】|退回補正|定時同步/);
assert.equal(existingGuide.content, '既有說明及已寄送的邀請紀錄');

const mail = harness();
const childLink = mail.context.masterInvitationSheetUrl_('child-id');
const message = mail.context.invitationMessage_(jobId, mail.job, mail.group, true, childLink);
assert.equal(message.subject, '成績登記表｜陳教授成績填寫通知');
assert.ok(!message.subject.includes(jobId));
assert.ok(message.body.includes(childLink));
assert.ok(message.body.includes('送出'));
mail.context.sendInvitation_(jobId, 0, true, message);
assert.equal(mail.sent.length, 1);
assert.equal(mail.sent[0][1], message.subject);
assert.equal(JSON.parse(mail.props.get('prototype:group:' + jobId + ':0')).delivery, 'sent');
assert.throws(() => mail.context.sendInvitation_(jobId, 0, true, message), /已處理邀請/);
assert.equal(mail.sent.length, 1, 'Removing the subject ID must not allow duplicate sending');
assert.ok(mail.props.has('prototype:job:' + jobId));

const submission = harness();
const {context, job, props} = submission;
job.config.workflow.allowAssigneeSubmit = true;
job.config.workflow.allowOwnerSubmit = false;
props.set('prototype:job:' + jobId, JSON.stringify(job));
assert.throws(() => context.manageFromMaster('submit', jobId, 0), /不允許承辦人代送/);
assert.equal(context.masterActionContext_('invite', jobId, 0).group.assignee, recipient);
assert.equal(context.masterActionContext_('schedule', jobId).job.masterId, 'master-id');
assert.equal(context.assigneeCanSubmit_(job.config.workflow), true);
const renderedRows = [];
const managementSheet = {
  getMaxRows: () => 100,
  getRange: () => ({setRichTextValues: rows => renderedRows.push(...rows)}),
  setFrozenRows() {},
};
context.sizeTextColumns_ = () => {};
context.SpreadsheetApp = {
  openById: () => ({getSheetByName: () => managementSheet}),
  newRichTextValue: () => ({
    setText(text) { this.text = text; return this; },
    setLinkUrl(url) { this.url = url; return this; },
    build() { return {text: this.text, url: this.url}; },
  }),
  flush() {},
};
context.writeMasterActions_(jobId);
assert.equal(renderedRows[1][2].text, '');
assert.equal(renderedRows[1][2].url, undefined);
assert.match(renderedRows[1][1].url, /action=invite/);
assert.match(renderedRows[1][3].url, /action=return/);
assert.match(renderedRows[1][4].url, /action=protection/);
assert.ok(renderedRows.some(row => row[1].url?.includes('action=schedule')));
delete job.config.workflow.minutes;
props.set('prototype:job:' + jobId, JSON.stringify(job));
props.delete('prototype:master-actions:corrections:' + jobId);
renderedRows.length = 0;
context.writeMasterActions_(jobId);
assert.ok(!renderedRows.some(row => row[1].url?.includes('action=schedule')));
assert.throws(() => context.masterActionContext_('schedule', jobId), /未選用定時同步/);
assert.throws(() => context.installSyncSchedule(jobId), /未選用定時同步/);
job.config.workflow.allowAssigneeSubmit = false;
props.set('prototype:job:' + jobId, JSON.stringify(job));
assert.equal(context.assigneeCanSubmit_(job.config.workflow), false);
assert.throws(() => context.manageFromMaster('submit', jobId, 0), /不允許承辦人代送/);
assert.throws(() => context.manageFromMaster('return', jobId, 0), /未啟用填寫者自行送出/);
assert.doesNotMatch(
  context.invitationMessage_(jobId, job, submission.group, true, childLink).body,
  /勾選送出|承辦人在總表確認送出/,
);
const legacySubmission = harness();
assert.equal(legacySubmission.context.masterActionContext_('submit', jobId, 0).group.assignee, recipient);
assert.equal(legacySubmission.context.assigneeCanSubmit_(legacySubmission.job.config.workflow), true);

const gradeConfig = {
  ...legacySubmission.job.config,
  columns: [...legacySubmission.job.config.columns, {id: 'student', label: '學號'}],
  rows: [['陳教授', recipient, null, null, 'S01'], ['林教授', recipient, null, null, 'S02']],
  workflow: {...legacySubmission.job.config.workflow, keys: ['student'], required: ['score'], minutes: 10},
  statistics: [
    {label: '已送出', type: 'count', groupBy: 'professor', filters: [{column: 'status', equals: '已送出'}]},
    {label: '未送出', type: 'count', groupBy: 'professor', filters: [{column: 'status', equals: '未送出'}]},
  ],
};
const gradePlan = legacySubmission.context.validateConfig_(gradeConfig);
const {minutes: _, ...submissionOnly} = gradeConfig.workflow;
const unifiedWithoutSync = legacySubmission.context.validateConfig_({...gradeConfig, workflow: submissionOnly});
const legacyWithoutSync = legacySubmission.context.validateConfig_({...gradeConfig, mode: 'submit', workflow: submissionOnly});
const toJson = JSON.stringify;
assert.equal(toJson(unifiedWithoutSync.rows), toJson(legacyWithoutSync.rows));
assert.equal(toJson(legacySubmission.context.statisticsPlan_(unifiedWithoutSync)), toJson(legacySubmission.context.statisticsPlan_(legacyWithoutSync)));
assert.equal(legacySubmission.context.hasScheduledSync_(gradeConfig), true);
assert.equal(legacySubmission.context.hasScheduledSync_(unifiedWithoutSync.config), false);
assert.ok(gradePlan.rows.every(row => row[3] === '未送出'));
const gradeStatistics = legacySubmission.context.statisticsPlan_(gradePlan);
assert.equal(gradeStatistics.length, 4);
assert.equal(gradeStatistics[0][2], `=COUNTIFS('資料'!D2:D,"=已送出",'資料'!A2:A,"=陳教授")`);
assert.equal(gradeStatistics[3][2], `=COUNTIFS('資料'!D2:D,"=未送出",'資料'!A2:A,"=林教授")`);

const correction = harness();
const groupKey = 'prototype:group:' + jobId + ':0';
const correctionJob = {...correction.job, config: {
  ...gradeConfig,
  columns: [...gradeConfig.columns, {id: 'note', label: '評語'}],
  workflow: {...gradeConfig.workflow, editColumns: ['score', 'note']},
}};
correction.props.set('prototype:job:' + jobId, JSON.stringify(correctionJob));
correction.props.set(groupKey, JSON.stringify({
  ...correction.group, status: 'complete', delivery: 'sent', assigneeReceipt: true
}));
const correctionState = () => JSON.parse(correction.props.get(groupKey));
const masterRows = [
  ['陳教授', recipient, 80, '已送出', 'S01', '原評語'],
  ['林教授', recipient, 90, '已送出', 'S02', null],
  ['另一教授', 'other@example.invalid', 100, '已送出', 'S03', null],
];
const childData = [masterRows[0].slice(), masterRows[1].slice()];
const sheetEdits = new Map(), extraProtections = [];
let checked = true, status = '', failReopen = false;
function mockTab(id, name) {
  return {
    getSheetId: () => id,
    getName: () => name,
    getProtections: () => extraProtections.filter(item => item.sheetId === id),
    getRange(row, column, height, width) {
      const notation = typeof row === 'string' ? row : [row, column, height, width].join(',');
      const range = {
        getA1Notation: () => notation,
        isChecked: () => checked,
        uncheck: () => { checked = false; },
        setValue: value => { status = value; },
        setValues: values => { if (id === 11 || id === 22) values.forEach((v, i) => { childData[(id === 11 ? 0 : 1) + i][column - 1] = v[0]; }); },
        protect: () => {
          let label;
          const protection = {
            sheetId: id,
            getDescription: () => label,
            setDescription: value => { label = value; return protection; },
            getRange: () => range,
            remove: () => extraProtections.splice(extraProtections.indexOf(protection), 1),
          };
          extraProtections.push(protection);
          return protection;
        },
      };
      return range;
    },
  };
}
const dataTabs = [{sheet: mockTab(11, '大學部'), rows: 1}, {sheet: mockTab(22, '研究所'), rows: 1}];
const submitTab = mockTab(33, '送出');
Object.assign(correction.context, {
  groupSheets_: () => dataTabs,
  readGroup_: () => childData,
  masterContext_: () => ({
    rows: masterRows,
    sheet: {getRange: (row, column) => ({setValue: value => { masterRows[row - 2][column - 1] = value; }})},
  }),
  privateSheetProtection_: (sheet, _, ranges) => {
    if (failReopen && sheet.getSheetId() === 11) {
      failReopen = false;
      throw Error('中斷於解鎖');
    }
    sheetEdits.set(sheet.getSheetId(), Array.from(ranges, range => range.getA1Notation()));
  },
  restrictProtection_: () => {},
  SpreadsheetApp: {
    flush() {},
    ProtectionType: {RANGE: 'RANGE'},
    openById: () => ({getSheetByName: () => submitTab}),
  },
  HtmlService: {createHtmlOutput: html => html},
});
correction.context.writeChildSubmissionStatus_(dataTabs, 3, '已送出');
assert.deepEqual(childData.map(row => row[3]), ['已送出', '已送出']);
const returnPage = correction.context.masterActionPage_({action: 'return', job: jobId, group: '0'});
assert.match(returnPage, /同一分頁，可填多格/);
assert.match(returnPage, /大學部/);
new vm.Script(returnPage.match(/<script>([\s\S]*)<\/script>/)[1]);
const returnToCell = {version: 0, scope: 'cell', sheetId: 11, cells: 'c2、F2, C2\nf2', reason: '=請修正第一筆'};
assert.throws(() => correction.context.manageFromMaster('return', jobId, 0, {...returnToCell, cells: 'C2、E2'}), /原本可填寫/);
correction.setActive(recipient);
assert.throws(() => correction.context.manageFromMaster('return', jobId, 0, returnToCell));
correction.setActive(owner);
failReopen = true;
assert.throws(() => correction.context.manageFromMaster('return', jobId, 0, returnToCell), /中斷於解鎖/);
assert.equal(correctionState().status, 'returning');
correction.context.processAssigneeGroup_(jobId, correctionJob, 0);
assert.match(correction.context.manageFromMaster('return', jobId, 0, {...returnToCell, reason: '重試時不覆寫'}), /已退回/);
assert.equal(correctionState().status, 'open');
assert.equal(correctionState().assigneeReceipt, undefined);
assert.equal(checked, false);
assert.match(status, /大學部.*C2、F2/);
assert.match(status, /=請修正第一筆/);
assert.deepEqual(sheetEdits.get(11), ['C2', 'F2']);
assert.deepEqual(sheetEdits.get(22), []);
assert.deepEqual(sheetEdits.get(33), ['A2']);
assert.deepEqual(masterRows.map(row => row.slice(2, 4)), [[80, '未送出'], [90, '未送出'], [100, '已送出']]);
assert.deepEqual(childData.map(row => row[3]), ['未送出', '未送出']);
assert.match(correction.context.manageFromMaster('return', jobId, 0, {...returnToCell, sheetId: 22}), /維持原設定/);
assert.deepEqual(sheetEdits.get(22), []);

const changeLock = selection => correction.context.manageFromMaster('protection', jobId, 0, {version: 0, ...selection});
assert.throws(() => changeLock({...returnToCell, cells: 'C2、B2', operation: 'lock'}), /原本可填寫/);
assert.equal(extraProtections.length, 0);
changeLock({...returnToCell, operation: 'lock'});
changeLock({...returnToCell, operation: 'lock'});
changeLock({scope: 'sheet', sheetId: 11, operation: 'lock'});
assert.equal(extraProtections.length, 3);
changeLock({...returnToCell, cells: 'C2', operation: 'unlock'});
assert.equal(extraProtections.length, 2);
changeLock({...returnToCell, operation: 'unlock'});
assert.equal(extraProtections.length, 1);
changeLock({scope: 'sheet', sheetId: 11, operation: 'unlock'});
assert.equal(extraProtections.length, 0);
assert.throws(() => changeLock({...returnToCell, cells: 'B2', operation: 'unlock'}), /原本可填寫/);

childData[0][2] = 95;
childData[0][5] = '補正完成';
checked = true;
correction.context.processAssigneeGroup_(jobId, correctionJob, 0);
assert.equal(correctionState().status, 'complete');
assert.equal(correctionState().submissionVersion, 1);
assert.equal(correctionState().assigneeReceipt, true);
assert.deepEqual(masterRows.map(row => row.slice(2, 4)), [[95, '已送出'], [90, '已送出'], [100, '已送出']]);
assert.equal(masterRows[0][5], '補正完成');
assert.deepEqual(sheetEdits.get(11), []);
assert.deepEqual(sheetEdits.get(33), []);
assert.throws(() => correction.context.manageFromMaster('return', jobId, 0, returnToCell), /版本已更新/);
assert.match(correction.context.manageFromMaster('return', jobId, 0, {version: 1, scope: 'sheet', sheetId: 22}), /已退回/);
assert.deepEqual(sheetEdits.get(11), []);
assert.deepEqual(sheetEdits.get(22), ['2,3,1,', '2,6,1,']);

const flow = correctionJob.config.workflow;
const start = '2026-12-01T09:00+08:00';
const end = '2026-12-04T17:00+08:00';
flow.accessWindows = {edit: {start, end}, submit: {end}};
correction.props.set('prototype:job:' + jobId, JSON.stringify(correctionJob));
let now = Date.parse(start) - 1;
correction.context.Date = class extends Date { static now() { return now; } };
const tick = () => correction.context.processAssigneeSubmissions_();
tick();
assert.deepEqual(sheetEdits.get(22), []);
now = Date.parse(start);
tick();
assert.deepEqual(sheetEdits.get(22), ['2,3,1,', '2,6,1,']);
assert.deepEqual(sheetEdits.get(11), [], 'time window preserves correction scope');
changeLock({version: 1, scope: 'cell', sheetId: 22, cells: 'C2', operation: 'lock'});
now = Date.parse(end);
checked = true;
tick();
assert.deepEqual(sheetEdits.get(22), []);
assert.deepEqual(sheetEdits.get(33), []);
assert.equal(checked, false);
assert.equal(correctionState().status, 'open');
assert.match(status, /截止/);
const accessPage = correction.context.masterActionPage_({action: 'access', job: jobId, group: '0'});
assert.match(accessPage, /重新開放填寫/);
assert.match(accessPage, /重新開放自行送出/);
new vm.Script(accessPage.match(/<script>([\s\S]*)<\/script>/)[1]);
const setAccess = (action, override, window) => correction.context.setGroupAccess(jobId, 0, 1, action, override, window);
correction.setActive(recipient);
assert.throws(() => setAccess('submit', 'open'), /承辦人/);
correction.setActive(owner);
assert.throws(() => setAccess('edit', 'auto', {start: end, end: start}), /早於/);
setAccess('submit', 'open');
assert.deepEqual(sheetEdits.get(33), ['A2']);
assert.deepEqual(sheetEdits.get(22), []);
setAccess('edit', 'auto', {end: '2026-12-04T18:00+08:00'});
assert.deepEqual(sheetEdits.get(22), ['2,3,1,', '2,6,1,']);
assert.equal(extraProtections.length, 1, 'reopening does not remove separately protected ranges');
setAccess('edit', 'auto', null);
assert.deepEqual(sheetEdits.get(22), []);
setAccess('submit', 'closed');
assert.deepEqual(sheetEdits.get(33), []);
checked = true;
correction.context.processAssigneeGroup_(jobId, correctionJob, 0);
assert.equal(checked, false);
assert.equal(correctionState().status, 'open');
setAccess('submit', 'open');
checked = true;
tick();
assert.equal(correctionState().status, 'complete');
assert.throws(() => setAccess('edit', 'open'), /分表狀態已變更/);

const cleanup = harness();
const preview = cleanup.context.previewRevisionCleanup();
assert.equal(JSON.stringify(preview.ids), JSON.stringify(['master-id', 'child-id', 'guide-id']));
for (const file of cleanup.files.values()) file.name = '使用者已改名';
assert.equal(cleanup.context.trashRevisionFiles(preview.ids), 3);
for (const id of ['master-id', 'child-id', 'guide-id']) assert.equal(cleanup.files.get(id).trashed, true);
assert.equal(cleanup.files.get('unrelated-id').trashed, false);
assert.deepEqual([...cleanup.deletedTriggers].sort(), ['current', 'submit']);
assert.ok(cleanup.props.has('prototype:sync:other'));

for (const [name, mutate] of [
  ['wrong account', h => h.setActive('another@example.invalid')],
  ['wrong owner', h => { h.files.get('child-id').owner = 'another@example.invalid'; }],
  ['wrong type', h => { h.files.get('guide-id').type = 'application/pdf'; }],
  ['duplicate ID', h => { h.props.set('prototype:group:' + jobId + ':0', JSON.stringify({...h.group, fileId: 'master-id'})); }],
  ['missing guide ID', h => h.props.delete('revision:guide-id')],
  ['stored ID changed after preview', h => { h.props.set('prototype:group:' + jobId + ':0', JSON.stringify({...h.group, fileId: 'unrelated-id'})); }],
]) {
  const h = harness();
  const confirmed = h.context.previewRevisionCleanup().ids;
  mutate(h);
  assert.throws(() => h.context.trashRevisionFiles(confirmed), undefined, name);
  assert.ok([...h.files.values()].every(file => !file.trashed), name);
  assert.equal(h.deletedTriggers.size, 0, name);
  assert.ok(!h.props.has('revision:retired'), name);
}
const tampered = harness();
assert.throws(() => tampered.context.trashRevisionFiles(['master-id', 'unrelated-id', 'guide-id']), /清單已變更/);
assert.ok([...tampered.files.values()].every(file => !file.trashed));
console.log('PASS: invitation, scoped locks, interrupted correction, resubmission, and ID-based cleanup');
