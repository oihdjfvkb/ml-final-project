function doGet(event) {
  if (!isWebOwner_()) return HtmlService.createHtmlOutput('<p>請使用承辦人帳號開啟。</p>');
  const params = (event && event.parameter) || {};
  if (params.action === 'revisionCleanup') return revisionCleanupPage_();
  if (params.action) return masterActionPage_(params);
  const callback = String(params.localCallback || '');
  const callbackJson = JSON.stringify(/^http:\/\/127\.0\.0\.1:\d{1,5}\/[A-Za-z0-9_-]{32,100}$/.test(callback) ? callback : '')
    .replace(/</g, '\\u003c');
  return HtmlService.createHtmlOutput(`
    <meta charset="utf-8">
    <h1>建立試算表</h1>
    <p id="status" role="status">正在建立表格…</p>
    <progress id="progress" aria-label="初始化進度"></progress>
    <p id="waiting">請勿關閉此頁面。已等待 0 秒。</p>
    <a id="master" target="_blank" rel="noopener" hidden>開啟總表</a>
    <section id="completed" hidden>
      <p>請先不要關閉此頁和本機視窗。開啟總表，確認欄位、分表及操作是否符合需求。</p>
      <button id="revise">重新修改</button>
      <p id="revisionHint" hidden>回到本機建表視窗，輸入還想調整的內容，再點「重新修改」繼續原本的討論。</p>
      <h2>使用說明</h2>
      <pre id="guideText" style="white-space:pre-wrap"></pre>
      <p>我也在你的 Google Drive 放了一份文字檔：</p>
      <a id="guideFile" target="_blank" rel="noopener"></a>
      <p id="oldFiles" hidden>你選擇清理上一版。核對新版及舊檔清單後，即可將舊檔移到垃圾桶。
        <a id="oldCleanup" target="_blank" rel="noopener">查看舊檔並選擇</a>
      </p>
    </section>
    <button id="retry" hidden>重試建表</button>
    <script>
      const localCallback = ${callbackJson};
      const status = document.getElementById('status');
      const retry = document.getElementById('retry');
      const progress = document.getElementById('progress');
      const waiting = document.getElementById('waiting');
      let timer;
      document.getElementById('revise').onclick = () => {
        document.getElementById('revisionHint').hidden = false;
      };
      function showWaiting() {
        const start = Date.now();
        progress.hidden = waiting.hidden = false;
        function update() {
          waiting.textContent = '請勿關閉此頁面。已等待 ' + Math.floor((Date.now() - start) / 1000) + ' 秒。';
        }
        update();
        timer = setInterval(update, 1000);
      }
      function stopWaiting() {
        clearInterval(timer);
        progress.hidden = waiting.hidden = true;
      }
      function run() {
        retry.hidden = true;
        google.script.run.withSuccessHandler(result => {
          if (!result.done) {
            if (result.totalGroups > 0) {
              progress.max = result.totalGroups;
              progress.value = result.nextGroup;
            }
            status.textContent = (result.masterReady ? '總表已建立。' : '正在建立總表。') +
              ' 分表已完成 ' + result.nextGroup + '／' + result.totalGroups + '，正在接續…';
            setTimeout(run, 1000);
            return;
          }
          stopWaiting();
          status.textContent = '初始化完成，已建立總表及 ' + result.count + ' 份分表。' +
            (result.count ? ' 請到總表的「管理」分頁寄送邀請或確認送出。' : '');
          const master = document.getElementById('master');
          master.href = result.masterUrl;
          master.hidden = false;
          document.getElementById('guideText').textContent = result.guideText;
          const guide = document.getElementById('guideFile');
          guide.href = result.guideUrl;
          guide.textContent = result.guideName;
          if (result.parentCleanupUrl) {
            document.getElementById('oldCleanup').href = result.parentCleanupUrl;
            document.getElementById('oldFiles').hidden = false;
          }
          document.getElementById('completed').hidden = false;
          if (localCallback) {
            fetch(localCallback, {
              method: 'POST',
              headers: {'Content-Type': 'text/plain'},
              body: JSON.stringify({runId: result.runId, done: result.done, count: result.count,
                                    masterUrl: result.masterUrl, guideText: result.baseGuideText || result.guideText})
            }).then(response => {
              if (!response.ok) throw new Error('本機未接受完成通知');
            }).catch(() => {
              status.textContent += ' 無法通知本機入口；請回本機再按「確認方案並開始建表」。';
            });
          }
        }).withFailureHandler(error => {
          stopWaiting();
          status.textContent = '建表中斷：' + error.message;
          retry.hidden = false;
        }).initializeFromWeb();
      }
      function start() {
        status.textContent = '正在建立試算表…';
        showWaiting();
        run();
      }
      retry.onclick = start;
      start();
    </script>`);
}

