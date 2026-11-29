function doGet(event) {
  if (!isWebOwner_()) return HtmlService.createHtmlOutput(`
    <meta charset="utf-8">
    <h1>無法使用目前的 Google 帳號開啟</h1>
    <p>系統無法確認目前使用的 Google 帳號與原建表帳號一致，因此未執行建表或管理操作。請回到建表助手核對建表信箱。</p>
    <p>切換到建表帳號後，再次開啟原本的授權連結。也可將連結貼到無痕視窗，只登入該帳號後重試。</p>`);
  const params = (event && event.parameter) || {};
  // Granular consent can leave project scopes ungranted even after login.
  // Ask Google to complete consent before returning an auto-starting build page.
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  if (params.action === 'revisionCleanup') return revisionCleanupPage_();
  if (params.action) return masterActionPage_(params);
  const callback = String(params.localCallback || '');
  const allowedCallback = /^http:\/\/127\.0\.0\.1:\d{1,5}\/[A-Za-z0-9_-]{32,100}$/.test(callback) ||
    (typeof EXPECTED_WEB_CALLBACK !== 'undefined' && EXPECTED_WEB_CALLBACK && callback === EXPECTED_WEB_CALLBACK);
  const callbackJson = JSON.stringify(allowedCallback ? callback : '')
    .replace(/</g, '\\u003c');
  return HtmlService.createHtmlOutput(`
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
      * { box-sizing: border-box; }
      [hidden] { display: none !important; }
      body { margin: 0; padding: 28px 16px; background: #f4f3e9; color: #253e32; font-family: system-ui, -apple-system, "Microsoft JhengHei", sans-serif; line-height: 1.65; }
      main { max-width: 720px; margin: 0 auto; padding: 28px; background: #fffdf7; border: 1px solid #d0ddc9; border-radius: 14px; box-shadow: 0 3px 14px #243e3212; }
      .brand { margin: 0 0 6px; color: #38624a; font-size: .95rem; font-weight: 700; }
      h1 { margin: 0 0 16px; font-size: 1.5rem; }
      h2 { margin: 26px 0 10px; font-size: 1.1rem; }
      #status { padding: 14px 16px; background: #e8f0e2; border-left: 5px solid #527a52; border-radius: 6px; overflow-wrap: anywhere; }
      progress { width: 100%; height: 12px; accent-color: #38624a; }
      #waiting, #revisionHint { color: #566b5b; }
      button, .action { display: inline-block; border: 1px solid #38624a; border-radius: 7px; padding: 9px 16px; background: #38624a; color: white; font: inherit; text-decoration: none; cursor: pointer; }
      button:hover, .action:hover { background: #294d39; }
      #guideFile { background: #985d46; border-color: #985d46; overflow-wrap: anywhere; }
      #guideFile:hover { background: #784432; }
      #revisionHint { padding: 12px; background: #eef3e9; border-radius: 6px; }
      @media (max-width: 480px) { body { padding: 16px 10px; } main { padding: 20px 16px; } }
    </style>
    <main>
    <p class="brand">織格 WeaveSheet</p>
    <h1>建立試算表</h1>
    <p id="status" role="status">正在建立表格…</p>
    <progress id="progress" aria-label="初始化進度"></progress>
    <p id="waiting">請勿關閉此頁面。已等待 0 秒。</p>
    <a id="master" class="action" target="_blank" rel="noopener" hidden>開啟總表</a>
    <section id="completed" hidden>
      <p>請先保留此頁和建表助手。開啟總表，確認欄位、分表及操作是否符合需求。</p>
      <button id="revise">重新修改</button>
      <p id="revisionHint" hidden>回到建表助手，輸入要調整的內容，再點「送出回覆或提問」，確認後規劃新版。網頁版也可按「重新修改」。原表會保留，已填資料不會自動搬到新版。</p>
      <h2>使用說明</h2>
      <a id="guideFile" class="action" target="_blank" rel="noopener"></a>
      <p id="oldFiles" hidden>你選擇清理上一版。核對新版及舊檔清單後，即可將舊檔移到垃圾桶。
        <a id="oldCleanup" target="_blank" rel="noopener">查看舊檔並選擇</a>
      </p>
    </section>
    <button id="retry" hidden>重試建表</button>
    </main>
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
                                    masterUrl: result.masterUrl, guideText: result.baseGuideText || result.guideText,
                                    guideUrl: result.guideUrl})
            }).then(response => {
              if (!response.ok) throw new Error('建表助手未接受完成通知');
            }).catch(() => {
              status.textContent += localCallback.startsWith('https://')
                ? ' 無法通知網站；請回原網站重新開啟 Google 建表授權頁，讓系統再傳送完成通知。'
                : ' 無法通知本機入口；請回本機再按「確認方案並開始建表」。';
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
  requireThat_(isWebOwner_(), '無法確認目前的 Google 帳號與原建表帳號一致。請切換到建表助手顯示的帳號，再開啟原本的授權連結。');
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  withLock_(() => {
    requireThat_(isWebOwner_(), '無法確認目前的 Google 帳號與原建表帳號一致。請切換到建表助手顯示的帳號，再開啟原本的授權連結。');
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
  const instructions = [title + ' 使用說明', '總表：' + result.masterUrl,
    '先從這裡開始\n用建表時的 Google 帳號開啟總表，確認欄位、資料及填寫規則符合需求。' +
    (result.count ? '\n本說明分成「承辦人」和「填寫者」兩部分，請依自己的角色閱讀。總表用來集中管理資料；分表是提供給各位填寫者的獨立試算表。' : '\n這次建立的是單表，可直接在表內填寫或整理資料。')];
  if (result.count) {
    instructions.push([
      '【承辦人】先寄出填寫邀請',
      '1. 用建表帳號開啟總表，在「管理」分頁的「全部填寫者」列點「寄送所有待寄邀請」。',
      '2. 預覽每封信的收件者、主旨和內文，確認分表連結及填寫說明正確。',
      '3. 按「確認並寄出 N 封邀請」（N 是這次的寄送封數）。系統會分享分表並寄信，請等頁面顯示各封結果後再關閉。',
      '只寄給一個人：在總表「管理」找到該人，點「寄送邀請」，預覽後按「確認並寄出」。'
    ].join('\n'));
    const filling = ['【填寫者】開啟分表並填寫',
      '1. 用收到邀請的 Google 帳號，開啟信中的分表連結。',
      '2. 填寫開放的欄位；受保護的欄位不能修改。'];
    if (assigneeCanSubmit_(job.config.workflow)) {
      filling.push('3. 填好後，到分表「送出」分頁勾選確認送出。系統會檢查資料，請等狀態顯示已回寫並鎖定，才算完成。',
        '如果畫面提示漏填或格式不符：回到資料分頁修正，再重新勾選送出。');
    } else if (ownerCanSubmit_(job.config.workflow)) {
      filling.push('3. 這份表由承辦人確認送出。填好後請通知承辦人，不需要自行勾選送出。');
    } else {
      filling.push('這份表沒有啟用正式送出；填好後請通知承辦人核對。');
    }
    instructions.push(filling.join('\n'));
    const management = ['【承辦人】查看回收結果',
      '在總表查看已回寫的資料' +
      (assigneeCanSubmit_(job.config.workflow) || ownerCanSubmit_(job.config.workflow)
        ? '及送出狀態；填寫者在分表儲存內容，不代表已正式送出。' : '。')];
    if (ownerCanSubmit_(job.config.workflow)) {
      management.push('需要代送時：到總表「管理」找到該人，點「送出並回寫」，核對後確認。系統會回寫資料並鎖定該份分表。');
    }
    if ((job.config.statistics || []).length) management.push('查看統計：開啟總表「統計」分頁，查看本次方案設定的統計結果。');
    instructions.push(management.join('\n'));
    const adjustments = ['【承辦人】需要調整填寫權限時再看',
      '以下功能不需要每次操作，只有要補正、限制填寫範圍或設定開放時間時才使用。'];
    if (assigneeCanSubmit_(job.config.workflow)) {
      adjustments.push('退回補正：在總表「管理」退回已送出的分表，選擇重新開放整份分表、單一分頁或同一分頁的多個儲存格，並可留下補正說明。總表會保留上次收到的資料，狀態改回未送出。填寫者回到原分表「送出」分頁查看說明，修正後再勾選送出。');
    }
    adjustments.push('調整可填範圍：分表尚在填寫時，可從總表「管理」調整資料分頁或儲存格的額外鎖定。原本不開放修改的固定欄位仍受保護。');
    if (typeof accessState_ === 'function') {
      adjustments.push('設定開放時間：在總表「管理」點「管理開放狀態」，選擇要調整的分表，設定填寫' +
        (assigneeCanSubmit_(job.config.workflow) ? '或自行送出' : '') + '的開始與截止時間，也可人工開放或關閉。時間留空表示不限。');
    }
    instructions.push(adjustments.join('\n\n'));
    if (hasScheduledSync_(job.config)) {
      instructions.push('【承辦人】查看填寫中的進度（本次已選用定時同步）\n' +
        '到總表「管理」啟用定時同步後，系統會每 ' + job.config.workflow.minutes +
        ' 分鐘將尚未送出的資料回寫總表。這只是更新填寫進度，不會替填寫者正式送出，也不會因此鎖定分表。');
    }
    instructions.push('邀請沒有寄出時\n' +
      '顯示「未寄出」：先看頁面的失敗原因，處理後從總表重新開啟寄送頁。\n' +
      '顯示「寄送狀態待核對」：先查寄件紀錄，確認是否已寄出，避免重複寄送。\n' +
      '重新開啟寄送頁時，已寄出及寄送狀態待核對的邀請會略過。本說明下方會保留實際收件者、主旨、內文與寄送結果。');
  } else if ((job.config.statistics || []).length) {
    instructions.push('查看統計\n' + (job.config.statisticsPlacement === 'top'
      ? '統計結果在「資料」分頁上方，請在下方明細區填寫。'
      : '開啟總表「統計」分頁，查看本次方案設定的統計結果。'));
  }
  if (job.config.inputBlocks?.length) {
    instructions.push('新增明細\n在「資料」分頁上方的輸入區填寫，勾選送出並等待成功提示。');
  }
  instructions.push('有問題，或想修改這份表？\n' +
    '操作不清楚：回到建表助手，在原任務對話中輸入問題並傳送。\n' +
    '想改欄位、規則或邀請信：在原任務說明要改的內容；網頁版也可按「重新修改」。重新確認方案後，系統會另外建立新版，不會直接改動原表。原表會保留，已填資料不會自動搬到新版。');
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
    const masterId = files[0].getId();
    for (const trigger of ScriptApp.getProjectTriggers()) {
      if (['sortTableOnEdit_', 'submitInputBlockOnEdit_'].includes(trigger.getHandlerFunction()) &&
          trigger.getTriggerSourceId() === masterId) ScriptApp.deleteTrigger(trigger);
    }
    for (const prefix of ['autoSort:', 'inputBlocks:', 'inputPending:']) store.deleteProperty(prefix + masterId);
    for (const file of files) if (!file.isTrashed()) file.setTrashed(true);
    return files.length;
  });
}

const ASSIGNEE_JOB = 'prototype:assignee-submission-job';
const ASSIGNEE_CURSOR = 'prototype:assignee-submission-cursor';

function prepareAssigneeSubmission_(jobId) {
  const job = readyJob_(jobId);
  const flow = job.config.workflow;
  const allowSubmit = assigneeCanSubmit_(flow);
  if ((!allowSubmit && !flow.accessWindows) || properties_().getProperty(ASSIGNEE_JOB) === jobId) return;
  requireThat_(job.owner === admin_(false), '此任務不屬於目前帳號');
  for (let index = 0; index < job.count; index++) {
    const key = groupKey_(jobId, index);
    const group = loadJson_(key);
    if (allowSubmit) {
      const book = SpreadsheetApp.openById(group.fileId);
      const sheet = book.getSheetByName('送出') || book.insertSheet('送出');
      const rows = [
        ['勾選送出整份分表', '進度'],
        [false, '請先填完必填欄。勾選後等待回寫與鎖定。'],
      ];
      sheet.getRange('A1:B2').setValues(rows);
      const request = sheet.getRange('A2');
      request.insertCheckboxes();
      privateSheetProtection_(sheet, job.owner, flow.accessWindows?.submit ? [] : [request]);
      sizeTextColumns_(sheet, rows, [170, 380]);
      if (group.accessApplied) delete group.accessApplied.submit;
    }
    if (flow.accessWindows) applyGroupAccess_({job, key, group});
  }
  SpreadsheetApp.flush();
  ensureGroupAccessTrigger_(jobId);
}

function ensureGroupAccessTrigger_(jobId) {
  if (!ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === 'processAssigneeSubmissions_')) {
    ScriptApp.newTrigger('processAssigneeSubmissions_').timeBased().everyMinutes(1).create();
  }
  properties_().setProperty(ASSIGNEE_JOB, jobId);
}

function processAssigneeSubmissions_() {
  const owner = admin_(true);
  withLock_(() => {
    const properties = properties_();
    const jobId = properties.getProperty(ASSIGNEE_JOB);
    if (!jobId) return;
    const job = readyJob_(jobId);
    const flow = job.config.workflow;
    const allowSubmit = assigneeCanSubmit_(flow);
    requireThat_(owner === job.owner, '分表排程權限不符');
    let index = Number(properties.getProperty(ASSIGNEE_CURSOR) || 0) % job.count;
    const deadline = Date.now() + 20000;
    for (let checked = 0; checked < job.count && Date.now() < deadline; checked++) {
      try {
        if (typeof accessState_ === 'function') {
          const key = groupKey_(jobId, index);
          const group = loadJson_(key);
          if (group.status === 'open') applyGroupAccess_({job, key, group});
        }
        if (allowSubmit) processAssigneeGroup_(jobId, job, index);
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
  if (group.assigneeReceipt || group.delivery === 'none' || group.status === 'returning') return;
  const sheet = SpreadsheetApp.openById(group.fileId).getSheetByName('送出');
  const request = sheet.getRange('A2');
  const status = sheet.getRange('B2');
  if (group.status === 'open' && request.isChecked() !== true) return;
  if (group.status === 'open' && typeof accessState_ === 'function' &&
      accessState_(job.config.workflow, group, 'submit') !== 'open') {
    request.uncheck();
    status.setValue('目前未開放自行送出。若需補送，請聯絡承辦人。');
    return;
  }
  try {
    finalizeSubmission_({job, key, group}, true);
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

function applyGroupAccess_({job, key, group}, forceAction) {
  const flow = job.config.workflow;
  for (const action of ['edit', 'submit']) {
    if (action === 'submit' && !assigneeCanSubmit_(flow)) continue;
    if (forceAction ? forceAction !== action : !accessWindow_(flow, group, action)) continue;
    const state = accessState_(flow, group, action);
    if (group.accessApplied == null) group.accessApplied = {};
    if (forceAction !== action && group.accessApplied[action] === state) continue;
    if (action === 'edit') {
      reopenGroupData_(job, groupSheets_(group), group.correction, group);
    } else {
      const sheet = SpreadsheetApp.openById(group.fileId).getSheetByName('送出');
      const checkbox = sheet.getRange('A2');
      privateSheetProtection_(sheet, job.owner, state === 'open' ? [checkbox] : []);
      if (state !== 'open') checkbox.uncheck();
      sheet.getRange('B2').setValue({
        open: '已開放自行送出。填完後請勾選。',
        waiting: '尚未到自行送出開始時間。',
        expired: '已超過自行送出截止時間。若需補送，請聯絡承辦人。',
        closed: '承辦人已關閉自行送出。',
      }[state]);
    }
    SpreadsheetApp.flush();
    group.accessApplied[action] = state;
    saveJson_(key, group);
  }
}

function managedRange_(job, tabs, selection) {
  requireThat_(['all', 'sheet', 'cell'].includes(selection?.scope), '請選擇操作範圍');
  if (selection.scope === 'all') return {scope: 'all'};
  const tab = tabs.find(item => item.sheet.getSheetId() === selection.sheetId);
  requireThat_(tab, '請選擇此分表的資料分頁');
  const target = {scope: selection.scope, sheetId: selection.sheetId};
  if (selection.scope === 'cell') {
    const input = selection.cells ?? selection.cell;
    requireThat_(typeof input === 'string', '請輸入儲存格位置，例如 C2、D4');
    const cells = [...new Set(input.toUpperCase().split(/[\s,，、]+/).filter(Boolean))];
    requireThat_(cells.length, '請輸入儲存格位置，例如 C2、D4');
    const editable = new Set(job.config.columns.flatMap(({id}, index) =>
      job.config.workflow.editColumns.includes(id) ? [columnLetter_(index)] : []));
    for (const cell of cells) {
      const address = /^([A-Z]{1,2})([1-9]\d*)$/.exec(cell);
      requireThat_(address && editable.has(address[1]) && Number(address[2]) >= 2 &&
        Number(address[2]) <= tab.rows + 1, '「' + cell + '」不在原本可填寫的範圍，請核對儲存格位置');
    }
    target.cells = cells;
  }
  return target;
}

function returnForCorrection_({job, key, group}, approval) {
  const version = group.submissionVersion ?? 0;
  requireThat_(approval?.version === version, '送出版本已更新，請從總表重新開啟退回補正');
  if (group.status === 'open' && group.returnedSubmissionVersion === version) return false;
  requireThat_(group.status === 'complete' || group.status === 'returning', '只能退回已正式送出的分表');
  const config = job.config;
  const tabs = groupSheets_(group);
  const submission = SpreadsheetApp.openById(group.fileId).getSheetByName('送出');
  requireThat_(submission, '找不到原分表的送出分頁');
  const master = masterContext_(job);
  const byId = new Map(config.columns.map((column, index) => [column.id, index]));
  const childRows = readGroup_(config, tabs, {allowEditableFormulas: true});
  const rowIndices = matchAssignedRows_(config.workflow, byId, master.rows, group.assignee, childRows)
    .map(match => match.target.index);
  if (group.status === 'complete') {
    const reason = typeof approval.reason === 'string' ? approval.reason.trim() : '';
    requireThat_(reason.length <= 500, '補正說明最多 500 字');
    group.correction = managedRange_(job, tabs, approval);
    group.returnReason = reason;
    group.status = 'returning';
    saveJson_(key, group);
  }
  writeSubmissionStatus_(master.sheet, rowIndices, byId.get(config.workflow.statusColumn), '未送出');
  writeChildSubmissionStatus_(tabs, byId.get(config.workflow.statusColumn), '未送出');
  const checkbox = submission.getRange('A2');
  checkbox.uncheck();
  const target = group.correction;
  const targetSheet = tabs.find(({sheet}) => sheet.getSheetId() === target.sheetId);
  const cells = target.cells ?? (target.cell ? [target.cell] : []);
  const location = targetSheet
    ? '「' + targetSheet.sheet.getName() + '」' + (cells.length ? '的 ' + cells.join('、') : '分頁')
    : '整份分表';
  const message = '承辦人已退回補正。請修正' + location + '開放的欄位，再勾選送出。';
  submission.getRange('B2').setValue(message + (group.returnReason ? '\n補正說明：' + group.returnReason : ''));
  reopenGroupData_(job, tabs, group.correction, group);
  const openSubmit = typeof accessState_ !== 'function' || accessState_(config.workflow, group, 'submit') === 'open';
  privateSheetProtection_(submission, job.owner, openSubmit ? [checkbox] : []);
  if (!openSubmit) submission.getRange('B2').setValue(message + '\n目前未開放自行送出，請聯絡承辦人。' +
    (group.returnReason ? '\n補正說明：' + group.returnReason : ''));
  SpreadsheetApp.flush();
  delete group.assigneeReceipt;
  delete group.submitRequested;
  delete group.submitError;
  delete group.returnReason;
  group.returnedSubmissionVersion = version;
  group.status = 'open';
  saveJson_(key, group);
  return true;
}

function adjustGroupLock_({job, group}, selection) {
  requireThat_(group.status === 'open', '只可調整填寫中的分表。已送出時，請先退回補正。');
  requireThat_(selection?.version === (group.submissionVersion ?? 0), '送出版本已更新，請從總表重新開啟調整鎖定');
  requireThat_(['lock', 'unlock'].includes(selection?.operation), '請選擇鎖定或解鎖');
  const tabs = groupSheets_(group);
  const target = managedRange_(job, tabs, selection);
  for (const {sheet, rows} of tabs) {
    if (target.scope !== 'all' && sheet.getSheetId() !== target.sheetId) continue;
    const ranges = target.scope === 'cell' ? target.cells.map(cell => sheet.getRange(cell)) :
      [sheet.getRange(2, 1, rows, job.config.columns.length)];
    const prefix = '建表助手額外鎖定:' + target.scope + ':';
    const existing = new Map();
    for (const protection of sheet.getProtections(SpreadsheetApp.ProtectionType.RANGE)) {
      const label = protection.getDescription();
      if (!label?.startsWith(prefix) || label !== prefix + protection.getRange().getA1Notation()) continue;
      if (!existing.has(label)) existing.set(label, []);
      existing.get(label).push(protection);
    }
    for (const range of ranges) {
      const label = prefix + range.getA1Notation();
      const protections = existing.get(label) ?? [];
      if (selection.operation === 'lock') {
        restrictProtection_(protections[0] || range.protect().setDescription(label), job.owner);
      } else {
        for (const item of protections) item.remove();
      }
    }
  }
  SpreadsheetApp.flush();
}

function writeMasterActions_(jobId) {
  const job = readyJob_(jobId);
  requireThat_(job.owner === admin_(false), '此任務不屬於目前帳號');
  const doneKey = 'prototype:master-actions:corrections:' + jobId;
  if (properties_().getProperty(doneKey)) return;
  const url = ScriptApp.getService().getUrl();
  requireThat_(url && url.endsWith('/exec'), '找不到已部署的管理入口');
  const base = url + '?job=' + encodeURIComponent(jobId) + '&action=';
  const allowOwnerSubmit = ownerCanSubmit_(job.config.workflow);
  const allowCorrection = assigneeCanSubmit_(job.config.workflow);
  const allowAccess = typeof accessState_ === 'function';
  const rows = [['填寫者', '邀請', allowOwnerSubmit ? '送出' : '', allowCorrection ? '補正' : '', '額外鎖定']];
  if (allowAccess) rows[0].push('填寫與送出時間');
  for (let index = 0; index < job.count; index++) {
    const group = loadJson_(groupKey_(jobId, index));
    rows.push([group.assignee, ['寄送邀請', base + 'invite&group=' + index],
      allowOwnerSubmit ? ['送出並回寫', base + 'submit&group=' + index] : '',
      allowCorrection ? ['退回補正', base + 'return&group=' + index] : '',
      ['調整鎖定', base + 'protection&group=' + index]]);
    if (allowAccess) rows[rows.length - 1].push(['管理開放狀態', base + 'access&group=' + index]);
  }
  if (hasScheduledSync_(job.config)) rows.push(['排程', ['啟用定時同步', base + 'schedule'], '', '', '']);
  rows.push(['全部填寫者', ['寄送所有待寄邀請', base + 'inviteAll'], '', '', '']);
  const master = SpreadsheetApp.openById(job.masterId);
  const sheet = master.getSheetByName('管理') || master.insertSheet('管理');
  if (rows.length > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), rows.length - sheet.getMaxRows());
  const values = rows.map(row => Array.from({length: rows[0].length}, (_, index) => {
    const cell = row[index] || '';
    const link = Array.isArray(cell);
    const value = SpreadsheetApp.newRichTextValue().setText(link ? cell[0] : cell);
    if (link) value.setLinkUrl(cell[1]);
    return value.build();
  }));
  sheet.getRange(1, 1, rows.length, rows[0].length).setRichTextValues(values);
  sheet.setFrozenRows(1);
  const displayRows = rows.map(row => row.map(cell => Array.isArray(cell) ? cell[0] : cell));
  sizeTextColumns_(sheet, displayRows, rows[0].map(() => 145));
  SpreadsheetApp.flush();
  properties_().setProperty(doneKey, 'true');
}

function masterActionContext_(action, jobId, index) {
  requireThat_(isWebOwner_(), '請使用承辦人帳號');
  requireThat_(!properties_().getProperty('revision:retired'), '這版表格已停用');
  const owner = admin_(false);
  const job = readyJob_(jobId);
  requireThat_(job.owner === owner && job.config.mode !== 'quick', '此任務無法執行管理動作');
  if (action === 'inviteAll') return {job};
  if (action === 'schedule') {
    requireThat_(hasScheduledSync_(job.config), '此任務未選用定時同步');
    return {job};
  }
  requireThat_(['invite', 'submit', 'return', 'protection', 'access'].includes(action) &&
    Number.isInteger(index) && index >= 0 && index < job.count, '管理動作或分表序號無效');
  requireThat_(action !== 'submit' || ownerCanSubmit_(job.config.workflow), '此任務不允許承辦人代送');
  requireThat_(action !== 'return' || assigneeCanSubmit_(job.config.workflow), '此任務未啟用填寫者自行送出');
  const key = groupKey_(jobId, index);
  return {job, key, group: loadJson_(key)};
}

function groupAccessPage_(jobId, index) {
  const {job, group} = masterActionContext_('access', jobId, index);
  requireThat_(typeof accessState_ === 'function', '此版表格尚無分表時間管理');
  if (group.status !== 'open') {
    return HtmlService.createHtmlOutput('<meta charset="utf-8"><p>僅可調整未送出且可操作的分表。已送出時請先退回補正。</p>');
  }
  const flow = job.config.workflow;
  const labels = {edit: '填寫', submit: '自行送出'};
  const states = {open: '已開放', closed: '已人工關閉', waiting: '尚未開始', expired: '已截止'};
  const controls = (assigneeCanSubmit_(flow) ? ['edit', 'submit'] : ['edit']).map(action => {
    const state = accessState_(flow, group, action);
    const override = group.accessOverrides?.[action] || 'auto';
    const window = accessWindow_(flow, group, action);
    const timing = (window?.start || '不限開始') + ' 至 ' + (window?.end || '不限截止');
    const options = {auto: '依時間設定', open: state === 'open' ? '人工開放' : '重新開放' + labels[action],
      closed: '人工關閉'};
    return '<fieldset><legend>' + labels[action] + '</legend><p>' + states[state] + '。' + timing + '</p>' +
      '<label for="' + action + '">開放方式</label> <select id="' + action + '">' +
      Object.entries(options).map(([value, label]) => '<option value="' + value + '"' +
        (value === override ? ' selected' : '') + '>' + label + '</option>').join('') +
      '</select><p><label><input id="' + action + '-custom" type="checkbox"' +
      (group.accessWindows?.[action] ? ' checked' : '') + '>這份分表自訂時間</label></p>' +
      ['start', 'end'].map(edge => '<p><label>' + (edge === 'start' ? '開始時間' : '截止時間') +
        ' <input id="' + action + '-' + edge + '" placeholder="2026-12-04T17:00+08:00"' +
        ' pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?:\\+|-)(?:[01][0-9]|2[0-3]):[0-5][0-9]"' +
        ' title="例 2026-12-04T17:00+08:00，不含秒" value="' +
        (window?.[edge] || '') + '"></label></p>').join('') +
      '<button type="button" data-action="' + action + '">套用</button></fieldset>';
  }).join('');
  const target = JSON.stringify({jobId, index, version: group.submissionVersion ?? 0}).replace(/</g, '\\u003c');
  return HtmlService.createHtmlOutput('<meta charset="utf-8"><h1>管理分表開放狀態</h1>' +
    '<p>自訂時間使用 YYYY-MM-DDTHH:mm+08:00，留空表示不限。取消勾選會恢復這項操作的任務時間。</p>' + controls +
    '<p id="result" role="status"></p><script>const target=' + target + ';' +
    'const result=document.getElementById("result");const buttons=[...document.querySelectorAll("button")];' +
    'for(const button of buttons)button.onclick=()=>{const action=button.dataset.action;' +
    'const custom=document.getElementById(action+"-custom").checked;' +
    'const start=document.getElementById(action+"-start"),end=document.getElementById(action+"-end");' +
    'if(custom&&(!start.reportValidity()||!end.reportValidity()))return;' +
    'for(const control of buttons)control.disabled=true;result.textContent="正在套用…";' +
    'const finish=message=>{result.textContent=message;for(const control of buttons)control.disabled=false;};' +
    'google.script.run.withSuccessHandler(finish).withFailureHandler(e=>finish(e.message))' +
    '.setGroupAccess(target.jobId,target.index,target.version,action,document.getElementById(action).value,' +
    'custom?{start:start.value,end:end.value}:null);};</script>');
}

function setGroupAccess(jobId, index, version, action, override, customWindow) {
  return withLock_(() => {
    const context = masterActionContext_('access', jobId, index);
    const {job, key, group} = context;
    requireThat_(typeof accessState_ === 'function' && group.status === 'open' &&
      version === (group.submissionVersion ?? 0), '分表狀態已變更，請從總表重新開啟');
    requireThat_(action === 'edit' || (action === 'submit' && assigneeCanSubmit_(job.config.workflow)), '此操作未開放');
    requireThat_(['auto', 'open', 'closed'].includes(override), '開放設定無效');
    if (customWindow !== undefined) {
      if (group.accessWindows == null) group.accessWindows = {};
      if (customWindow === null) {
        delete group.accessWindows[action];
      } else {
        fieldsOnly_(customWindow, ['start', 'end'], '開始與截止時間');
        const window = {};
        for (const edge of ['start', 'end']) {
          if (customWindow[edge] !== '' && customWindow[edge] !== undefined) window[edge] = customWindow[edge];
        }
        validateAccessWindow_(window);
        if (window.start || window.end) ensureGroupAccessTrigger_(jobId);
        group.accessWindows[action] = window;
      }
    }
    if (group.accessOverrides == null) group.accessOverrides = {};
    if (override === 'auto') delete group.accessOverrides[action];
    else group.accessOverrides[action] = override;
    saveJson_(key, group);
    applyGroupAccess_(context, action);
    const state = accessState_(job.config.workflow, group, action);
    const label = action === 'edit' ? '填寫' : '自行送出';
    return label + (state === 'open' ? '已開放。' : '目前關閉。');
  });
}

function batchInvitationPage_(jobId) {
  const {job} = masterActionContext_('inviteAll', jobId);
  const messages = [];
  const excluded = [];
  for (let index = 0; index < job.count; index++) {
    const group = loadJson_(groupKey_(jobId, index));
    if (group.delivery !== 'none') {
      const reason = group.delivery === 'sent' ? '已寄出' : '寄送狀態待核對';
      excluded.push(group.assignee + '　' + reason);
      continue;
    }
    const preview = invitationMessage_(jobId, job, group, true, masterInvitationSheetUrl_(group.fileId));
    messages.push({index, ...preview});
  }
  const payload = JSON.stringify({jobId, messages, excluded}).replace(/</g, '\\u003c');
  return HtmlService.createHtmlOutput(`
    <meta charset="utf-8">
    <h1>寄送所有待寄邀請</h1>
    <p>點選收件人信箱，展開並核對該封信的主旨、內文和分表連結。</p>
    <section id="messages"></section>
    <ul id="excluded"></ul>
    <button id="send">確認並寄出</button>
    <p id="status" role="status"></p>
    <ul id="results"></ul>
    <script>
      const request = ${payload};
      const send = document.getElementById('send');
      const status = document.getElementById('status');
      const messages = document.getElementById('messages');
      function appendText(parent, tag, text) {
        const element = document.createElement(tag);
        element.textContent = text;
        parent.append(element);
        return element;
      }
      for (const message of request.messages) {
        const details = document.createElement('details');
        appendText(details, 'summary', message.recipient);
        appendText(details, 'p', message.subject);
        const bodyPreview = appendText(details, 'p', message.body);
        bodyPreview.style.whiteSpace = 'pre-wrap';
        bodyPreview.style.overflowWrap = 'anywhere';
        messages.append(details);
      }
      for (const reason of request.excluded) appendText(document.getElementById('excluded'), 'li', reason);
      send.hidden = request.messages.length === 0;
      send.textContent = '確認並寄出 ' + request.messages.length + ' 封邀請';
      if (send.hidden) status.textContent = '目前沒有待寄的邀請。';
      send.onclick = () => {
        if (send.disabled || send.hidden) return;
        send.disabled = true;
        status.textContent = '正在寄信並分享分表，請保留此頁。';
        google.script.run.withSuccessHandler(results => {
          status.textContent = '已處理 ' + results.length + ' 封邀請。請查看各封結果。';
          for (const result of results) {
            appendText(document.getElementById('results'), 'li', result.recipient + '　' + result.status);
          }
        }).withFailureHandler(error => {
          status.textContent = error.message + '。請從總表重新開啟批次寄送頁，核對各封狀態。';
        }).sendAllInvitations(request.jobId, request.messages);
      };
    </script>`);
}

function sendAllInvitations(jobId, approvals) {
  const {job} = masterActionContext_('inviteAll', jobId);
  requireThat_(Array.isArray(approvals) && approvals.length > 0 && approvals.length <= job.count,
    '請先預覽待寄邀請');
  const indices = new Set();
  const items = approvals.map(approval => {
    requireThat_(approval && Number.isInteger(approval.index) && approval.index >= 0 &&
      approval.index < job.count && !indices.has(approval.index),
      '收件名單有誤，請重新開啟預覽');
    indices.add(approval.index);
    const key = groupKey_(jobId, approval.index);
    const group = loadJson_(key);
    if (group.delivery === 'none') {
      const message = invitationMessage_(jobId, job, group, true, masterInvitationSheetUrl_(group.fileId));
      requireInvitationPreview_(approval, message);
    }
    return {approval, key, group};
  });
  const count = items.filter(({group}) => group.delivery === 'none').length;
  if (count) requireThat_(MailApp.getRemainingDailyQuota() >= count, '今日剩餘寄信額度不足以處理這批邀請');
  return items.map(({approval, key, group}) => {
    let status;
    if (group.delivery !== 'none') {
      status = group.delivery === 'sent' ? '已寄出，略過' : '寄送狀態待核對，略過';
    } else {
      try {
        const result = sendInvitation_(jobId, approval.index, true, approval);
        status = result.guideUpdated === false ? '已寄出，使用說明更新失敗' : '已寄出';
      } catch (error) {
        console.error(error);
        const delivery = loadJson_(key).delivery;
        status = delivery === 'sent' ? '已寄出' : delivery === 'pending' ? '寄送狀態待核對' : '未寄出，請核對分表分享或寄信設定';
      }
    }
    return {recipient: group.assignee, status};
  });
}

function masterActionPage_(params) {
  try {
    if (params.action === 'inviteAll') return batchInvitationPage_(params.job);
    const index = /^\d+$/.test(params.group || '') ? Number(params.group) : null;
    if (params.action === 'access') return groupAccessPage_(params.job, index);
    const {job, group} = masterActionContext_(params.action, params.job, index);
    const labels = {invite: '寄送邀請並分享分表', submit: '鎖定分表並回寫總表', schedule: '啟用定時同步',
      return: '退回補正', protection: '調整鎖定'};
    const isReturn = params.action === 'return';
    const hasRangeSettings = isReturn || params.action === 'protection';
    let rangeSettings = null;
    if (hasRangeSettings) {
      const unavailable = isReturn
        ? (!['complete', 'returning'].includes(group.status) ? '只能退回已正式送出的分表。' : '')
        : (group.status !== 'open' ? '只可調整填寫中的分表。已送出時，請先退回補正。' : '');
      rangeSettings = {
        version: group.submissionVersion ?? 0,
        tabs: unavailable ? [] : groupSheets_(group).map(({sheet}) => ({id: sheet.getSheetId(), name: sheet.getName()})),
        unavailable,
        resuming: group.status === 'returning'
      };
    }
    let preview = null;
    const alreadyPrepared = params.action === 'invite' && group.delivery !== 'none';
    if (params.action === 'invite' && !alreadyPrepared) {
      preview = invitationMessage_(params.job, job, group, true, masterInvitationSheetUrl_(group.fileId));
    }
    const payload = JSON.stringify({
      action: params.action, job: params.job, index,
      preview, alreadyPrepared, rangeSettings,
      label: labels[params.action] + (group ? '：' + group.assignee : '')
    }).replace(/</g, '\\u003c');
    return HtmlService.createHtmlOutput(`
      <meta charset="utf-8">
      <h1 id="title"></h1>
      <section id="preview" hidden>
        <p>請核對建表前確認的信件及此收件者的分表連結。</p>
        <p id="subject"></p>
        <p id="body" style="white-space:pre-wrap;overflow-wrap:anywhere"></p>
      </section>
      <section id="rangeSettings" hidden>
        <p><label id="operationLabel" hidden>操作
          <select id="operation"><option value="lock">鎖定</option><option value="unlock">解鎖</option></select>
        </label></p>
        <p><label>範圍
          <select id="scope">
            <option value="all">整份分表</option>
            <option value="sheet">單一資料分頁</option>
            <option value="cell">指定儲存格</option>
          </select>
        </label></p>
        <p><label id="tabLabel" hidden>資料分頁 <select id="tab"></select></label></p>
        <p><label id="cellLabel" hidden>儲存格（同一分頁，可填多格）<br>
          <textarea id="cells" rows="2" placeholder="例如 C2、D4、E6"></textarea>
        </label></p>
        <p><label id="reasonLabel" hidden>補正說明（選填）<br><textarea id="reason" rows="3" maxlength="500"></textarea></label></p>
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
        const settings = request.rangeSettings;
        const isReturn = request.action === 'return';
        const scope = document.getElementById('scope');
        const tab = document.getElementById('tab');
        const cells = document.getElementById('cells');
        document.getElementById('title').textContent = request.label;
        if (request.alreadyPrepared) {
          button.hidden = true;
          status.textContent = '此邀請已處理或寄送狀態待查，請核對雲端使用說明及寄件紀錄。';
        }
        if (request.preview) {
          document.getElementById('preview').hidden = false;
          document.getElementById('subject').textContent = request.preview.subject;
          document.getElementById('body').textContent = request.preview.body;
          button.textContent = '確認並寄出';
          status.textContent = '送出時會寄信並分享分表。';
        }
        if (settings) {
          if (settings.unavailable) {
            button.hidden = true;
            status.textContent = settings.unavailable;
          } else {
            button.textContent = isReturn ? '確認退回補正' : '確認調整鎖定';
            status.textContent = isReturn
              ? '退回後總表狀態會改回未送出。先前的資料會保留，填寫者可在原分表查看補正說明。額外鎖定仍可從管理頁調整。'
              : '解鎖只會解除同範圍的額外鎖定。原本不能填寫的欄位和其他範圍的鎖定仍有效。';
            if (settings.resuming) {
              status.textContent = '先前的退回未完成。確認後會按原範圍與說明接續。';
            } else {
              document.getElementById('rangeSettings').hidden = false;
              document.getElementById('operationLabel').hidden = isReturn;
              document.getElementById('reasonLabel').hidden = !isReturn;
              for (const sheet of settings.tabs) tab.add(new Option(sheet.name, sheet.id));
              scope.onchange = () => {
                document.getElementById('tabLabel').hidden = scope.value === 'all';
                document.getElementById('cellLabel').hidden = scope.value !== 'cell';
              };
            }
          }
        }
        button.onclick = () => {
          if (button.disabled || button.hidden) return;
          let approval = request.preview;
          if (settings) {
            if (scope.value === 'cell' && !cells.value.trim()) {
              status.textContent = '請輸入儲存格位置，例如 C2、D4。';
              return;
            }
            approval = {
              version: settings.version, scope: scope.value, sheetId: Number(tab.value), cells: cells.value,
              reason: document.getElementById('reason').value,
              operation: document.getElementById('operation').value
            };
          }
          button.disabled = true;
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
  requireThat_(action !== 'inviteAll' && action !== 'access', '請從對應的管理頁執行');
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
  if (action === 'return') {
    const returned = withLock_(() => returnForCorrection_(masterActionContext_(action, jobId, index), approval));
    return returned ? '已退回補正。填寫者可從原分表查看說明，修正後重新送出。' :
      '本次送出已退回，補正範圍維持原設定。';
  }
  if (action === 'protection') {
    withLock_(() => adjustGroupLock_(masterActionContext_(action, jobId, index), approval));
    return approval.operation === 'lock' ? '已套用額外鎖定。' : '已解除這個範圍的額外鎖定（如果原先有設定）。';
  }
  withLock_(() => finalizeSubmission_(masterActionContext_(action, jobId, index)));
  return '分表已鎖定，資料已回寫總表。';
}
