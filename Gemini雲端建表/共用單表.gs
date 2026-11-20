/** Shared Web App entry point. Deploy as the user accessing the web app. */
function doGet(event) {
  const {u, r, ticket} = (event && event.parameter) || {};
  if (!validSharedTask_(u, r, ticket)) {
    return HtmlService.createHtmlOutput('<p>請從試算表助手開啟已確認的任務。</p>');
  }
  const task = JSON.stringify({u, r, ticket});
  return HtmlService.createHtmlOutput(`
    <meta charset="utf-8">
    <h1>建立試算表</h1>
    <p id="status" role="status">正在建表，請勿關閉此頁。</p>
    <a id="result" target="_blank" rel="noopener" hidden>開啟總表</a>
    <button id="retry" hidden>重試</button>
    <script>
      const task = ${task};
      const status = document.getElementById('status');
      const retry = document.getElementById('retry');
      function build() {
        retry.hidden = true;
        status.textContent = '正在建表，請勿關閉此頁。';
        google.script.run.withSuccessHandler(result => {
          const link = document.getElementById('result');
          link.href = result.masterUrl;
          link.hidden = false;
          status.textContent = '已建表，可回到試算表助手查看使用說明。';
        }).withFailureHandler(error => {
          status.textContent = error.message;
          retry.hidden = false;
        }).buildSharedQuick(task.u, task.r, task.ticket);
      }
      retry.onclick = build;
      build();
    </script>`);
}

function validSharedTask_(userId, runId, ticket) {
  return [userId, runId].every(value => typeof value === 'string' && /^[A-Za-z0-9]{1,64}$/.test(value)) &&
    typeof ticket === 'string' && /^[A-Za-z0-9_-]{43}$/.test(ticket);
}

function sharedQuickRequest_(userId, runId, data) {
  const props = PropertiesService.getScriptProperties();
  const origin = props.getProperty('SHARED_QUICK_SITE');
  const key = props.getProperty('SHARED_QUICK_KEY');
  requireThat_(origin && /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i.test(origin) && key,
    '共用建表尚未完成網站設定。');
  const response = UrlFetchApp.fetch(origin + '/api/shared-quick/' + userId + '/' + runId, {
    method: 'post', contentType: 'application/json',
    headers: {'X-Shared-Build-Key': key, 'ngrok-skip-browser-warning': '1'},
    payload: JSON.stringify(data), muteHttpExceptions: true, followRedirects: false,
  });
  if (response.getResponseCode() === 403) throw new Error('請切換為原本登入網站的 Google 帳號。');
  requireThat_(response.getResponseCode() === 200, '目前無法連線到試算表助手，請稍後重試。');
  return JSON.parse(response.getContentText());
}

function buildSharedQuick(userId, runId, ticket) {
  requireThat_(validSharedTask_(userId, runId, ticket), '請從試算表助手開啟已確認的任務。');
  const email = email_(Session.getActiveUser().getEmail());
  requireThat_(email && email === email_(Session.getEffectiveUser().getEmail()),
    '請使用授權建表的 Google 帳號。');
  const data = {ticket, email};
  const lock = LockService.getUserLock();
  lock.waitLock(20000);
  try {
    const task = sharedQuickRequest_(userId, runId, {...data, action: 'load'});
    if (task.completion) return task.completion;
    const plan = validateConfig_(task.config);
    requireThat_(plan.config.mode === 'quick', '此入口僅支援建立單表。');
    const properties = PropertiesService.getUserProperties();
    const taskKey = 'quick:' + userId + ':' + runId;
    let id = properties.getProperty(taskKey);
    let book;
    if (!id) {
      book = findOrCreateGeneratedBook_('表格初始化 ' + runId + ' 總表');
      id = book.getId();
      properties.setProperty(taskKey, id);
    } else {
      book = SpreadsheetApp.openById(id);
    }
    if (!properties.getProperty(taskKey + ':ready')) {
      book.rename(plan.config.title);
      const sheet = book.getSheetByName('資料') || book.getSheets()[0].setName('資料');
      writeTable_(sheet, plan.config.columns, plan.rows, plan.config.mode);
      writeStatistics_(book, plan);
      SpreadsheetApp.flush();
      const guideKey = taskKey + ':guide';
      let guideId = properties.getProperty(guideKey);
      if (!guideId) {
        const pendingName = '建表說明 ' + runId;
        const pending = DriveApp.getFilesByName(pendingName);
        const guide = pending.hasNext() ? pending.next() : DriveApp.createFile(
          pendingName, book.getUrl() + '\n\n' + task.guideText, 'text/plain');
        requireThat_(!pending.hasNext() && guide.getOwner() &&
          email_(guide.getOwner().getEmail()) === email && guide.getMimeType() === 'text/plain' &&
          !guide.isTrashed(), '找不到唯一的使用說明檔。');
        guideId = guide.getId();
        properties.setProperty(guideKey, guideId);
      }
      DriveApp.getFileById(guideId).setName(plan.config.title + '_使用說明.txt');
      properties.setProperty(taskKey + ':ready', '1');
    }
    return sharedQuickRequest_(userId, runId, {...data, action: 'complete', sheetId: id}).completion;
  } finally {
    lock.releaseLock();
  }
}
