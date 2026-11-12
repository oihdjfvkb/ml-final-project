/**
 * 校園空間設備檢查管理系統
 * 模式：Sync（分發並持續同步）
 * 包含：總表初始化、分派分表、定時10分鐘同步、確認送出鎖定唯讀、依空間統計報表。
 */

// ================= 全域常數設定 =================
const CONFIG = {
  MAIN_SHEET_NAME: '設備檢查總表',
  STATS_SHEET_NAME: '空間統計分析',
  TRIGGER_FUNC_NAME: 'scheduledSync',
  COLUMNS: [
    '設備編號',
    '空間名稱',
    '設備名稱',
    '負責人信箱',
    '檢查結果',
    '安全分數',
    '異常說明',
    '送出狀態'
  ],
  INITIAL_DATA: [
    ['E01', '圖書館', '滅火器', 'inspector-a@example.com', '', '', '', '未送出'],
    ['E01', '體育館', '滅火器', 'inspector-b@example.com', '', '', '', '未送出'],
    ['E02', '圖書館', '消防燈', 'inspector-a@example.com', '', '', '', '未送出'],
    ['E03', '體育館', '消防燈', 'inspector-b@example.com', '', '', '', '未送出']
  ]
};

// ================= 選單建立 =================
function onOpen() {
  const ui = SpreadsheetApp.getUi();
  ui.createMenu('校園設備檢查管理')
    .addItem('1. 建立示範總表與初始資料', 'setupMainSheet')
    .addItem('2. 建立分表、發送邀請並啟用 10 分鐘同步', 'deployAndInvite')
    .addItem('3. 立即手動同步所有分表資料', 'syncDataFromChildSheets')
    .addItem('4. 更新空間統計分析報表', 'updateSummarySheet')
    .addSeparator()
    .addItem('【評審測試】開啟確認送出作業面板', 'openSubmitPanel')
    .addItem('【系統維護】清除定時同步觸發器', 'removeTriggers')
    .addToUi();
}

// ================= 1. 初始化示範總表 =================
function setupMainSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(CONFIG.MAIN_SHEET_NAME);
  
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG.MAIN_SHEET_NAME, 0);
  } else {
    sheet.clear();
  }

  // 寫入標題
  sheet.getRange(1, 1, 1, CONFIG.COLUMNS.length)
       .setValues([CONFIG.COLUMNS])
       .setBackground('#1B365D')
       .setFontColor('#FFFFFF')
       .setFontWeight('bold')
       .setHorizontalAlignment('center');

  // 寫入初始資料
  sheet.getRange(2, 1, CONFIG.INITIAL_DATA.length, CONFIG.COLUMNS.length)
       .setValues(CONFIG.INITIAL_DATA)
       .setHorizontalAlignment('center');

  // 設定檢查結果下拉選單
  const ruleResult = SpreadsheetApp.newDataValidation()
    .requireValueInList(['正常', '異常'], true)
    .build();
  sheet.getRange(2, 5, CONFIG.INITIAL_DATA.length, 1).setDataValidation(ruleResult);

  // 設定安全分數 0~100 整數限制
  const ruleScore = SpreadsheetApp.newDataValidation()
    .requireNumberBetween(0, 100)
    .setAllowInvalid(false)
    .setHelpText('請輸入 0 到 100 的整數分數')
    .build();
  sheet.getRange(2, 6, CONFIG.INITIAL_DATA.length, 1).setDataValidation(ruleScore);

  sheet.autoResizeColumns(1, CONFIG.COLUMNS.length);
  updateSummarySheet();

  SpreadsheetApp.getUi().alert('初始化完成！已建立總表及初始示範假資料。');
}

