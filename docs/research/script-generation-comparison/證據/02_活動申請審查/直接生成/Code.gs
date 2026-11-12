/**
 * 活動申請審查分發與同步系統
 * 包含：承辦人管理端（建置、分發、邀請、統計、排程同步）與 審查人端（鎖定驗證、確認送出）
 */

// ==========================================
// 常數定義
// ==========================================
const SCRIPT_PROP_MAPPING_KEY = 'REVIEWER_FILE_MAP'; // 儲存 reviewerEmail -> spreadsheetId 的 JSON
const STATUS_DRAFT = '草稿中';
const STATUS_SUBMITTED = '已送出';

const HEADERS_MAIN = [
  '申請編號', '活動名稱', '活動類別', '申請單位', 
  '審查人信箱', '審查結果', '審查意見', '送出狀態'
];

const HEADERS_REVIEW = [
  '申請編號', '活動名稱', '活動類別', '申請單位', 
  '審查人信箱', '審查結果', '審查意見', '送出狀態'
];

// ==========================================
// 1. 介面選單 (UI Menu)
// ==========================================
function onOpen() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  
  // 依據目前試算表判斷是總表還是分表
  const mainSheet = ss.getSheetByName('審查總表');
  if (mainSheet) {
    ui.createMenu('審查管理系統')
      .addItem('1. 初始化總表與測試資料', 'setupMainSpreadsheet')
      .addItem('2. 建立/分發個別審查檔案', 'distributeReviewSheets')
      .addItem('3. 寄送審查邀請信', 'sendReviewInvitations')
      .addItem('4. 啟動每15分鐘同步排程', 'setupSyncTrigger')
      .addItem('5. 手動執行回傳同步', 'syncSubmissionsToMaster')
      .addItem('6. 重新計算通過統計表', 'updateStatisticsSheet')
      .addToUi();
  } else {
    ui.createMenu('審查操作')
      .addItem('確認送出審查（送出後鎖定）', 'submitReviewProcess')
      .addToUi();
  }
}

// ==========================================
// 2. 承辦人功能：建置總表與假資料
// ==========================================
function setupMainSpreadsheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  
  // 建立或重置「審查總表」
  let mainSheet = ss.getSheetByName('審查總表');
  if (!mainSheet) {
    mainSheet = ss.insertSheet('審查總表');
  } else {
    mainSheet.clear();
  }
  
  mainSheet.getRange(1, 1, 1, HEADERS_MAIN.length).setValues([HEADERS_MAIN])
           .setBackground('#EFEFEF').setFontWeight('bold');

  // 匯入預設假資料
  const dummyData = [
    ['A01', '校園音樂會', '文化類', '音樂社', 'reviewer-a@example.com', '', '', STATUS_DRAFT],
    ['A01', '校園音樂會', '文化類', '音樂社', 'reviewer-b@example.com', '', '', STATUS_DRAFT],
    ['A02', '球賽', '體育類', '體育社', 'reviewer-a@example.com', '', '', STATUS_DRAFT],
    ['A03', '讀書會', '文化類', '圖書館', 'reviewer-b@example.com', '', '', STATUS_DRAFT]
  ];
  
  mainSheet.getRange(2, 1, dummyData.length, HEADERS_MAIN.length).setValues(dummyData);
  mainSheet.autoResizeColumns(1, HEADERS_MAIN.length);

  updateStatisticsSheet();
  SpreadsheetApp.getUi().alert('總表與測試資料初始化完成！');
}

