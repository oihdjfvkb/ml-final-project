/**
 * 設備補助評審打分系統 (單一 Code.gs 解決方案)
 * 包含：承辦人管理選單、評審分表自動建置、排程自動同步、評審 Web App 送出驗證
 */

// ==========================================
// 系統全域設定
// ==========================================
const CONFIG = {
  MASTER_SHEET_NAME: '總表',
  SUMMARY_SHEET_NAME: '類別統計',
  PROP_MASTER_ID: 'MASTER_SPREADSHEET_ID',
  SYNC_TRIGGER_FUNCTION: 'syncAllReviewersProgress',
  INITIAL_DATA: [
    ['A01', '光電組', '顯微鏡', '教學設備', 'reviewer-a@example.com', '', '', '審查中'],
    ['A01', '光電組', '顯微鏡', '教學設備', 'reviewer-b@example.com', '', '', '審查中'],
    ['A02', '工程組', '雷射切割機', '研究設備', 'reviewer-a@example.com', '', '', '審查中'],
    ['A03', '設計組', '繪圖板', '教學設備', 'reviewer-b@example.com', '', '', '審查中']
  ]
};

// ==========================================
// 試算表開啟選單
// ==========================================
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('補助評審管理功能')
    .addItem('1. 初始化總表與假資料', 'setupMasterSheet')
    .addItem('2. 建立評審分表並寄送邀請信', 'createReviewerSheetsAndSendInvites')
    .addItem('3. 啟用每 10 分鐘自動同步', 'enablePeriodicSync')
    .addItem('4. 手動立即同步填寫進度', 'syncAllReviewersProgress')
    .addItem('5. 停止自動同步排程', 'disablePeriodicSync')
    .addToUi();
}

// ==========================================
// 1. 初始化總表與統計表
// ==========================================
function setupMasterSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  PropertiesService.getScriptProperties().setProperty(CONFIG.PROP_MASTER_ID, ss.getId());

  // 1. 建立或重設總表
  let masterSheet = ss.getSheetByName(CONFIG.MASTER_SHEET_NAME);
  if (!masterSheet) {
    masterSheet = ss.insertSheet(CONFIG.MASTER_SHEET_NAME, 0);
  }
  masterSheet.clear();

  const headers = ['案件編號', '申請單位', '設備名稱', '類別', '評審信箱', '分數', '審查意見', '送出狀態', '評審分表ID', '評審分表連結'];
  masterSheet.appendRow(headers);
  masterSheet.getRange(1, 1, 1, headers.length).setBackground('#2c3e50').setFontColor('#ffffff').setFontWeight('bold');

  // 寫入預設假資料
  CONFIG.INITIAL_DATA.forEach(row => {
    masterSheet.appendRow([...row, '', '']);
  });

  // 2. 建立或重設類別統計表
  let summarySheet = ss.getSheetByName(CONFIG.SUMMARY_SHEET_NAME);
  if (!summarySheet) {
    summarySheet = ss.insertSheet(CONFIG.SUMMARY_SHEET_NAME, 1);
  }
  summarySheet.clear();

  const summaryHeaders = ['類別', '已送出筆數', '平均分數 (已送出)'];
  summarySheet.appendRow(summaryHeaders);
  summarySheet.getRange(1, 1, 1, summaryHeaders.length).setBackground('#34495e').setFontColor('#ffffff').setFontWeight('bold');

  // 取出不重複類別並寫入公式
  const categories = [...new Set(CONFIG.INITIAL_DATA.map(r => r[3]))];
  categories.forEach((cat, index) => {
    const rowIdx = index + 2;
    summarySheet.appendRow([
      cat,
      `=COUNTIFS(${CONFIG.MASTER_SHEET_NAME}!D:D, A${rowIdx}, ${CONFIG.MASTER_SHEET_NAME}!H:H, "已送出")`,
      `=IFERROR(AVERAGEIFS(${CONFIG.MASTER_SHEET_NAME}!F:F, ${CONFIG.MASTER_SHEET_NAME}!D:D, A${rowIdx}, ${CONFIG.MASTER_SHEET_NAME}!H:H, "已送出"), 0)`
    ]);
  });

  // 格式美化
  masterSheet.autoResizeColumns(1, headers.length);
  summarySheet.autoResizeColumns(1, summaryHeaders.length);

  SpreadsheetApp.getUi().alert('總表與統計表已初始化完成！');
}