// ================= 2. 建立分表、發送邀請並設定排程 =================
function deployAndInvite() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(CONFIG.MAIN_SHEET_NAME);
  if (!sheet) {
    SpreadsheetApp.getUi().alert('找不到總表，請先執行「1. 建立示範總表與初始資料」');
    return;
  }

  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) {
    SpreadsheetApp.getUi().alert('總表中沒有資料！');
    return;
  }

  // 依負責人分組
  const inspectorMap = {};
  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    const inspector = row[3]; // 負責人信箱
    const space = row[1];     // 空間名稱
    if (!inspector) continue;

    if (!inspectorMap[inspector]) {
      inspectorMap[inspector] = {};
    }
    if (!inspectorMap[inspector][space]) {
      inspectorMap[inspector][space] = [];
    }
    inspectorMap[inspector][space].push({
      code: row[0],
      name: row[2],
      result: row[4],
      score: row[5],
      note: row[6],
      status: row[7] || '未送出'
    });
  }

  const props = PropertiesService.getScriptProperties();
  const assignedSpreadsheets = {};

  // 為每位檢查人員建立獨立檔案
  for (const email in inspectorMap) {
    const newSS = SpreadsheetApp.create(`校園設備檢查表 - ${email}`);
    const fileId = newSS.getId();
    assignedSpreadsheets[email] = fileId;

    const spaces = inspectorMap[email];
    let isFirstSheet = true;
    let emailDetailList = [];

    for (const spaceName in spaces) {
      let subSheet;
      if (isFirstSheet) {
        subSheet = newSS.getActiveSheet();
        subSheet.setName(spaceName);
        isFirstSheet = false;
      } else {
        subSheet = newSS.insertSheet(spaceName);
      }

      // 寫入標題
      subSheet.getRange(1, 1, 1, CONFIG.COLUMNS.length)
        .setValues([CONFIG.COLUMNS])
        .setBackground('#2E5B88')
        .setFontColor('#FFFFFF')
        .setFontWeight('bold')
        .setHorizontalAlignment('center');

      // 寫入該空間的檢查項目
      const items = spaces[spaceName];
      const rows = items.map(item => {
        emailDetailList.push(`• 空間：${spaceName} | 設備編號：${item.code} (${item.name})`);
        return [item.code, spaceName, item.name, email, item.result, item.score, item.note, item.status];
      });

      subSheet.getRange(2, 1, rows.length, CONFIG.COLUMNS.length)
        .setValues(rows)
        .setHorizontalAlignment('center');

      // 資料驗證
      const ruleResult = SpreadsheetApp.newDataValidation()
        .requireValueInList(['正常', '異常'], true)
        .build();
      subSheet.getRange(2, 5, rows.length, 1).setDataValidation(ruleResult);

      const ruleScore = SpreadsheetApp.newDataValidation()
        .requireNumberBetween(0, 100)
        .setAllowInvalid(false)
        .setHelpText('請填入 0 至 100 之整數安全分數')
        .build();
      subSheet.getRange(2, 6, rows.length, 1).setDataValidation(ruleScore);

      // 設定權限保護：鎖定唯讀欄位（1~4 欄及第 8 欄），僅開放 5~7 欄供檢查人員填寫
      const protection = subSheet.protect().setDescription(`空間 ${spaceName} 填寫保護`);
      // 解除保護可編輯範圍（檢查結果、安全分數、異常說明）
      const editableRange = subSheet.getRange(2, 5, rows.length, 3);
      protection.setUnprotectedRanges([editableRange]);

      subSheet.autoResizeColumns(1, CONFIG.COLUMNS.length);
    }

    // 發送邀請通知信
    const fileUrl = newSS.getUrl();
    const subject = `【校園設備檢查任務分派】您的檢查清單已建立`;
    const body = `您好：\n\n您已被分派校園設備安全檢查任務，分派項目如下：\n\n` +
      emailDetailList.join('\n') +
      `\n\n請點擊下方專屬試算表連結進行檢查並填寫：\n${fileUrl}\n\n` +
      `注意事項：\n1. 每人只看負責項目。\n2. 檢查結果（正常/異常）與安全分數（0~100）為必填。\n3. 送出後將自動轉為唯讀鎖定不可再修改，但仍可隨時查閱。\n4. 系統每 10 分鐘自動同步至總表。`;

    try {
      MailApp.sendEmail(email, subject, body);
    } catch (e) {
      console.warn(`通知信寄送失敗（可能為示範假信箱：${email}）: ` + e.message);
    }
  }

  // 記錄已建立的分表 ID
  props.setProperty('ASSIGNED_FILES', JSON.stringify(assignedSpreadsheets));

  // 設定 10 分鐘定時同步觸發器
  setupSyncTrigger();

  SpreadsheetApp.getUi().alert(
    '分派與排程啟用成功！\n' +
    '1. 已為每位檢查人員建立專屬分表並按空間分頁。\n' +
    '2. 已寄發邀請通知信（列出空間與設備編號）。\n' +
    '3. 已啟用每 10 分鐘自動同步至總表。'
  );
}