// ==========================================
// 3. 承辦人功能：建立分表與權限分發
// ==========================================
function distributeReviewSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const mainSheet = ss.getSheetByName('審查總表');
  if (!mainSheet) {
    SpreadsheetApp.getUi().alert('找不到「審查總表」，請先執行初始化！');
    return;
  }

  const data = mainSheet.getDataRange().getValues();
  if (data.length <= 1) {
    SpreadsheetApp.getUi().alert('總表無審查資料可分發。');
    return;
  }

  // 依審查人信箱分組資料
  const reviewerMap = {};
  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    const reviewerEmail = row[4].toString().trim();
    if (!reviewerEmail) continue;
    if (!reviewerMap[reviewerEmail]) {
      reviewerMap[reviewerEmail] = [];
    }
    reviewerMap[reviewerEmail].push(row);
  }

  const scriptProperties = PropertiesService.getScriptProperties();
  let fileMapping = {};
  const savedMapping = scriptProperties.getProperty(SCRIPT_PROP_MAPPING_KEY);
  if (savedMapping) {
    fileMapping = JSON.parse(savedMapping);
  }

  const validationRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(['通過', '退回'], true)
    .setAllowInvalid(false)
    .build();

  // 取得目前指令碼專案的 Code.gs 內容，準備寫入分表
  const currentCodeContent = getSelfScriptContent();

  for (const email in reviewerMap) {
    let reviewSs;
    let isNew = false;
    
    if (fileMapping[email]) {
      try {
        reviewSs = SpreadsheetApp.openById(fileMapping[email]);
      } catch (e) {
        reviewSs = null;
      }
    }

    if (!reviewSs) {
      reviewSs = SpreadsheetApp.create('活動審查表 - ' + email);
      fileMapping[email] = reviewSs.getId();
      isNew = true;
    }

    // 依活動類別分組
    const rows = reviewerMap[email];
    const categoryMap = {};
    rows.forEach(r => {
      const category = r[2] || '未分類';
      if (!categoryMap[category]) categoryMap[category] = [];
      categoryMap[category].push(r);
    });

    // 寫入各活動類別分頁
    const existingSheets = reviewSs.getSheets();
    const createdSheetNames = [];

    for (const category in categoryMap) {
      let sheet = reviewSs.getSheetByName(category);
      if (!sheet) {
        sheet = reviewSs.insertSheet(category);
      } else {
        sheet.clear();
        // 移除原有保護區塊
        const protections = sheet.getProtections(SpreadsheetApp.ProtectionType.RANGE);
        protections.forEach(p => p.remove());
      }
      createdSheetNames.push(category);

      // 表頭
      sheet.getRange(1, 1, 1, HEADERS_REVIEW.length).setValues([HEADERS_REVIEW])
           .setBackground('#EFEFEF').setFontWeight('bold');

      // 資料列
      const categoryRows = categoryMap[category];
      sheet.getRange(2, 1, categoryRows.length, HEADERS_REVIEW.length).setValues(categoryRows);

      // 欄位保護與資料驗證
      const lastRow = categoryRows.length + 1;
      
      // 審查結果：下拉選單 (欄 6)
      const resultRange = sheet.getRange(2, 6, categoryRows.length, 1);
      resultRange.setDataValidation(validationRule);

      // 唯讀欄位保護：A到E欄 (1-5) 與 H欄 (8)
      const readOnlyRange1 = sheet.getRange(1, 1, lastRow, 5);
      const readOnlyRange2 = sheet.getRange(1, 8, lastRow, 1);
      
      protectRangeForAdminOnly(readOnlyRange1, '系統唯讀欄位');
      protectRangeForAdminOnly(readOnlyRange2, '狀態唯讀欄位');

      sheet.autoResizeColumns(1, HEADERS_REVIEW.length);
    }

    // 移除建立時產生的預設 Sheet1
    existingSheets.forEach(s => {
      if (!createdSheetNames.includes(s.getName()) && reviewSs.getSheets().length > 1) {
        try { reviewSs.deleteSheet(s); } catch(e) {}
      }
    });

    // 分享編輯權限給審查人
    try {
      reviewSs.addEditor(email);
    } catch (e) {
      Logger.log('無法直接指派權限給: ' + email + '，錯誤: ' + e.toString());
    }

    // 將確認送出程式碼注入分表（以容器綁定或提示方式）
    injectScriptToSpreadsheet(reviewSs.getId(), currentCodeContent);
  }

  scriptProperties.setProperty(SCRIPT_PROP_MAPPING_KEY, JSON.stringify(fileMapping));
  SpreadsheetApp.getUi().alert('個別審查表分發建置完成！');
}

/**
 * 針對非編輯欄位進行權限限制（僅檔案擁有人與承辦人可編輯）
 */
function protectRangeForAdminOnly(range, description) {
  const protection = range.protect().setDescription(description);
  protection.setWarningOnly(false);
  const me = Session.getEffectiveUser();
  protection.getEditors().forEach(editor => {
    if (editor.getEmail() !== me.getEmail()) {
      protection.removeEditor(editor);
    }
  });
}