// ==========================================
// 2. 建立評審分表並寄出邀請信
// ==========================================
function createReviewerSheetsAndSendInvites() {
  const ss = getMasterSpreadsheet_();
  const masterSheet = ss.getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const data = masterSheet.getDataRange().getValues();

  if (data.length <= 1) {
    SpreadsheetApp.getUi().alert('總表無資料，請先執行初始化。');
    return;
  }

  // 依照評審信箱分組
  const reviewerMap = {};
  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    const reviewerEmail = row[4];
    if (!reviewerMap[reviewerEmail]) {
      reviewerMap[reviewerEmail] = {
        sheetId: row[8],
        rows: []
      };
    }
    reviewerMap[reviewerEmail].rows.push({
      rowIndex: i + 1,
      caseId: row[0],
      dept: row[1],
      device: row[2],
      category: row[3],
      score: row[5],
      comment: row[6],
      status: row[7]
    });
  }

  const webAppUrl = ScriptApp.getService().getUrl();

  for (const email in reviewerMap) {
    const info = reviewerMap[email];
    let reviewerSpreadsheet;

    // 若尚未建立分表則新建
    if (!info.sheetId) {
      reviewerSpreadsheet = SpreadsheetApp.create(`【設備補助審查】專用評分表 - ${email}`);
      const newSheetId = reviewerSpreadsheet.getId();
      const newSheetUrl = reviewerSpreadsheet.getUrl();

      // 分類建立工作表
      const catMap = {};
      info.rows.forEach(r => {
        if (!catMap[r.category]) catMap[r.category] = [];
        catMap[r.category].push(r);
      });

      let isFirstSheet = true;
      for (const cat in catMap) {
        let ws;
        if (isFirstSheet) {
          ws = reviewerSpreadsheet.getActiveSheet();
          ws.setName(cat);
          isFirstSheet = false;
        } else {
          ws = reviewerSpreadsheet.insertSheet(cat);
        }

        // 建立表頭
        const headers = ['案件編號', '申請單位', '設備名稱', '類別', '評審信箱', '分數 (必填 0~100)', '審查意見 (選填)', '送出狀態'];
        ws.appendRow(headers);
        ws.getRange(1, 1, 1, headers.length).setBackground('#2980b9').setFontColor('#ffffff').setFontWeight('bold');

        // 填入資料列
        const rowsToAdd = catMap[cat].map(item => [
          item.caseId, item.dept, item.device, item.category, email, item.score, item.comment, item.status
        ]);
        rowsToAdd.forEach(r => ws.appendRow(r));

        const numRows = rowsToAdd.length;

        // 設定資料驗證：分數必須為 0 到 100 之整數
        const scoreRange = ws.getRange(2, 6, numRows, 1);
        const scoreRule = SpreadsheetApp.newDataValidation()
          .requireNumberBetween(0, 100)
          .setAllowInvalid(false)
          .setHelpText('請輸入 0 至 100 的整數分數')
          .build();
        scoreRange.setDataValidation(scoreRule);

        // 保護工作表：僅開放 F 欄（分數）與 G 欄（意見）供評審編輯
        const protection = ws.protect().setDescription(`鎖定唯讀欄位 - ${cat}`);
        protection.setUnprotectedRanges([
          ws.getRange(2, 6, numRows, 1),
          ws.getRange(2, 7, numRows, 1)
        ]);

        ws.autoResizeColumns(1, headers.length);
      }

      // 權限指派：先給予評審 Editor 編輯權限
      try {
        reviewerSpreadsheet.addEditor(email);
      } catch (e) {
        Logger.log(`指派權限給 ${email} 失敗: ` + e.message);
      }

      // 回寫分表 ID 與連結至總表
      info.rows.forEach(r => {
        masterSheet.getRange(r.rowIndex, 9).setValue(newSheetId);
        masterSheet.getRange(r.rowIndex, 10).setValue(newSheetUrl);
      });

      info.sheetId = newSheetId;
      info.sheetUrl = newSheetUrl;
    } else {
      reviewerSpreadsheet = SpreadsheetApp.openById(info.sheetId);
      info.sheetUrl = reviewerSpreadsheet.getUrl();
    }

    // 發送邀請信
    sendInviteEmail_(email, info.rows, info.sheetUrl, webAppUrl);
  }

  SpreadsheetApp.getUi().alert('評審專用分表已建置完成，邀請信已發送！');
}

