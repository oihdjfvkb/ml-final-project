// Exercise the shipped page script without a browser, network, or AI service.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const template = fs.readFileSync(path.join(__dirname, '..', 'Gemini雲端建表', 'templates', 'index.html'), 'utf8');
const script = template.match(/<script>([\s\S]*?)<\/script>/)[1];
assert.match(template, /<option value="quick">單表建置<\/option>/);
assert.match(template, /<option value="sync">分表填寫與回收<\/option>/);
assert.doesNotMatch(template, /<option value="submit">/);

class Element {
  constructor() { this.hidden = false; this.disabled = false; this.value = ''; this.checked = false; this.children = []; this.raw = ''; }
  set textContent(value) { this.text = String(value); this.raw = this.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'); }
  get textContent() { return this.text || ''; }
  get innerHTML() { return this.raw; }
  set innerHTML(value) { this.raw = value; }
  appendChild(value) { this.children.push(value); }
  focus() { this.focused = true; }
}

function harness() {
  const nodes = new Map();
  const get = id => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
  get('mailEditBox').hidden = true;
  const calls = [];
  const confirms = [];
  const alerts = [];
  const state = {nextReply: null, nextRevision: null, accept: false};
  const context = vm.createContext({
    document: {getElementById: get, createElement: () => new Element()},
    fetch: async (url, options) => {
      calls.push({url, body: options?.body ? JSON.parse(options.body) : undefined});
      const data = url.endsWith('/reply') ? state.nextReply : url.endsWith('/revise') ? state.nextRevision : {tasks: []};
      assert.ok(data, `Unexpected request: ${url}`);
      return {ok: true, json: async () => data};
    },
    confirm: message => { confirms.push(message); return state.accept; },
    alert: message => alerts.push(message),
    setInterval: () => 1, clearInterval: () => {},
  });
  vm.runInContext(script, context);
  return {get, calls, confirms, alerts, state, run: source => vm.runInContext(source, context)};
}

const draft = {
  runId: 'original', mode: 'sync', userTurns: ['建立成績表'],
  draft: {plan: '成績表', questions: []}, invitationReview: '成績填寫邀請', invitationConfirmed: true,
  canRevise: true, canReply: true, canCreateRevision: false, progress: {status: 'draft'},
};
const completed = {
  ...draft, canRevise: false, canReply: true, canCreateRevision: true,
  progress: {status: 'completed'}, completion: {masterUrl: 'https://docs.google.com/spreadsheets/d/test/edit'},
  postBuildChat: [],
};

async function main() {
  const h = harness();
  h.run('renderState(null)');
  assert.equal(h.get('btnReply').disabled, true);
  assert.equal(h.get('btnRevise').hidden, true);
  h.run(`renderState(${JSON.stringify(draft)})`);
  assert.equal(h.get('btnReply').disabled, false);
  h.run(`renderState(${JSON.stringify({...draft, draft: {...draft.draft, accessWindows: {
    edit: {start: '2026-12-01T09:00+08:00'}, submit: {end: '2026-12-04T17:00+08:00'},
  }}})})`);
  assert.match(h.get('planArea').textContent, /填寫時間：2026-12-01T09:00\+08:00 至 不限截止/);
  assert.match(h.get('planArea').textContent, /自行送出時間：不限開始 至 2026-12-04T17:00\+08:00/);
  for (const [minutes, expected] of [[0, /未選用/], [10, /每 10 分鐘/]]) {
    h.run(`renderState(${JSON.stringify({...draft, draft: {...draft.draft, syncMinutes: minutes}})})`);
    assert.match(h.get('planArea').textContent, expected);
  }
  h.run(`renderState(${JSON.stringify({...draft, mode: 'submit'})})`);
  assert.equal(h.get('modeSelect').value, 'sync');
  h.run(`renderState(${JSON.stringify({...draft, invitationConfirmed: false})})`);
  assert.equal(h.get('btnPrepare').disabled, true);
  assert.equal(h.get('btnConfirmMail').hidden, false);
  h.run('openMailEdit()');
  h.get('mailEditInput').value = '修改邀請信';
  const single = {...draft, mode: 'quick', requestedMode: 'sync', invitationConfirmed: false};
  h.run(`renderState(${JSON.stringify(single)})`);
  assert.match(h.get('planArea').textContent, /採用「單表建置」/);
  assert.equal(h.get('invitationBox').hidden, true);
  assert.equal(h.get('btnConfirmMail').hidden, true);
  assert.equal(h.get('mailEditBox').hidden, true);
  assert.equal(h.get('mailEditInput').value, '');
  assert.equal(h.get('btnPrepare').disabled, false);
  h.run(`renderState(${JSON.stringify({...single, reviewId: 'single-review', reviewText: '單表設定'})})`);
  assert.equal(h.get('reviewMailLabel').hidden, true);
  assert.equal(h.get('reviewMailHint').hidden, true);
  assert.equal(h.get('btnDeploy').disabled, true);
  h.get('reviewedInput').checked = true;
  h.run('updateActions()');
  assert.equal(h.get('btnDeploy').disabled, false);
  for (const status of ['running', 'awaiting_auth']) {
    h.run(`renderState(${JSON.stringify({...draft, canRevise: false, canReply: false, progress: {status}})})`);
    assert.equal(h.get('btnReply').disabled, true);
    assert.equal(h.get('btnRevise').hidden, true);
  }
  h.get('buildAccount').textContent = 'owner@example.invalid';
  const authorization = {...draft, progress: {
    status: 'awaiting_auth', message: '請前往 Google 授權。', launchUrl: 'https://script.google.com/macros/s/test/exec',
  }};
  h.run(`renderState(${JSON.stringify(authorization)})`);
  assert.match(h.get('statusBox').innerHTML, /第二次 Google 授權/);
  assert.match(h.get('statusBox').innerHTML, /owner@example\.invalid/);
  assert.match(h.get('statusBox').innerHTML, /顯示不同帳號，請先切換到這個信箱/);
  assert.doesNotMatch(h.get('statusBox').innerHTML, /alert-warn/);
  assert.match(h.get('statusBox').innerHTML, /<details id="authorizationAccountHelp" data-run-id="original">/);
  assert.match(h.get('statusBox').innerHTML, /需要存取權/);
  assert.match(h.get('statusBox').innerHTML, /和網站的建表帳號不同/);
  assert.match(h.get('statusBox').innerHTML, /無痕視窗/);
  const accountHelp = h.get('authorizationAccountHelp');
  accountHelp.open = true;
  accountHelp.dataset = {runId: 'original'};
  h.run(`renderState(${JSON.stringify(authorization)})`);
  assert.match(h.get('statusBox').innerHTML, /data-run-id="original" open>/);
  h.run(`renderState(${JSON.stringify(completed)})`);
  assert.equal(h.get('btnReply').disabled, false);
  assert.equal(h.get('btnRevise').hidden, false);
  assert.equal(h.get('postBuildHint').hidden, false);
  assert.equal(h.get('reviewBox').hidden, true);
  h.run('setLoading(true)');
  assert.equal(h.get('btnReply').disabled, true);
  assert.equal(h.get('btnRevise').disabled, true);
  h.run('setLoading(false)');

  h.get('promptInput').value = '如何同步？';
  h.state.nextReply = {...completed, postBuildChat: [{user: '如何同步？', answer: '<b>操作說明</b>', revisionRequested: false}]};
  await h.run('replyTask()');
  assert.equal(h.calls.filter(c => c.url.endsWith('/reply')).length, 1);
  assert.equal(h.calls.filter(c => c.url.endsWith('/revise')).length, 0);
  assert.equal(h.get('promptInput').value, '');
  assert.ok(h.get('chatLog').innerHTML.includes('&lt;b&gt;操作說明&lt;/b&gt;'));

  h.get('promptInput').value = '新增備註欄';
  h.state.nextReply = {...completed, postBuildChat: [{user: '新增備註欄', answer: '可規劃新版。', revisionRequested: true}]};
  await h.run('replyTask()');
  assert.equal(h.confirms.length, 1);
  assert.equal(h.calls.filter(c => c.url.endsWith('/revise')).length, 0, 'Declining revision must keep the old task');
  assert.equal(h.run('currentRunId'), 'original');

  h.state.accept = true;
  h.state.nextRevision = {...draft, runId: 'revision', userTurns: [...draft.userTurns, '新增備註欄']};
  h.get('promptInput').value = '新增備註欄';
  await h.run('reviseTask()');
  const revisionCalls = h.calls.filter(c => c.url.endsWith('/revise'));
  assert.equal(revisionCalls.length, 1);
  assert.equal(revisionCalls[0].url, '/api/tasks/original/revise');
  assert.deepEqual(revisionCalls[0].body, {message: '新增備註欄'});
  assert.equal(h.run('currentRunId'), 'revision');
  assert.equal(h.get('btnRevise').hidden, true);
  assert.equal(h.get('btnReply').disabled, false);

  const automatic = harness();
  automatic.run(`renderState(${JSON.stringify(completed)})`);
  automatic.state.accept = true;
  automatic.state.nextReply = h.state.nextReply;
  automatic.state.nextRevision = h.state.nextRevision;
  automatic.get('promptInput').value = '新增備註欄';
  await automatic.run('replyTask()');
  assert.equal(automatic.confirms.length, 1);
  assert.equal(automatic.run('currentRunId'), 'revision');

  const source = fs.readFileSync(path.join(__dirname, '..', 'Gemini雲端建表', 'Web初始化.gs'), 'utf8');
  const callback = 'https://test.invalid/api/callback/a/b/secret';
  const server = vm.createContext({EXPECTED_WEB_CALLBACK: callback, HtmlService: {createHtmlOutput: text => text}});
  vm.runInContext(source, server);
  vm.runInContext('isWebOwner_ = () => false', server);
  const wrongAccount = vm.runInContext('doGet({})', server);
  assert.match(wrongAccount, /瀏覽器可能選用了其他 Google 帳號/);
  assert.match(wrongAccount, /開啟原本的授權連結/);
  vm.runInContext('isWebOwner_ = () => true', server);
  const html = vm.runInContext(`doGet({parameter:{localCallback:${JSON.stringify(callback)}}})`, server);
  assert.ok(!html.includes('回到本機建表視窗'));
  const runner = {
    withSuccessHandler(handler) { this.success = handler; return this; },
    withFailureHandler(handler) { return this; },
    initializeFromWeb() { this.success({done: true, count: 1, runId: 'original', masterUrl: completed.completion.masterUrl, guideText: '使用說明', guideName: '說明', guideUrl: 'https://docs.google.com/'}); },
  };
  // The test page receives a failed completion notification, with no external request.
  const pageNodes = new Map();
  const getPageNode = id => { if (!pageNodes.has(id)) pageNodes.set(id, new Element()); return pageNodes.get(id); };
  const pageContext = vm.createContext({document: {getElementById: getPageNode}, google: {script: {run: runner}}, fetch: async () => ({ok: false}), setInterval: () => 1, clearInterval: () => {}, setTimeout});
  vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], pageContext);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(getPageNode('status').textContent.includes('無法通知網站'));
  assert.ok(!getPageNode('status').textContent.includes('請回本機'));
  getPageNode('revise').onclick();
  assert.equal(getPageNode('revisionHint').hidden, false);
  console.log('PASS: draft/running/authorization/completed states, post-build question, escaped answer, declined revision, explicit revision, confirmed revision suggestion, Apps Script completion page');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