function isWebOwner_() {
  const actor = email_(Session.getActiveUser().getEmail());
  return Boolean(actor && actor === EXPECTED_WEB_OWNER &&
    actor === email_(Session.getEffectiveUser().getEmail()));
}

function initializeFromWeb() {
  withLock_(() => {
    requireThat_(isWebOwner_(), '請使用建立專案的 Google 帳號授權');
    const properties = properties_();
    requireThat_(!properties.getProperty('revision:retired'), '這版表格已停用，請開啟新版');
    const owner = email_(properties.getProperty(PROTOTYPE_ADMIN));
    requireThat_(!owner || owner === EXPECTED_WEB_OWNER, '登入帳號與承辦人不符');
    if (!owner) properties.setProperty(PROTOTYPE_ADMIN, EXPECTED_WEB_OWNER);
  });
  const result = createGeneratedSpreadsheet();
  if (result.done) return withLock_(() => {
    requireThat_(!properties_().getProperty('revision:retired'), '這版表格已停用，請開啟新版');
    applyBuildFileNames_(result.jobId);
    if (result.count) {
      prepareAssigneeSubmission_(result.jobId);
      writeMasterActions_(result.jobId);
    }
    return {...result, ...buildUsageGuide_(result), totalGroups: result.count, runId: BUILD_REVISION.runId};
  });
  const totalGroups = result.done ? result.count : loadJson_(jobKey_(result.jobId)).count;
  return {...result, totalGroups};
}

function applyBuildFileNames_(jobId) {
  const title = BUILD_REVISION.fileTitle;
  const store = properties_();
  if (!title || store.getProperty('revision:file-names-ready') === jobId) return;
  const job = readyJob_(jobId);
  DriveApp.getFileById(job.masterId).setName(title);
  for (let index = 0; index < job.count; index++) {
    const group = loadJson_(groupKey_(jobId, index));
    DriveApp.getFileById(group.fileId).setName(title + '－分表 ' + (index + 1));
  }
  store.setProperty('revision:file-names-ready', jobId);
}

function buildUsageGuide_(result) {
  const job = readyJob_(result.jobId);
  const store = properties_();
  const title = BUILD_REVISION.fileTitle || job.config.title;
  const guideName = title + '_使用說明.txt';
  const instructions = [title + ' 使用說明', '總表：' + result.masterUrl, '請先核對資料和欄位是否符合需求。'];
  if (result.count) {
    instructions.push('承辦人：到總表「管理」分頁確認寄送邀請。填寫者開啟自己的分表後填寫開放的欄位。');
    instructions.push('在編輯欄核對或修改主旨及完整內文後，點「已預覽或修改直接送出」即可寄信並分享分表。寄出後，本檔會補列收件者、實際主旨及完整信件內容。');
    instructions.push(job.config.workflow.submissionActor === 'assignee'
      ? '填寫者：到分表「送出」分頁勾選，等狀態顯示已回寫並鎖定。承辦人也可代送。'
      : '填寫者完成後通知承辦人。承辦人到總表「管理」點「送出並回寫」，確認後鎖定分表。');
    if (job.config.mode === 'sync') instructions.push('如需定時回寫暫存資料，由承辦人到「管理」啟用同步。正式送出另行確認。');
  }
  if ((job.config.statistics || []).length) instructions.push('統計結果在總表的「統計」分頁。');
  instructions.push('若要調整，請回本機建表視窗點「重新修改」，沿用對話另建新版。已填資料不會自動搬到新版。');
  const guideText = instructions.join('\n\n');
  let id = store.getProperty('revision:guide-id');
  if (!id) {
    const pendingName = '建表說明 ' + result.jobId;
    const pending = DriveApp.getFilesByName(pendingName);
    const file = pending.hasNext() ? pending.next() : DriveApp.createFile(pendingName, guideText, 'text/plain');
    requireThat_(!pending.hasNext() && file.getOwner() && email_(file.getOwner().getEmail()) === job.owner &&
      file.getMimeType() === 'text/plain' && !file.isTrashed(), '找不到唯一的使用說明檔');
    id = file.getId();
    store.setProperty('revision:guide-id', id);
  }
  const guide = DriveApp.getFileById(id);
  if (guide.getName() !== guideName) guide.setName(guideName);
  store.setProperty('revision:ready-job', result.jobId);
  const savedGuideText = guide.getBlob().getDataAsString('UTF-8');
  return {guideName, guideText: savedGuideText, baseGuideText: guideText, guideUrl: guide.getUrl(),
    isRevision: Boolean(BUILD_REVISION.parentId),
    parentCleanupUrl: BUILD_REVISION.parentUrl ? BUILD_REVISION.parentUrl + '?action=revisionCleanup' : ''};
}