// 輔助函式：發送邀請信
function sendInviteEmail_(email, caseRows, sheetUrl, webAppUrl) {
  const caseListText = caseRows.map(c => `・案件編號：${c.caseId} ｜ 設備名稱：${c.device}（${c.category}）`).join('\n');
  const submitUrl = `${webAppUrl}?reviewer=${encodeURIComponent(email)}`;

  const subject = '【設備補助審查通知】評審專用評分表與填寫指引';
  const body = `您好：

感謝您協助本次設備補助審查，以下為指派給您的案件清單：

${caseListText}

請點擊下方專屬評分表連結進行審查評分：
試算表連結：${sheetUrl}

【注意事項】
1. 評審表內已依「類別」分頁，請切換各分頁完成評分。
2. 「分數」為 0~100 之整數（必填），「審查意見」可選填。
3. 全數案件評分完成後，請點擊下方「確認送出」連結送出。一旦送出後系統將立即鎖定為唯讀狀態不可再修改：
送出連結：${submitUrl}

感謝您的辛勞！`;

  try {
    MailApp.sendEmail(email, subject, body);
  } catch (err) {
    Logger.log(`寄送邀請信至 ${email} 失敗: ` + err.message);
  }
}

// ==========================================
// 3. 同步排程 (每 10 分鐘)
// ==========================================
function enablePeriodicSync() {
  disablePeriodicSync(); // 避免重複建立
  ScriptApp.newTrigger(CONFIG.SYNC_TRIGGER_FUNCTION)
    .timeBased()
    .everyMinutes(10)
    .create();
  SpreadsheetApp.getUi().alert('已成功啟用每 10 分鐘自動同步排程！');
}

function disablePeriodicSync() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(t => {
    if (t.getHandlerFunction() === CONFIG.SYNC_TRIGGER_FUNCTION) {
      ScriptApp.deleteTrigger(t);
    }
  });
}

// 同步所有評審填寫內容回總表
function syncAllReviewersProgress() {
  const ss = getMasterSpreadsheet_();
  const masterSheet = ss.getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const data = masterSheet.getDataRange().getValues();

  // 取得各分表 ID
  const sheetIdMap = {};
  for (let i = 1; i < data.length; i++) {
    const reviewerEmail = data[i][4];
    const sheetId = data[i][8];
    if (sheetId && !sheetIdMap[reviewerEmail]) {
      sheetIdMap[reviewerEmail] = sheetId;
    }
  }

  // 逐一讀取評審分表進度
  for (const email in sheetIdMap) {
    try {
      const reviewerSs = SpreadsheetApp.openById(sheetIdMap[email]);
      const sheets = reviewerSs.getSheets();
      const reviewerDataMap = {}; // key: caseId, value: { score, comment, status }

      sheets.forEach(sh => {
        const rows = sh.getDataRange().getValues();
        for (let r = 1; r < rows.length; r++) {
          const caseId = rows[r][0];
          const score = rows[r][5];
          const comment = rows[r][6];
          const status = rows[r][7];
          if (caseId) {
            reviewerDataMap[caseId] = { score, comment, status };
          }
        }
      });

      // 回寫回總表
      for (let i = 1; i < data.length; i++) {
        const mCaseId = data[i][0];
        const mEmail = data[i][4];
        if (mEmail === email && reviewerDataMap[mCaseId]) {
          const update = reviewerDataMap[mCaseId];
          if (update.score !== '') masterSheet.getRange(i + 1, 6).setValue(update.score);
          masterSheet.getRange(i + 1, 7).setValue(update.comment || '');
          if (update.status === '已送出') {
            masterSheet.getRange(i + 1, 8).setValue('已送出');
          }
        }
      }
    } catch (e) {
      Logger.log(`同步評審 ${email} 進度失敗: ` + e.message);
    }
  }
}