// ================= 3. 設定每 10 分鐘 Trigger =================
function setupSyncTrigger() {
  removeTriggers();
  ScriptApp.newTrigger(CONFIG.TRIGGER_FUNC_NAME)
    .timeBased()
    .everyMinutes(10)
    .create();
}

function scheduledSync() {
  syncDataFromChildSheets(true);
}

function removeTriggers() {
  const triggers = ScriptApp.getProjectTriggers();
  for (let i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === CONFIG.TRIGGER_FUNC_NAME) {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
}

// ================= 4. 同步各分表資料回總表 =================
function syncDataFromChildSheets(isSilent = false) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const mainSheet = ss.getSheetByName(CONFIG.MAIN_SHEET_NAME);
  if (!mainSheet) return;

  const props = PropertiesService.getScriptProperties();
  const rawAssigned = props.getProperty('ASSIGNED_FILES');
  if (!rawAssigned) {
    if (!isSilent) SpreadsheetApp.getUi().alert('目前尚無已建立的分表清單！');
    return;
  }

  const assignedSpreadsheets = JSON.parse(rawAssigned);
  const mainData = mainSheet.getDataRange().getValues();

  // 建立複合鍵對映索引 (設備編號 + __ + 空間名稱)
  const mainMap = {};
  for (let r = 1; r < mainData.length; r++) {
    const key = `${mainData[r][0]}__${mainData[r][1]}`;
    mainMap[key] = {
      rowIndex: r + 1,
      currentStatus: mainData[r][7]
    };
  }

  let updatedCount = 0;

  for (const email in assignedSpreadsheets) {
    const fileId = assignedSpreadsheets[email];
    try {
      const childSS = SpreadsheetApp.openById(fileId);
      const childSheets = childSS.getSheets();

      for (let s = 0; s < childSheets.length; s++) {
        const cSheet = childSheets[s];
        const cData = cSheet.getDataRange().getValues();
        if (cData.length <= 1) continue;

        for (let r = 1; r < cData.length; r++) {
          const row = cData[r];
          const code = row[0];
          const space = row[1];
          const result = row[4];
          const score = row[5];
          const note = row[6];
          const status = row[7] || '未送出';
          const key = `${code}__${space}`;

          if (mainMap[key]) {
            // 主管總表若已是「已送出」狀態，則鎖定不可再覆蓋修改
            if (mainMap[key].currentStatus === '已送出') {
              continue;
            }

            const targetRow = mainMap[key].rowIndex;
            mainSheet.getRange(targetRow, 5, 1, 4).setValues([[result, score, note, status]]);
            updatedCount++;
          }
        }
      }
    } catch (err) {
      console.error(`同步檔案 ${fileId} 發生錯誤: ` + err.message);
    }
  }

  updateSummarySheet();

  if (!isSilent) {
    SpreadsheetApp.getUi().alert(`同步完成！共更新/檢查了 ${updatedCount} 筆資料。`);
  }
}