function invitationGuideFile_() {
  const id = properties_().getProperty('revision:guide-id');
  requireThat_(id, '找不到使用說明，請先完成初始化');
  const file = DriveApp.getFileById(id);
  requireThat_(!file.isTrashed() && file.getMimeType() === 'text/plain' &&
    file.getOwner() && email_(file.getOwner().getEmail()) === admin_(false),
    '承辦人無法更新這份使用說明');
  return file;
}

function recordInvitation_(index, recipient, message) {
  const guide = invitationGuideFile_();
  const prefix = guide.getBlob().getDataAsString('UTF-8') + '\n\n──── 分表 ' + (index + 1) +
    ' 邀請信 ────\n狀態：';
  const pending = '已核准，寄送結果待核對';
  guide.setContent(prefix + pending + '\n收件者：' + recipient + '\n主旨：' + message.subject +
    '\n\n' + message.body);
  return {offset: prefix.length, pending};
}

function updateInvitationStatus_(receipt, status) {
  const guide = invitationGuideFile_();
  const content = guide.getBlob().getDataAsString('UTF-8');
  const end = receipt.offset + receipt.pending.length;
  requireThat_(content.slice(receipt.offset, end) === receipt.pending, '使用說明已變更');
  guide.setContent(content.slice(0, receipt.offset) + status + content.slice(end));
}

function revisionFiles_() {
  requireThat_(isWebOwner_(), '請使用原建表帳號');
  const store = properties_();
  const jobId = store.getProperty('revision:ready-job');
  requireThat_(jobId, '找不到已完成的舊版建表紀錄');
  const job = readyJob_(jobId);
  requireThat_(job.owner === admin_(false), '此任務不屬於目前帳號');
  const guideId = store.getProperty('revision:guide-id');
  const ids = [job.masterId, ...Array.from({length: job.count}, (_, index) =>
    loadJson_(groupKey_(jobId, index)).fileId), guideId];
  requireThat_(ids.every(Boolean) && new Set(ids).size === ids.length, '舊檔清單不完整');
  const files = ids.map((id, index) => {
    const file = DriveApp.getFileById(id);
    requireThat_(file.getOwner() && email_(file.getOwner().getEmail()) === job.owner &&
      file.getMimeType() === (index === ids.length - 1 ? 'text/plain' : 'application/vnd.google-apps.spreadsheet'),
      '舊檔擁有者或類型不符');
    return file;
  });
  return {jobId, files};
}