// ==========================================
// 4. Web App 入口與送出確認 (doGet & 處理送出)
// ==========================================
function doGet(e) {
  const reviewerEmail = e.parameter.reviewer;
  if (!reviewerEmail) {
    return HtmlService.createHtmlOutput('<h3>無效的存取連結，未提供評審識別參數。</h3>');
  }

  const ss = getMasterSpreadsheet_();
  const masterSheet = ss.getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const data = masterSheet.getDataRange().getValues();

  let reviewerSheetId = '';
  let reviewerSheetUrl = '';
  const cases = [];

  for (let i = 1; i < data.length; i++) {
    if (data[i][4] === reviewerEmail) {
      reviewerSheetId = data[i][8];
      reviewerSheetUrl = data[i][9];
      cases.push({
        caseId: data[i][0],
        dept: data[i][1],
        device: data[i][2],
        category: data[i][3],
        score: data[i][5],
        comment: data[i][6],
        status: data[i][7]
      });
    }
  }

  if (cases.length === 0) {
    return HtmlService.createHtmlOutput(`<h3>查無評審「${reviewerEmail}」的指派案件。</h3>`);
  }

  // 判斷是否已經送出
  const isAllSubmitted = cases.every(c => c.status === '已送出');

  // 生成 HTML 頁面
  return HtmlService.createHtmlOutput(renderHtmlUI_(reviewerEmail, reviewerSheetUrl, cases, isAllSubmitted))
    .setTitle('設備補助審查 - 確認送出')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// 評審點擊「確認送出」呼叫的伺服器端方法
function processReviewerFinalSubmit(reviewerEmail) {
  const ss = getMasterSpreadsheet_();
  const masterSheet = ss.getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const data = masterSheet.getDataRange().getValues();

  let reviewerSheetId = '';
  for (let i = 1; i < data.length; i++) {
    if (data[i][4] === reviewerEmail) {
      reviewerSheetId = data[i][8];
      break;
    }
  }

  if (!reviewerSheetId) {
    throw new Error('找不到對應的分表記錄。');
  }

  // 1. 讀取評審分表資料，進行完整性驗證
  const reviewerSs = SpreadsheetApp.openById(reviewerSheetId);
  const sheets = reviewerSs.getSheets();
  const items = [];

  sheets.forEach(sh => {
    const rows = sh.getDataRange().getValues();
    for (let r = 1; r < rows.length; r++) {
      const caseId = rows[r][0];
      const device = rows[r][2];
      const score = rows[r][5];
      const comment = rows[r][6];
      if (caseId) {
        items.push({ sheet: sh, rowIdx: r + 1, caseId, device, score, comment });
      }
    }
  });

  // 驗證每一筆的分數是否為 0~100 整數
  for (const item of items) {
    if (item.score === '' || item.score === null || isNaN(item.score)) {
      throw new Error(`案件【${item.caseId} - ${item.device}】分數尚未填寫，請填妥後再送出。`);
    }
    const num = Number(item.score);
    if (!Number.isInteger(num) || num < 0 || num > 100) {
      throw new Error(`案件【${item.caseId} - ${item.device}】分數須為 0 到 100 的整數。`);
    }
  }

  // 2. 將評審分表內各列狀態標註為「已送出」
  items.forEach(item => {
    item.sheet.getRange(item.rowIdx, 8).setValue('已送出');
  });

  // 3. 立即回寫總表
  for (let i = 1; i < data.length; i++) {
    const mCaseId = data[i][0];
    const mEmail = data[i][4];
    if (mEmail === reviewerEmail) {
      const match = items.find(it => it.caseId === mCaseId);
      if (match) {
        masterSheet.getRange(i + 1, 6).setValue(match.score);
        masterSheet.getRange(i + 1, 7).setValue(match.comment || '');
        masterSheet.getRange(i + 1, 8).setValue('已送出');
      }
    }
  }

  // 4. 將評審權限轉為 Viewer（僅供檢視，無法修改）
  try {
    reviewerSs.removeEditor(reviewerEmail);
    reviewerSs.addViewer(reviewerEmail);
  } catch (err) {
    Logger.log(`降評審權限為 Viewer 警告: ` + err.message);
  }

  return '審查分數已成功送出！檔案已轉為唯讀檢視狀態。';
}

// 輔助函式：取得主試算表
function getMasterSpreadsheet_() {
  const id = PropertiesService.getScriptProperties().getProperty(CONFIG.PROP_MASTER_ID);
  if (id) {
    try {
      return SpreadsheetApp.openById(id);
    } catch (e) {
      // 容錯
    }
  }
  return SpreadsheetApp.getActiveSpreadsheet();
}

// 輔助函式：產生送出頁面 HTML
function renderHtmlUI_(email, sheetUrl, cases, isAllSubmitted) {
  const caseRowsHtml = cases.map(c => `
    <tr>
      <td>${c.caseId}</td>
      <td>${c.dept}</td>
      <td>${c.device}</td>
      <td>${c.category}</td>
      <td>${c.score !== '' ? c.score : '<span style="color:red;">未填</span>'}</td>
      <td>${c.comment || '-'}</td>
      <td><span class="badge ${c.status === '已送出' ? 'badge-success' : 'badge-warning'}">${c.status}</span></td>
    </tr>
  `).join('');

  return `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8">
    <title>設備補助評審確認送出</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f8f9fa; padding: 25px; color: #333; }
      .container { max-width: 850px; margin: 0 auto; background: #fff; padding: 30px; border-radius: 8px; box-shadow: 0 2px 10px rgba(0,0,0,0.08); }
      h2 { margin-top: 0; color: #2c3e50; border-bottom: 2px solid #ecf0f1; padding-bottom: 12px; }
      .meta { margin-bottom: 20px; font-size: 15px; }
      table { width: 100%; border-collapse: collapse; margin-top: 15px; margin-bottom: 25px; }
      th, td { border: 1px solid #e2e8f0; padding: 10px; text-align: left; font-size: 14px; }
      th { background-color: #edf2f7; color: #4a5568; }
      .badge { display: inline-block; padding: 3px 8px; border-radius: 4px; font-size: 12px; font-weight: bold; }
      .badge-warning { background-color: #feebc8; color: #c05621; }
      .badge-success { background-color: #c6f6d5; color: #22543d; }
      .btn { background: #3182ce; color: #fff; border: none; padding: 12px 24px; font-size: 16px; border-radius: 5px; cursor: pointer; font-weight: bold; }
      .btn:hover { background: #2b6cb0; }
      .btn:disabled { background: #a0aec0; cursor: not-allowed; }
      .notice { background: #ebf8ff; border-left: 4px solid #3182ce; padding: 12px; margin-bottom: 20px; font-size: 14px; }
      .lock-msg { background: #def7ec; border-left: 4px solid #31c48d; padding: 12px; margin-bottom: 20px; font-weight: bold; color: #03543f; }
    </style>
  </head>
  <body>
    <div class="container">
      <h2>設備補助案件審查送出確認</h2>
      <div class="meta">
        <strong>評審信箱：</strong> ${email}<br>
        <strong>專用分表：</strong> <a href="${sheetUrl}" target="_blank">點此開啟我的評分試算表</a>
      </div>

      ${isAllSubmitted ? 
        `<div class="lock-msg">您已完成本次審查送出！資料已全面鎖定為唯讀狀態，感謝您的協助。</div>` :
        `<div class="notice">
          請確認以下各案件之分數與意見。送出前請確保所有案件「分數」皆已填寫（0~100 分整數）。<br>
          <strong>注意：送出後將轉為唯讀模式，不可再作變更。</strong>
         </div>`
      }

      <table>
        <thead>
          <tr>
            <th>案件編號</th>
            <th>申請單位</th>
            <th>設備名稱</th>
            <th>類別</th>
            <th>分數</th>
            <th>審查意見</th>
            <th>狀態</th>
          </tr>
        </thead>
        <tbody>
          ${caseRowsHtml}
        </tbody>
      </table>

      ${!isAllSubmitted ? `
        <button id="submitBtn" class="btn" onclick="submitReview()">確認送出審查</button>
        <div id="msg" style="margin-top:15px; font-weight:bold;"></div>
      ` : ''}
    </div>

    <script>
      function submitReview() {
        var btn = document.getElementById('submitBtn');
        var msg = document.getElementById('msg');
        btn.disabled = true;
        btn.innerText = '正在驗證並送出...';
        msg.innerText = '';
        msg.style.color = '#333';

        google.script.run
          .withSuccessHandler(function(response) {
            msg.style.color = 'green';
            msg.innerText = response;
            setTimeout(function() { location.reload(); }, 1500);
          })
          .withFailureHandler(function(err) {
            btn.disabled = false;
            btn.innerText = '確認送出審查';
            msg.style.color = 'red';
            msg.innerText = err.message;
          })
          .processReviewerFinalSubmit('${email}');
      }
    </script>
  </body>
  </html>
  `;
}
