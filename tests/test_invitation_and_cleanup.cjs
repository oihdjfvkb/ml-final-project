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
      workflow: {assigneeColumn: 'email', editColumns: ['score'], statusColumn: 'status', submissionActor: 'assignee', invitation: {subject: '{{欄位:教授}}成績填寫通知', body: '請填寫：{{分表連結}}'}},
    },
  };
  const group = {fileId: 'child-id', assignee: recipient, delivery: 'none'};
  props.set('prototype:job:' + jobId, JSON.stringify(job));
  props.set('prototype:group:' + jobId + ':0', JSON.stringify(group));
  context.masterContext_ = () => ({rows: job.config.rows});
  return {context, props, files, sent, deletedTriggers, job, group, setActive: value => { active = value; }};
}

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
console.log('PASS: clean invitation subject, preserved internal IDs, duplicate-send guard, ID-based cleanup after renaming, unrelated files preserved, account/owner/type/ID-list checks, task-specific trigger cleanup');