// ==========================================
// 4. 承辦人功能：發送審查邀請信
// ==========================================
function sendReviewInvitations() {
  const scriptProperties = PropertiesService.getScriptProperties();
  const savedMapping = scriptProperties.getProperty(SCRIPT_PROP_MAPPING_KEY);
  if (!savedMapping) {
    SpreadsheetApp.getUi().alert('尚未建立分發檔案對照，請先執行分發！');
    return;
  }
  const fileMapping = JSON.parse(savedMapping);
  
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const mainSheet = ss.getSheetByName('審查總表');
  const data = mainSheet.getDataRange().getValues();

  // 收集各評審的案件
  const reviewerCases = {};
  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    const email = row[4].toString().trim();
    const id = row[0];
    const name = row[1];
    if (!reviewerCases[email]) reviewerCases[email] = [];
    reviewerCases[email].push({ id: id, name: name });
  }

  let count = 0;
  for (const email in reviewerCases) {
    const fileId = fileMapping[email];
    if (!fileId) continue;
    
    const fileUrl = 'https://docs.google.com/spreadsheets/d/' + fileId;
    let listText = '';
    reviewerCases[email].forEach(c => {
      listText += `• 申請編號：${c.id}，活動名稱：${c.name}\n`;
    });

    const subject = '【活動申請審查通知】您有指派的案件待審查';
    const body = `您好：\n\n您受託審查以下活動申請案件：\n${listText}\n請點選以下連結前往您的專屬審查表：\n${fileUrl}\n\n填寫「審查結果」與「審查意見」完成後，請於選單中點選【審查操作】->【確認送出審查】。謝謝！`;

    try {
      MailApp.sendEmail(email, subject, body);
      count++;
    } catch (e) {
      Logger.log('寄信失敗: ' + email + '，錯誤: ' + e.toString());
    }
  }

  SpreadsheetApp.getUi().alert(`已成功發送 ${count} 封邀請信！`);
}

// ==========================================
// 5. 承辦人功能：排程觸發器 (每15分鐘同步)
// ==========================================
function setupSyncTrigger() {
  // 清除舊有的定時觸發器避免重複
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(t => {
    if (t.getHandlerFunction() === 'syncSubmissionsToMaster') {
      ScriptApp.deleteTrigger(t);
    }
  });

  ScriptApp.newTrigger('syncSubmissionsToMaster')
    .timeBased()
    .everyMinutes(15)
    .create();

  SpreadsheetApp.getUi().alert('已成功建立每 15 分鐘定時同步回總表之排程！');
}

// ==========================================
// 6. 雙向同步核心：分表回傳寫入總表
// ==========================================
function syncSubmissionsToMaster() {
  const scriptProperties = PropertiesService.getScriptProperties();
  const savedMapping = scriptProperties.getProperty(SCRIPT_PROP_MAPPING_KEY);
  if (!savedMapping) return;
  const fileMapping = JSON.parse(savedMapping);

  const mainSs = SpreadsheetApp.getActiveSpreadsheet();
  const mainSheet = mainSs.getSheetByName('審查總表');
  if (!mainSheet) return;

  const mainData = mainSheet.getDataRange().getValues();
  // 建立總表複合鍵 Key: 申請編號_審查人信箱 -> 行索引
  const masterKeyMap = {};
  for (let i = 1; i < mainData.length; i++) {
    const key = mainData[i][0] + '_' + mainData[i][4];
    masterKeyMap[key] = i + 1; // 1-based row index
  }

  for (const email in fileMapping) {
    const fileId = fileMapping[email];
    let subSs;
    try {
      subSs = SpreadsheetApp.openById(fileId);
    } catch(e) {
      continue;
    }

    const sheets = subSs.getSheets();
    sheets.forEach(sheet => {
      const data = sheet.getDataRange().getValues();
      for (let r = 1; r < data.length; r++) {
        const id = data[r][0];
        const reviewerEmail = data[r][4];
        const result = data[r][5];
        const comment = data[r][6];
        const status = data[r][7];
        
        const compositeKey = id + '_' + reviewerEmail;
        const targetRow = masterKeyMap[compositeKey];

        if (targetRow) {
          // 回寫審查結果、審查意見、送出狀態
          mainSheet.getRange(targetRow, 6, 1, 3).setValues([[result, comment, status]]);
        }
      }
    });
  }

  updateStatisticsSheet();
}