function revisionCleanupPage_() {
  return HtmlService.createHtmlOutput(`
    <h1>要清理上一版嗎？</h1>
    <p>請先確認新版已建好，並保留舊表中還要用的填寫資料。試算表中的管理連結與排程將停用，Apps Script 專案不會刪除。</p>
    <ul id="files"></ul><p id="status" role="status">正在核對舊檔…</p>
    <button id="keep">保留舊檔</button><button id="trash" disabled>移到垃圾桶</button>
    <script>
      const status = document.getElementById('status');
      const keep = document.getElementById('keep');
      const trash = document.getElementById('trash');
      let snapshot;
      google.script.run.withSuccessHandler(result => {
        snapshot = result;
        for (const file of result.files) {
          const item = document.createElement('li');
          const link = document.createElement('a');
          link.href = file.url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = file.name;
          item.append(file.role + '：', link, '（檔案 ID：' + file.id + '）');
          document.getElementById('files').appendChild(item);
        }
        status.textContent = '請選擇是否移除上面的舊版檔案。';
        trash.disabled = keep.disabled;
      }).withFailureHandler(error => { status.textContent = error.message; }).previewRevisionCleanup();
      keep.onclick = () => {
        keep.disabled = trash.disabled = true;
        status.textContent = '舊檔已保留。可回到原建表視窗繼續討論。';
      };
      trash.onclick = () => {
        keep.disabled = trash.disabled = true;
        status.textContent = '正在停止舊版排程並移到垃圾桶，請勿關閉此頁。';
        google.script.run.withSuccessHandler(count => {
          status.textContent = '已將 ' + count + ' 份舊檔移到垃圾桶。可回到原建表視窗繼續討論。';
        }).withFailureHandler(error => {
          status.textContent = '清理暫停：' + error.message + '。可重試。';
          trash.disabled = false;
        }).trashRevisionFiles(snapshot.ids);
      };
    </script>`);
}

function previewRevisionCleanup() {
  const {files} = revisionFiles_();
  return {ids: files.map(file => file.getId()), files: files.map((file, index) => ({
    id: file.getId(), name: file.getName(), url: file.getUrl(),
    role: index === 0 ? '總表' : index === files.length - 1 ? '使用說明' : '分表 ' + index,
  }))};
}

function trashRevisionFiles(confirmedIds) {
  return withLock_(() => {
    const {jobId, files} = revisionFiles_();
    requireThat_(JSON.stringify(confirmedIds) === JSON.stringify(files.map(file => file.getId())), '舊檔清單已變更，請重新確認');
    const store = properties_();
    store.setProperty('revision:retired', 'true');
    const schedules = syncSchedules_().filter(item => item.jobId === jobId);
    const triggers = syncTriggers_();
    for (const schedule of schedules) {
      const trigger = triggers.get(schedule.id);
      if (trigger) ScriptApp.deleteTrigger(trigger);
      store.deleteProperty(schedule.key);
    }
    if (store.getProperty(ASSIGNEE_JOB) === jobId) {
      for (const trigger of ScriptApp.getProjectTriggers()) {
        if (trigger.getHandlerFunction() === 'processAssigneeSubmissions_') ScriptApp.deleteTrigger(trigger);
      }
      store.deleteProperty(ASSIGNEE_JOB);
    }
    for (const file of files) if (!file.isTrashed()) file.setTrashed(true);
    return files.length;
  });
}

const ASSIGNEE_JOB = 'prototype:assignee-submission-job';
const ASSIGNEE_CURSOR = 'prototype:assignee-submission-cursor';

function prepareAssigneeSubmission_(jobId) {
  const job = readyJob_(jobId);
  if (job.config.workflow.submissionActor !== 'assignee' || properties_().getProperty(ASSIGNEE_JOB) === jobId) return;
  requireThat_(job.owner === admin_(false), '此任務不屬於目前帳號');
  for (let index = 0; index < job.count; index++) {
    const group = loadJson_(groupKey_(jobId, index));
    const book = SpreadsheetApp.openById(group.fileId);
    const sheet = book.getSheetByName('送出') || book.insertSheet('送出');
    const rows = [
      ['勾選送出整份分表', '進度'],
      [false, '請先填完必填欄。勾選後等待回寫與鎖定。'],
    ];
    sheet.getRange('A1:B2').setValues(rows);
    const request = sheet.getRange('A2');
    request.insertCheckboxes();
    privateSheetProtection_(sheet, job.owner, [request]);
    sizeTextColumns_(sheet, rows, [170, 380]);
  }
  if (!ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === 'processAssigneeSubmissions_')) {
    ScriptApp.newTrigger('processAssigneeSubmissions_').timeBased().everyMinutes(1).create();
  }
  SpreadsheetApp.flush();
  properties_().setProperty(ASSIGNEE_JOB, jobId);
}