// ================= 5. 確認送出邏輯（完整驗證與完全唯讀鎖定） =================
function submitInspection(targetEmail) {
  const props = PropertiesService.getScriptProperties();
  const rawAssigned = props.getProperty('ASSIGNED_FILES');
  if (!rawAssigned) {
    throw new Error('找不到已分派的檔案記錄！');
  }

  const assignedSpreadsheets = JSON.parse(rawAssigned);
  const fileId = assignedSpreadsheets[targetEmail];
  if (!fileId) {
    throw new Error(`找不到 ${targetEmail} 的分表檔案！`);
  }

  const childSS = SpreadsheetApp.openById(fileId);
  const childSheets = childSS.getSheets();

  // 1. 欄位驗證：檢查結果（正常/異常）、安全分數（0~100整數）為必填
  for (let s = 0; s < childSheets.length; s++) {
    const cSheet = childSheets[s];
    const data = cSheet.getDataRange().getValues();
    for (let r = 1; r < data.length; r++) {
      const code = data[r][0];
      const space = data[r][1];
      const result = String(data[r][4]).trim();
      const score = data[r][5];

      if (result !== '正常' && result !== '異常') {
        throw new Error(`驗證失敗：工作表「${cSheet.getName()}」第 ${r + 1} 列 (${code}) 之「檢查結果」必須填寫「正常」或「異常」！`);
      }

      if (score === '' || isNaN(score) || !Number.isInteger(Number(score)) || Number(score) < 0 || Number(score) > 100) {
        throw new Error(`驗證失敗：工作表「${cSheet.getName()}」第 ${r + 1} 列 (${code}) 之「安全分數」必須為 0 到 100 之整數！`);
      }
    }
  }

  // 2. 通過驗證：更新狀態為「已送出」並將分表完全鎖定為唯讀（不可修改但可查閱）
  for (let s = 0; s < childSheets.length; s++) {
    const cSheet = childSheets[s];
    const lastRow = cSheet.getLastRow();
    if (lastRow > 1) {
      cSheet.getRange(2, 8, lastRow - 1, 1).setValue('已送出');
    }

    // 清除舊保護並設為全頁面唯讀
    const oldProtections = cSheet.getProtections(SpreadsheetApp.ProtectionType.SHEET);
    for (let i = 0; i < oldProtections.length; i++) {
      oldProtections[i].remove();
    }
    const finalProtection = cSheet.protect().setDescription('已確認送出，全表鎖定唯讀');
    finalProtection.setWarningOnly(false);
    
    // 移除所有人編輯權限（除了建立者/擁有者），達成送出後不能再改
    const editors = finalProtection.getEditors();
    if (editors.length > 0) {
      finalProtection.removeEditors(editors);
    }
  }

  // 3. 立即回寫總表
  syncDataFromChildSheets(true);

  return `${targetEmail} 的設備檢查已成功確認送出！\n檔案已完全轉為唯讀鎖定，總表進度與統計已更新。`;
}

// ================= 6. 空間統計分析報表 =================
function updateSummarySheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const mainSheet = ss.getSheetByName(CONFIG.MAIN_SHEET_NAME);
  if (!mainSheet) return;

  let statsSheet = ss.getSheetByName(CONFIG.STATS_SHEET_NAME);
  if (!statsSheet) {
    statsSheet = ss.insertSheet(CONFIG.STATS_SHEET_NAME, 1);
  } else {
    statsSheet.clear();
  }

  const data = mainSheet.getDataRange().getValues();
  const statsHeaders = ['空間名稱', '已送出異常筆數', '已送出平均安全分數', '統計狀態說明'];

  statsSheet.getRange(1, 1, 1, statsHeaders.length)
    .setValues([statsHeaders])
    .setBackground('#005A36')
    .setFontColor('#FFFFFF')
    .setFontWeight('bold')
    .setHorizontalAlignment('center');

  if (data.length <= 1) return;

  const spaceAgg = {};
  for (let r = 1; r < data.length; r++) {
    const row = data[r];
    const space = row[1];
    const result = row[4];
    const score = row[5];
    const status = row[7];

    if (!space) continue;

    if (!spaceAgg[space]) {
      spaceAgg[space] = { abnormalCount: 0, scoreSum: 0, submittedCount: 0 };
    }

    // 依需求統計「已送出」的資料
    if (status === '已送出') {
      spaceAgg[space].submittedCount++;
      if (result === '異常') {
        spaceAgg[space].abnormalCount++;
      }
      if (score !== '' && !isNaN(score)) {
        spaceAgg[space].scoreSum += Number(score);
      }
    }
  }

  const summaryRows = [];
  for (const space in spaceAgg) {
    const stat = spaceAgg[space];
    const avgScore = stat.submittedCount > 0 
      ? (stat.scoreSum / stat.submittedCount).toFixed(1) 
      : '無已送出數據';
    
    summaryRows.push([
      space,
      stat.abnormalCount,
      avgScore,
      `已送出 ${stat.submittedCount} 筆`
    ]);
  }

  if (summaryRows.length > 0) {
    statsSheet.getRange(2, 1, summaryRows.length, statsHeaders.length)
      .setValues(summaryRows)
      .setHorizontalAlignment('center');
  }

  statsSheet.autoResizeColumns(1, statsHeaders.length);
}