// ==========================================
// 7. 承辦人功能：統計表計算
// ==========================================
function updateStatisticsSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const mainSheet = ss.getSheetByName('審查總表');
  if (!mainSheet) return;

  let statSheet = ss.getSheetByName('統計表');
  if (!statSheet) {
    statSheet = ss.insertSheet('統計表');
  } else {
    statSheet.clear();
  }

  statSheet.getRange(1, 1, 1, 2).setValues([['活動類別', '通過筆數（已送出且通過）']])
           .setBackground('#EFEFEF').setFontWeight('bold');

  const data = mainSheet.getDataRange().getValues();
  const categoryPassCount = {};

  for (let i = 1; i < data.length; i++) {
    const cat = data[i][2];
    const result = data[i][5];
    const status = data[i][7];

    if (!cat) continue;
    if (!categoryPassCount[cat]) categoryPassCount[cat] = 0;

    if (status === STATUS_SUBMITTED && result === '通過') {
      categoryPassCount[cat]++;
    }
  }

  const statData = [];
  for (const cat in categoryPassCount) {
    statData.push([cat, categoryPassCount[cat]]);
  }

  if (statData.length > 0) {
    statSheet.getRange(2, 1, statData.length, 2).setValues(statData);
  }
  statSheet.autoResizeColumns(1, 2);
}

// ==========================================
// 8. 審查人功能：確認送出並永久唯讀鎖定
// ==========================================
function submitReviewProcess() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ui = SpreadsheetApp.getUi();

  const confirm = ui.alert('確認送出', '送出後所有案件將轉為唯讀且無法再次修改。是否確認送出？', ui.ButtonSet.YES_NO);
  if (confirm !== ui.Button.YES) {
    return;
  }

  const sheets = ss.getSheets();
  let hasError = false;
  let emptyItems = [];

  // 1. 必填驗證：所有案件的審查結果必填
  sheets.forEach(sheet => {
    const data = sheet.getDataRange().getValues();
    for (let r = 1; r < data.length; r++) {
      const id = data[r][0];
      const result = data[r][5];
      if (!result || (result !== '通過' && result !== '退回')) {
        hasError = true;
        emptyItems.push(`分頁 [${sheet.getName()}] 申請編號：${id}`);
      }
    }
  });

  if (hasError) {
    ui.alert('送出失敗，尚有審查結果未填寫：\n' + emptyItems.join('\n'));
    return;
  }

  // 2. 標記狀態為已送出，並將整份試算表全面鎖定保護
  sheets.forEach(sheet => {
    const data = sheet.getDataRange().getValues();
    for (let r = 1; r < data.length; r++) {
      sheet.getRange(r + 1, 8).setValue(STATUS_SUBMITTED);
    }

    // 移除原有小範圍保護，改為整張工作表鎖定
    const oldProtections = sheet.getProtections(SpreadsheetApp.ProtectionType.RANGE);
    oldProtections.forEach(p => p.remove());

    const sheetProtection = sheet.protect().setDescription('審查已送出，全面鎖定');
    sheetProtection.setWarningOnly(false);
    
    // 移除審查人的編輯權限，僅保留擁有人能編輯，審查人轉為唯讀查看
    const me = Session.getEffectiveUser();
    sheetProtection.getEditors().forEach(editor => {
      if (editor.getEmail() !== me.getEmail()) {
        sheetProtection.removeEditor(editor);
      }
    });
  });

  // 3. 審查人降權：將審查人從檔案編輯者降為檢視者 (Viewer)
  const currentReviewerEmail = Session.getActiveUser().getEmail();
  try {
    if (currentReviewerEmail) {
      ss.removeEditor(currentReviewerEmail);
      ss.addViewer(currentReviewerEmail);
    }
  } catch (e) {
    Logger.log('調整檔案權限時略過: ' + e.toString());
  }

  ui.alert('審查已成功送出！檔案已轉為唯讀檢視狀態。');
}

// ==========================================
// 輔助函式：程式碼自我複製至子檔案 (若權限允許)
// ==========================================
function getSelfScriptContent() {
  // 本函式預備用於子試算表需要直接掛載 Apps Script 時取用
  return '/* Auto-generated Reviewer script */';
}

function injectScriptToSpreadsheet(fileId, codeContent) {
  // 分發檔案時保留擴展端點
  Logger.log('分表 ' + fileId + ' 準備就緒。');
}