function processAssigneeSubmissions_() {
  const owner = admin_(true);
  withLock_(() => {
    const properties = properties_();
    const jobId = properties.getProperty(ASSIGNEE_JOB);
    if (!jobId) return;
    const job = readyJob_(jobId);
    requireThat_(owner === job.owner && job.config.workflow.submissionActor === 'assignee', '送出排程權限不符');
    let index = Number(properties.getProperty(ASSIGNEE_CURSOR) || 0) % job.count;
    const deadline = Date.now() + 20000;
    for (let checked = 0; checked < job.count && Date.now() < deadline; checked++) {
      try {
        processAssigneeGroup_(jobId, job, index);
      } catch (error) {
        console.error(error);
      }
      index = (index + 1) % job.count;
      properties.setProperty(ASSIGNEE_CURSOR, String(index));
    }
  });
}

function processAssigneeGroup_(jobId, job, index) {
  const key = groupKey_(jobId, index);
  const group = loadJson_(key);
  if (group.assigneeReceipt || group.delivery === 'none') return;
  const sheet = SpreadsheetApp.openById(group.fileId).getSheetByName('送出');
  const request = sheet.getRange('A2');
  const status = sheet.getRange('B2');
  if (group.status === 'open' && request.isChecked() !== true) return;
  try {
    finalizeSubmission_({job, key, group});
  } catch (error) {
    if (loadJson_(key).status === 'open') {
      status.setValue('未送出。請檢查必填欄及格式，修正後再勾選。');
      request.uncheck();
    } else {
      status.setValue('仍在處理。系統會從上次進度重試。');
    }
    throw error;
  }
  status.setValue('已送出，資料已回寫並鎖定。');
  privateSheetProtection_(sheet, job.owner, []);
  SpreadsheetApp.flush();
  const completed = loadJson_(key);
  completed.assigneeReceipt = true;
  saveJson_(key, completed);
}

function writeMasterActions_(jobId) {
  const job = readyJob_(jobId);
  requireThat_(job.owner === admin_(false), '此任務不屬於目前帳號');
  const doneKey = 'prototype:master-actions:' + jobId;
  if (properties_().getProperty(doneKey)) return;
  const url = ScriptApp.getService().getUrl();
  requireThat_(url && url.endsWith('/exec'), '找不到已部署的管理入口');
  const base = url + '?job=' + encodeURIComponent(jobId) + '&action=';
  const rows = [['填寫者', '邀請', '送出']];
  for (let index = 0; index < job.count; index++) {
    const group = loadJson_(groupKey_(jobId, index));
    rows.push([group.assignee, ['寄送邀請', base + 'invite&group=' + index],
      ['送出並回寫', base + 'submit&group=' + index]]);
  }
  if (job.config.mode === 'sync') rows.push(['排程', ['啟用定時同步', base + 'schedule'], '']);
  const master = SpreadsheetApp.openById(job.masterId);
  const sheet = master.getSheetByName('管理') || master.insertSheet('管理');
  if (rows.length > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), rows.length - sheet.getMaxRows());
  const values = rows.map(row => row.map(cell => {
    const link = Array.isArray(cell);
    const value = SpreadsheetApp.newRichTextValue().setText(link ? cell[0] : cell);
    if (link) value.setLinkUrl(cell[1]);
    return value.build();
  }));
  sheet.getRange(1, 1, rows.length, 3).setRichTextValues(values);
  sheet.setFrozenRows(1);
  const displayRows = rows.map(row => row.map(cell => Array.isArray(cell) ? cell[0] : cell));
  sizeTextColumns_(sheet, displayRows, [145, 145, 145]);
  SpreadsheetApp.flush();
  properties_().setProperty(doneKey, 'true');
}

function masterActionContext_(action, jobId, index) {
  requireThat_(isWebOwner_(), '請使用承辦人帳號');
  requireThat_(!properties_().getProperty('revision:retired'), '這版表格已停用');
  const owner = admin_(false);
  const job = readyJob_(jobId);
  requireThat_(job.owner === owner && job.config.mode !== 'quick', '此任務無法執行管理動作');
  if (action === 'schedule') {
    requireThat_(job.config.mode === 'sync', '只有持續同步模式可啟用排程');
    return {job};
  }
  requireThat_((action === 'invite' || action === 'submit') &&
    Number.isInteger(index) && index >= 0 && index < job.count, '管理動作或分表序號無效');
  const key = groupKey_(jobId, index);
  return {job, key, group: loadJson_(key)};
}