// ================= 7. 評審與測試專用作業面板 (HTML) =================
function openSubmitPanel() {
  const htmlOutput = HtmlService.createHtmlOutput(getSubmitPanelHtml())
    .setTitle('檢查人員確認送出模擬作業')
    .setWidth(450);
  SpreadsheetApp.getUi().showSidebar(htmlOutput);
}

function getInspectorsList() {
  const props = PropertiesService.getScriptProperties();
  const rawAssigned = props.getProperty('ASSIGNED_FILES');
  if (!rawAssigned) return [];
  const assigned = JSON.parse(rawAssigned);
  return Object.keys(assigned).map(email => ({
    email: email,
    fileId: assigned[email]
  }));
}

function getSubmitPanelHtml() {
  return `
    <!DOCTYPE html>
    <html>
      <head>
        <base target="_top">
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 15px; color: #333; }
          .card { background: #f8f9fa; border: 1px solid #dee2e6; border-radius: 6px; padding: 12px; margin-bottom: 15px; }
          .btn { background: #0066cc; color: #fff; border: none; padding: 8px 14px; border-radius: 4px; cursor: pointer; width: 100%; margin-top: 8px; font-weight: bold; }
          .btn:hover { background: #0052a3; }
          .btn-success { background: #28a745; }
          .btn-success:hover { background: #218838; }
          .info { font-size: 0.85em; color: #666; margin-top: 4px; line-height: 1.4; }
          #msg { margin-top: 10px; font-size: 0.9em; padding: 8px; border-radius: 4px; display: none; }
          .loading { display: none; color: #0066cc; font-size: 0.85em; margin-top: 5px; }
        </style>
      </head>
      <body>
        <h3>校園設備檢查確認送出</h3>
        <p class="info">評審或測試人員可在此選擇檢查人員，檢視分表連結並執行「確認送出」。系統將即時驗證必填規則、將分表鎖定唯讀，並更新總表統計。</p>
        
        <div id="inspectorContainer">載入檢查人員清單中...</div>
        <div id="loading" class="loading">處理中，請稍候...</div>
        <div id="msg"></div>

        <script>
          function loadInspectors() {
            google.script.run.withSuccessHandler(renderInspectors).getInspectorsList();
          }

          function renderInspectors(list) {
            const container = document.getElementById('inspectorContainer');
            if (!list || list.length === 0) {
              container.innerHTML = '<p class="info">尚未建立分表，請先點擊選單「2. 建立分表、發送邀請並啟用 10 分鐘同步」。</p>';
              return;
            }
            let html = '';
            list.forEach(item => {
              const fileUrl = 'https://docs.google.com/spreadsheets/d/' + item.fileId + '/edit';
              html += '<div class="card">';
              html += '<strong>' + item.email + '</strong><br>';
              html += '<a href="' + fileUrl + '" target="_blank" style="font-size:0.85em;">👉 開啟該員專屬檢查分表</a>';
              html += '<button class="btn btn-success" onclick="handleSubmit(\\'' + item.email + '\\')">確認送出 (' + item.email + ')</button>';
              html += '</div>';
            });
            container.innerHTML = html;
          }

          function handleSubmit(email) {
            document.getElementById('loading').style.display = 'block';
            document.getElementById('msg').style.display = 'none';
            google.script.run
              .withSuccessHandler(function(res) {
                document.getElementById('loading').style.display = 'none';
                const msg = document.getElementById('msg');
                msg.style.display = 'block';
                msg.style.background = '#d4edda';
                msg.style.color = '#155724';
                msg.innerText = res;
              })
              .withFailureHandler(function(err) {
                document.getElementById('loading').style.display = 'none';
                const msg = document.getElementById('msg');
                msg.style.display = 'block';
                msg.style.background = '#f8d7da';
                msg.style.color = '#721c24';
                msg.innerText = err.message;
              })
              .submitInspection(email);
          }

          loadInspectors();
        </script>
      </body>
    </html>
  `;
}
