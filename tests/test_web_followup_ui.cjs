// Exercise the shipped page script without a browser, network, or AI service.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const template = fs.readFileSync(path.join(__dirname, '..', 'Gemini雲端建表', 'templates', 'index.html'), 'utf8');
const script = template.match(/<script>([\s\S]*?)<\/script>/)[1];
assert.match(template, /id="modeQuick" value="quick"/);
assert.match(template, /id="modeSync" value="sync"/);
assert.doesNotMatch(template, /name="mode"[^>]*value="submit"/);

class Element {
  constructor() {
    this.hidden = false; this.disabled = false; this.value = ''; this.checked = false;
    this.children = []; this.raw = ''; this.bounds = {top: 0, bottom: 0};
    this.parentElement = {clientHeight: 610};
    this.style = {setProperty: (name, value) => { this.style[name] = value; }};
    const classes = new Set();
    this.classList = {toggle: name => classes.delete(name) ? false : Boolean(classes.add(name))};
  }
  set textContent(value) { this.text = String(value); this.raw = this.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'); }
  get textContent() { return this.text || ''; }
  get innerHTML() { return this.raw; }
  set innerHTML(value) { this.raw = value; }
  appendChild(value) { this.children.push(value); }
  focus() { this.focused = true; }
  select() {}
  setAttribute(name, value) { this[name] = value; }
  getBoundingClientRect() { return this.bounds; }
  showModal() { this.open = true; }
  close() { this.open = false; }
}

function harness() {
  const nodes = new Map();
  const get = id => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
  get('mailEditBox').hidden = true;
  const calls = [];
  const confirms = [];
  const alerts = [];
  const timers = [];
  const state = {nextReply: null, nextRevision: null, nextTasks: [], nextName: '', accept: false};
  const context = vm.createContext({
    document: {getElementById: get, createElement: () => new Element()},
    window: {addEventListener() {}},
    URL,
    getComputedStyle: () => ({lineHeight: '21px', borderTopWidth: '1px', borderBottomWidth: '1px', rowGap: '10px'}),
    fetch: async (url, options) => {
      calls.push({url, body: options?.body ? JSON.parse(options.body) : undefined});
      const data = url.endsWith('/reply') ? state.nextReply :
        url.endsWith('/revise') ? state.nextRevision :
        url.endsWith('/rename') ? {title: state.nextName} : {tasks: state.nextTasks};
      assert.ok(data, `Unexpected request: ${url}`);
      return {ok: true, json: async () => data};
    },
    confirm: message => { confirms.push(message); return state.accept; },
    alert: message => alerts.push(message),
    setInterval: () => 1, clearInterval: () => {},
    setTimeout: callback => { timers.push(callback); return timers.length; },
  });
  vm.runInContext(script, context);
  context.showMessage = async (message, options = {}) => {
    if (options.confirm) { confirms.push(message); return state.accept; }
    alerts.push(message);
    return true;
  };
  return {get, calls, confirms, alerts, state, flushTimers: () => { while (timers.length) timers.shift()(); }, run: source => vm.runInContext(source, context)};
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
  const limited = harness();
  const limitedTask = {...draft, draft: {...draft.draft, unsupported:['不支援即時報價'], questions:['次要問題']}};
  limited.run(`renderState(${JSON.stringify(limitedTask)})`);
  assert.match(limited.get('decisionQuestion').textContent, /是否仍願意繼續建表/);
  assert.doesNotMatch(limited.get('decisionQuestion').textContent, /次要問題/);
  assert.equal(limited.get('btnPrepare').disabled, true);
  limited.state.nextReply = {...limitedTask, projectPaused:true};
  await limited.run("submitDecision('暫停此專案建表')");
  assert.match(limited.get('planArea').textContent, /此專案已暫停/);
  assert.equal(limited.get('decisionDialog').hidden, true);
  assert.equal(limited.get('promptInput').hidden, false);
  const decisions = harness();
  const inputDraft = {...draft, draft: {plan:'記帳', questions:['類別如何填寫？'], suggestions:['加入結餘'], reminders:['金額請填數字'], questionChoices:[{question:'類別如何填寫？', options:['下拉選單','自由輸入']}]}};
  decisions.run(`renderState(${JSON.stringify(inputDraft)})`);
  assert.equal(decisions.get('decisionDialog').hidden, false);
  assert.equal(decisions.get('promptInput').hidden, true);
  decisions.get('promptInput').value = '保留的草稿';
  decisions.run('toggleDecisions()');
  assert.equal(decisions.get('promptInput').hidden, false);
  assert.equal(decisions.get('decisionExpand').textContent, '＋');
  assert.equal(decisions.get('promptInput').value, '保留的草稿');
  decisions.get('decisionDialog').scrollTop = 120;
  decisions.run('toggleDecisions()');
  assert.equal(decisions.get('decisionDialog').scrollTop, 0);
  assert.equal(decisions.get('promptInput').hidden, true);
  decisions.get('promptInput').value = '';
  assert.match(decisions.get('chatLog').innerHTML, /類別如何填寫/);
  assert.match(decisions.get('chatLog').innerHTML, /金額請填數字/);
  decisions.state.nextReply = {...inputDraft, userTurns:['建立成績表','回答'], draft: {...inputDraft.draft, questions:[], suggestions:[]}};
  decisions.get('decisionDialog').scrollTop = 120;
  await decisions.run("submitDecision('下拉選單')");
  assert.equal(decisions.get('decisionDialog').scrollTop, 0);
  assert.equal(decisions.calls.filter(call => call.url.endsWith('/reply')).length, 0);
  assert.match(decisions.get('decisionQuestion').textContent, /加入結餘/);
  await decisions.run("submitDecision('不採用，維持目前方案')");
  assert.equal(decisions.get('decisionDialog').hidden, true);
  assert.equal(decisions.get('promptInput').hidden, false);
  decisions.run('openDecisions()');
  decisions.get('decisionDialog').scrollTop = 120;
  decisions.run('moveDecision(-1)');
  assert.equal(decisions.get('decisionDialog').scrollTop, 0);
  assert.match(decisions.get('decisionQuestion').textContent, /目前回答：下拉選單/);
  await decisions.run("submitDecision('自由輸入')");
  const sendingAnswers = decisions.run('replyTask()');
  assert.equal(decisions.get('decisionSendHint').hidden, true);
  await sendingAnswers;
  const sent = decisions.calls.find(call => call.url.endsWith('/reply')).body.message;
  assert.match(sent, /自由輸入/);
  assert.match(sent, /不採用/);
  assert.equal(decisions.get('decisionExpand').hidden, true);
  assert.equal(decisions.get('decisionDialog').hidden, true);
  const guideTest = harness();
  guideTest.run(`renderState(${JSON.stringify({...completed, completion: {...completed.completion,
    guideUrl: 'https://drive.google.com/file/d/test/view', guideText: '不應直接顯示的完整說明',
  }})})`);
  assert.match(guideTest.get('statusBox').innerHTML, /開啟使用說明/);
  assert.match(guideTest.get('statusBox').innerHTML, /class="completion-actions"/);
  assert.match(guideTest.get('statusBox').innerHTML, /class="btn btn-clay">開啟使用說明/);
  assert.doesNotMatch(guideTest.get('statusBox').innerHTML, /不應直接顯示的完整說明/);
  guideTest.run(`renderState(${JSON.stringify({...completed, completion: {...completed.completion,
    guideUrl: 'https://evil.invalid/file',
  }})})`);
  assert.doesNotMatch(guideTest.get('statusBox').innerHTML, /evil\.invalid/);
  const compose = harness();
  compose.run('renderState(null)');
  assert.equal(compose.get('modeSync').checked, true);
  assert.equal(compose.get('modeText').textContent, '分表填寫與回收');
  compose.run("selectMode('quick')");
  assert.equal(compose.get('modeQuick').checked, true);
  compose.run('newTask()');
  assert.equal(compose.get('modeSync').checked, true);
  const input = compose.get('promptInput');
  input.value = '正在撰寫需求';
  input.scrollHeight = 56;
  compose.run("resizePrompt(byId('promptInput'))");
  assert.equal(input.style.height, '79px');
  input.scrollHeight = 1000;
  compose.run("resizePrompt(byId('promptInput'))");
  assert.equal(input.style.height, '200px');
  compose.run("clearSentPrompt(byId('promptInput'), '先前已送出的需求')");
  assert.equal(input.value, '正在撰寫需求');
  compose.run("clearSentPrompt(byId('promptInput'), '正在撰寫需求')");
  assert.equal(input.style.height, '200px');
  assert.equal(input.value, '');
  compose.run("selectMode('sync')");
  assert.equal(compose.get('modeSync').checked, true);
  assert.equal(compose.get('modeText').textContent, '分表填寫與回收');
  compose.state.nextTasks = [{runId: 'original', title: '成績表'}];
  await compose.run('refreshTaskList()');
  compose.run(`renderState(${JSON.stringify({...draft, title: '成績表'})})`);
  const openTask = compose.get('taskList').children[0].children[0];
  assert.equal(openTask['aria-current'], 'true');
  assert.equal(compose.get('taskHeading').textContent, '成績表');
  compose.get('taskList').children[0].children[1].onclick();
  compose.get('taskNameInput').value = '期末成績';
  compose.state.nextName = '期末成績';
  await compose.run('saveTaskName({preventDefault() {}})');
  assert.equal(compose.get('taskHeading').textContent, '期末成績');
  assert.equal(openTask.textContent, '期末成績');
  compose.get('workspace').bounds.left = 0;
  compose.get('taskSidebar').bounds.right = 280;
  compose.run(`
    const grip = {
      setPointerCapture() { this.captured = true; },
      hasPointerCapture() { return this.captured; },
      releasePointerCapture() { this.captured = false; },
    };
    startSidebarDrag({button: 0, pointerId: 1, clientX: 280, currentTarget: grip});
    resizeSidebar({pointerId: 1, clientX: 375, currentTarget: grip});
  `);
  assert.equal(compose.get('workspace').style['--task-width'], '300px');
  compose.run('resizeSidebar({pointerId: 1, clientX: 100, currentTarget: grip})');
  assert.equal(compose.get('taskToggle')['aria-expanded'], 'false');
  compose.run('toggleTaskSidebar()');
  assert.equal(compose.get('taskToggle')['aria-expanded'], 'true');

  const feedback = harness();
  feedback.run(`renderState(${JSON.stringify({...completed, feedbackReminder: {required: true}})})`);
  assert.equal(feedback.get('feedbackDialog').open, true);
  assert.equal(feedback.get('feedbackClose').hidden, true);
  assert.equal(feedback.get('feedbackOptOut').hidden, true);
  feedback.run('cancelFeedbackReminder({preventDefault() {}})');
  await feedback.run('dismissFeedbackReminder()');
  assert.equal(feedback.get('feedbackDialog').open, false);
  assert.equal(feedback.calls.filter(call => call.url.endsWith('/feedback-reminder')).length, 0);
  feedback.run('renderState(currentTask)');
  assert.equal(feedback.get('feedbackDialog').open, true);
  await feedback.run('openFeedbackForm()');
  assert.equal(feedback.get('feedbackDialog').open, false);
  assert.deepEqual(feedback.calls.at(-1).body, {opened: true, disable: false});
  feedback.run('renderState(currentTask)');
  assert.equal(feedback.get('feedbackDialog').open, false);
  feedback.run(`renderState(${JSON.stringify({...completed, runId: 'third', feedbackReminder: {required: false}})})`);
  assert.equal(feedback.get('feedbackOptOut').hidden, false);
  feedback.get('feedbackDisable').checked = true;
  assert.equal(feedback.get('feedbackDisable').disabled, false);
  feedback.get('feedbackDisable').checked = false;
  await feedback.run('dismissFeedbackReminder()');
  assert.deepEqual(feedback.calls.at(-1).body, {opened: false, disable: false});
  assert.equal(feedback.get('feedbackDialog').open, false);
  const optOutFeedback = harness();
  optOutFeedback.run(`renderState(${JSON.stringify({...completed, runId: 'third', feedbackReminder: {required: false}})})`);
  optOutFeedback.get('feedbackDisable').checked = true;
  await optOutFeedback.run('dismissFeedbackReminder()');
  assert.deepEqual(optOutFeedback.calls.at(-1).body, {opened: false, disable: true});

  const h = harness();
  h.run(`renderState(${JSON.stringify({...draft, draft: {...draft.draft,
    questions: ['成績是否限制在 0 至 100？'],
    suggestions: ['<b>建議開啟定時同步</b>'],
  }})})`);
  assert.match(h.get('chatLog').innerHTML, /想請你確認的問題[\s\S]*成績是否限制在 0 至 100？/);
  assert.match(h.get('chatLog').innerHTML, /可選改善[\s\S]*&lt;b&gt;建議開啟定時同步&lt;\/b&gt;/);
  assert.equal(h.get('planArea').textContent, '成績表');
  h.run(`renderState(${JSON.stringify({...draft, draft: {...draft.draft,
    suggestions: [],
    reminders: ['請等候寄送結果再關閉頁面。'],
  }})})`);
  assert.doesNotMatch(h.get('chatLog').innerHTML, /可選改善/);
  assert.match(h.get('chatLog').innerHTML, /貼心提醒/);
  assert.match(h.get('chatLog').innerHTML, /請等候寄送結果/);
  h.run('renderState(null)');
  assert.equal(h.get('btnReply').disabled, false);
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
  assert.equal(h.get('modeSync').checked, true);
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
  assert.match(h.get('statusBox').innerHTML, /第 3 步：開啟 Google 建表頁/);
  assert.match(h.get('statusBox').innerHTML, /owner@example\.invalid/);
  assert.match(h.get('statusBox').innerHTML, /顯示不同帳號，請先切換到這個信箱/);
  assert.doesNotMatch(h.get('statusBox').innerHTML, /alert-warn/);
  assert.match(h.get('statusBox').innerHTML, /<details id="authorizationAccountHelp" data-run-id="original">/);
  assert.match(h.get('statusBox').innerHTML, /需要存取權/);
  assert.match(h.get('statusBox').innerHTML, /與原建表帳號一致，也會停止建表/);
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
  assert.match(h.get('chatLog').innerHTML, /<img src="\/brand\/logo\.png" alt="織格"><div>&lt;b&gt;操作說明&lt;\/b&gt;/);
  assert.doesNotMatch(h.get('chatLog').innerHTML, /AI 回覆：/);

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
  const owner = 'owner@example.test';
  let activeEmail = 'other@example.test';
  let effectiveEmail = owner;
  const server = vm.createContext({
    EXPECTED_WEB_CALLBACK: callback,
    EXPECTED_WEB_OWNER: owner,
    HtmlService: {createHtmlOutput: text => text},
    ScriptApp: {AuthMode: {FULL: 'FULL'}, requireAllScopes() {}},
    Session: {
      getActiveUser: () => ({getEmail: () => activeEmail}),
      getEffectiveUser: () => ({getEmail: () => effectiveEmail}),
    },
    email_: value => value.trim().toLowerCase(),
    withLock_: callback => callback(),
    requireThat_: (condition, message) => { if (!condition) throw new Error(message); },
  });
  vm.runInContext(source, server);
  const wrongAccount = vm.runInContext('doGet({})', server);
  assert.match(wrongAccount, /與原建表帳號一致，因此未執行建表/);
  assert.match(wrongAccount, /開啟原本的授權連結/);
  assert.throws(() => vm.runInContext('initializeFromWeb()', server), /與原建表帳號一致/);
  activeEmail = owner;
  effectiveEmail = 'other@example.test';
  assert.throws(() => vm.runInContext('initializeFromWeb()', server), /與原建表帳號一致/);
  effectiveEmail = owner;
  server.ScriptApp.requireAllScopes = () => { throw new Error('Missing required consent'); };
  assert.throws(() => vm.runInContext('doGet({})', server), /Missing required consent/);
  assert.throws(() => vm.runInContext('initializeFromWeb()', server), /Missing required consent/);
  server.ScriptApp.requireAllScopes = () => {};
  const html = vm.runInContext(`doGet({parameter:{localCallback:${JSON.stringify(callback)}}})`, server);
  assert.ok(!html.includes('回到本機建表視窗'));
  assert.ok(!html.includes('id="guideText"'));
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