function masterActionPage_(params) {
  try {
    const index = /^\d+$/.test(params.group || '') ? Number(params.group) : null;
    const {job, group} = masterActionContext_(params.action, params.job, index);
    const labels = {invite: '寄送邀請並分享分表', submit: '鎖定分表並回寫總表', schedule: '啟用定時同步'};
    let draft = null;
    const alreadyPrepared = params.action === 'invite' && group.delivery !== 'none';
    if (params.action === 'invite' && !alreadyPrepared) {
      const template = invitationDraft_(job);
      const message = invitationMessage_(params.job, job, group, true, null, masterInvitationSheetUrl_(group.fileId));
      draft = {subject: template.subject, body: message.body};
    }
    const payload = JSON.stringify({
      action: params.action, job: params.job, index,
      draft, alreadyPrepared,
      label: labels[params.action] + (group ? '：' + group.assignee : '')
    }).replace(/</g, '\\u003c');
    return HtmlService.createHtmlOutput(`
      <meta charset="utf-8">
      <h1 id="title"></h1>
      <section id="editor" hidden>
        <p>內文已包含這位收件者的負責項目（如有）、送出說明及分表連結。可直接編輯，請將分表連結保留在獨立一行。</p>
        <p><label>主旨 <input id="subject" maxlength="120" size="60"></label></p>
        <p><label>內文<br><textarea id="body" maxlength="30000" rows="14" cols="65" style="max-width:100%"></textarea></label></p>
      </section>
      <button id="action">確認執行</button>
      <p id="status" role="status">確認後才會執行。</p>
      <progress id="progress" aria-label="操作進行中" hidden></progress>
      <p id="waiting" hidden></p>
      <script>
        const request = ${payload};
        const button = document.getElementById('action');
        const status = document.getElementById('status');
        const progress = document.getElementById('progress');
        const waiting = document.getElementById('waiting');
        document.getElementById('title').textContent = request.label;
        if (request.alreadyPrepared) {
          button.hidden = true;
          status.textContent = '此邀請已處理或寄送狀態待查，請核對雲端使用說明及寄件紀錄。';
        }
        const subject = document.getElementById('subject');
        const body = document.getElementById('body');
        if (request.draft) {
          document.getElementById('editor').hidden = false;
          subject.value = request.draft.subject;
          body.value = request.draft.body;
          button.textContent = '已預覽或修改直接送出';
          status.textContent = '送出時會寄信並分享分表。';
        }
        button.onclick = () => {
          if (button.disabled || request.alreadyPrepared) return;
          const approval = request.draft ? {subject: subject.value, body: body.value, fullBody: true} : null;
          button.disabled = true;
          const editor = document.getElementById('editor');
          for (const control of editor.querySelectorAll('input, textarea, button')) control.disabled = true;
          status.textContent = request.label + '，處理中…';
          const start = Date.now();
          progress.hidden = waiting.hidden = false;
          function update() {
            waiting.textContent = '請勿關閉此頁面。已等待 ' + Math.floor((Date.now() - start) / 1000) + ' 秒。';
          }
          update();
          const timer = setInterval(update, 1000);
          function finish() {
            clearInterval(timer);
            progress.hidden = waiting.hidden = true;
          }
          google.script.run.withSuccessHandler(result => {
            finish();
            status.textContent = result;
          }).withFailureHandler(error => {
            finish();
            status.textContent = error.message;
            for (const control of editor.querySelectorAll('input, textarea, button')) control.disabled = false;
            button.disabled = false;
          }).manageFromMaster(request.action, request.job, request.index, approval);
        };
      </script>`);
  } catch (error) {
    console.error(error);
    return HtmlService.createHtmlOutput('<p>無法開啟管理動作。請確認登入帳號並從總表重新開啟。</p>');
  }
}

function manageFromMaster(action, jobId, index, approval) {
  masterActionContext_(action, jobId, index);
  if (action === 'invite') {
    const result = sendInvitation_(jobId, index, true, approval);
    if (result.guideUpdated === false) return '已寄出並分享，但使用說明更新失敗。請核對寄件紀錄，不要重寄。';
    return '已分享分表並送出邀請。';
  }
  if (action === 'schedule') {
    const result = installSyncSchedule(jobId);
    return '已啟用每 ' + result.minutes + ' 分鐘定時同步。';
  }
  withLock_(() => finalizeSubmission_(masterActionContext_(action, jobId, index)));
  return '分表已鎖定，資料已回寫總表。';
}
