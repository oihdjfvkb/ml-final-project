const PROTOTYPE_ADMIN = 'PROTOTYPE_ADMIN_EMAIL';
const PROTOTYPE_LIVE = 'PROTOTYPE_ENABLE_TEST_SHARING_AND_MAIL';
const LEGACY_SYNC_SCHEDULE = 'PROTOTYPE_SYNC_JOB';
const SYNC_SCHEDULE_PREFIX = 'prototype:sync:';

function properties_() {
  return PropertiesService.getScriptProperties();
}

function admin_(background) {
  const configured = email_(properties_().getProperty(PROTOTYPE_ADMIN));
  const effective = email_(Session.getEffectiveUser().getEmail());
  const active = background ? effective : email_(Session.getActiveUser().getEmail());
  requireThat_(configured && configured === effective && configured === active, '僅限專案承辦人操作');
  return configured;
}

function withLock_(action) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return action();
  } finally {
    lock.releaseLock();
  }
}

function literalCell_(value) {
  if (value === null) return '';
  return typeof value === 'string' && /^[\s]*[=+\-@']/.test(value) ? "'" + value : value;
}

function writeTable_(sheet, columns, rows, mode, headerRow = 1) {
  const firstDataRow = headerRow + 1;
  if (columns.length > sheet.getMaxColumns()) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), columns.length - sheet.getMaxColumns());
  }
  const requiredRows = headerRow + Math.max(1, rows.length);
  if (requiredRows > sheet.getMaxRows()) {
    sheet.insertRowsAfter(sheet.getMaxRows(), requiredRows - sheet.getMaxRows());
  }
  const header = sheet.getRange(headerRow, 1, 1, columns.length);
  header.setValues([columns.map(c => literalCell_(c.label))]).setFontWeight('bold').setBackground('#DCE9F5');
  if (rows.length) sheet.getRange(firstDataRow, 1, rows.length, columns.length).setValues(rows.map(row => row.map(literalCell_)));
  columns.forEach((column, index) => {
    const scope = column.dropdownRows || (mode === 'quick' ? 'sheet' : 'data');
    const rowCount = column.options && scope === 'data' ? rows.length : sheet.getMaxRows() - headerRow;
    applyColumnValidation_(sheet, column, index, firstDataRow, rowCount);
  });
  sheet.setFrozenRows(headerRow === 1 ? 1 : 0);
  const width = columns.map(column => {
    if (column.options) {
      const longestOption = Math.max(...column.options.map(option => estimatedTextWidth_(option, 640)));
      return Math.max(145, Math.min(640, longestOption + 48));
    }
    return Math.max(145, Math.min(320, 48 + estimatedTextWidth_(column.label)));
  });
  for (const row of rows) {
    row.forEach((cell, index) => {
      if (columns[index].options) return;
      width[index] = Math.max(width[index], Math.min(320, 30 + estimatedTextWidth_(cell)));
    });
  }
  width.forEach((pixels, index) => sheet.setColumnWidth(index + 1, pixels));
  header.setWrap(true);
  if (rows.length) sheet.getRange(firstDataRow, 1, rows.length, columns.length).setWrap(true);
}

function applyColumnValidation_(sheet, column, index, startRow, rowCount,
    newValidation = () => SpreadsheetApp.newDataValidation()) {
  if (rowCount < 1) return;
  let rule = newValidation().setAllowInvalid(false);
  if (column.options) {
    rule = rule.requireValueInList(column.options, true);
  } else if (column.date) {
    rule = rule.requireDate();
  } else if (column.integer) {
    const cell = columnLetter_(index) + startRow;
    rule = rule.requireFormulaSatisfied('=OR(ISBLANK(' + cell + '),IF(ISNUMBER(' + cell + '),AND(' +
      cell + '=INT(' + cell + '),' + cell + '>=' + column.integer[0] + ',' +
      cell + '<=' + column.integer[1] + '),FALSE))');
  } else {
    return;
  }
  const range = sheet.getRange(startRow, index + 1, rowCount);
  if (column.date) range.setNumberFormat('yyyy-mm-dd');
  range.setDataValidation(rule.build());
}

function estimatedTextWidth_(value, limit = 320) {
  // Count the widest line; CJK characters typically need more room than ASCII.
  return String(value ?? '').split(/\r?\n/).reduce((max, line) => {
    let pixels = 0;
    for (const character of line) {
      pixels += character.codePointAt(0) > 255 ? 16 : 8;
      if (pixels >= limit) break;
    }
    return Math.max(max, pixels);
  }, 0);
}

function sizeTextColumns_(sheet, rows, minimumWidths) {
  minimumWidths.forEach((minimum, index) => {
    const longest = Math.max(...rows.map(row => estimatedTextWidth_(row[index], 480)));
    sheet.setColumnWidth(index + 1, Math.max(minimum, Math.min(480, longest + 32)));
  });
  sheet.getRange(1, 1, rows.length, minimumWidths.length).setWrap(true);
}

function writeStatistics_(spreadsheet, plan, targetSheet, firstDataRow = 2) {
  const rows = statisticsPlan_(plan, firstDataRow);
  if (!rows.length) return;
  const sheet = targetSheet || spreadsheet.getSheetByName('統計') || spreadsheet.insertSheet('統計');
  if (sheet.getMaxColumns() < 3) sheet.insertColumnsAfter(sheet.getMaxColumns(), 3 - sheet.getMaxColumns());
  sheet.getRange(1, 1, 1, 3).setValues([['項目', '分組', '結果']]).setFontWeight('bold');
  if (rows.length + 1 > sheet.getMaxRows()) {
    sheet.insertRowsAfter(sheet.getMaxRows(), rows.length + 1 - sheet.getMaxRows());
  }
  sheet.getRange(2, 1, rows.length, 2).setValues(rows.map(row => row.slice(0, 2).map(literalCell_)));
  sheet.getRange(2, 3, rows.length, 1).setFormulas(rows.map(row => [row[2]]));
  if (targetSheet) {
    sheet.getRange(1, 1, rows.length + 1, 3).setWrap(true);
    return;
  }
  sheet.setFrozenRows(1);
  // The formula result can change after the table has been created.
  const displayRows = [['項目', '分組', '結果'], ...rows.map(([label, group]) => [label, group, '尚無資料'])];
  sizeTextColumns_(sheet, displayRows, [145, 96, 120]);
}

function writeMasterTable_(book, sheet, plan) {
  const config = plan.config;
  const statisticsCount = config.statisticsPlacement === 'top' ? statisticsPlan_(plan).length : 0;
  const inputStart = statisticsCount ? statisticsCount + 3 : 1;
  const headerRow = inputStart + 4 * (config.inputBlocks?.length || 0);
  writeTable_(sheet, config.columns, plan.rows, config.mode, headerRow);
  writeStatistics_(book, plan, statisticsCount ? sheet : undefined, headerRow + 1);
  if (config.columns.some(column => column.timeFrom || column.calculation)) writeTimeColumns_(sheet, config.columns, headerRow + 1, config.mode === 'quick' ? undefined : plan.rows.length);
  if (config.autoSort) installAutoSort_(book, sheet, config, headerRow + 1);
  if (config.inputBlocks?.length) writeInputBlocks_(book, sheet, config, inputStart, headerRow + 1);
}

function privateSheetProtection_(sheet, owner, openRanges) {
  const protections = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET);
  requireThat_(protections.length <= 1, '工作表保護設定有異常');
  const protection = protections[0] || sheet.protect().setDescription('三模式原型管理的工作表');
  restrictProtection_(protection, owner);
  protection.setUnprotectedRanges(openRanges);
}

function restrictProtection_(protection, owner) {
  protection.setWarningOnly(false);
  protection.addEditor(owner);
  const editors = protection.getEditors().filter(user => email_(user.getEmail()) !== owner);
  if (editors.length) protection.removeEditors(editors);
  if (protection.canDomainEdit()) protection.setDomainEdit(false);
}

function jobKey_(jobId) { return 'prototype:job:' + jobId; }
function groupKey_(jobId, index) { return 'prototype:group:' + jobId + ':' + index; }

function loadJson_(key) {
  const stored = properties_().getProperty(key);
  requireThat_(stored, '找不到設定或連結已失效');
  return JSON.parse(stored);
}

function saveJson_(key, value) {
  const data = JSON.stringify(value);
  requireThat_(Utilities.newBlob(data).getBytes().length < 8500, '設定超過此原型的儲存上限');
  properties_().setProperty(key, data);
}

function invitationOverrideKey_(jobId, recipient) {
  return 'prototype:invitation:' + jobId + ':' + encodeURIComponent(recipient);
}

function buildJobRecord_(jobId, owner, plan) {
  const {rows, ...config} = plan.config;
  const job = {owner, config, status: 'building', count: plan.groups.size};
  const overrides = config.workflow?.invitation?.recipientOverrides;
  if (!overrides?.length) return job;

  const entries = {};
  for (const {recipient, ...copy} of overrides) {
    const key = invitationOverrideKey_(jobId, email_(recipient));
    // Keep long multilingual messages below the size limit of a single property.
    const parts = JSON.stringify(copy).match(/[\s\S]{1,2000}/gu);
    entries[key] = String(parts.length);
    parts.forEach((part, index) => { entries[key + ':' + index] = part; });
  }
  properties_().setProperties(entries);
  const {recipientOverrides, ...invitation} = config.workflow.invitation;
  config.workflow = {...config.workflow, invitation};
  job.hasInvitationOverrides = true;
  return job;
}

function loadInvitationOverride_(jobId, recipient) {
  const properties = properties_();
  const key = invitationOverrideKey_(jobId, recipient);
  const count = Number(properties.getProperty(key));
  if (!count) return undefined;
  let text = '';
  for (let index = 0; index < count; index++) {
    const part = properties.getProperty(key + ':' + index);
    requireThat_(part !== null, '個別邀請信資料不完整，請重新核對建表結果');
    text += part;
  }
  return JSON.parse(text);
}

function createFromJson(jsonText) {
  const owner = admin_(false);
  return withLock_(() => {
    const plan = validateConfig_(JSON.parse(jsonText));
    const jobId = Utilities.getUuid();
    const job = buildJobRecord_(jobId, owner, plan);
    const {config} = job;
    saveJson_(jobKey_(jobId), job);
    const master = SpreadsheetApp.create(config.title);
    job.masterId = master.getId();
    saveJson_(jobKey_(jobId), job);
    writeMasterTable_(master, master.getSheets()[0].setName('資料'), plan);
    let index = 0;
    for (const [assignee, assignedRows] of plan.groups) {
      const child = SpreadsheetApp.create(config.title + '－分表 ' + (index + 1));
      const group = {assignee, fileId: child.getId(), tabs: [], status: 'open', delivery: 'none'};
      saveJson_(groupKey_(jobId, index), group);
      const partitions = new Map();
      const category = config.workflow.categoryColumn;
      for (const row of assignedRows) {
        const name = category ? String(row[plan.byId.get(category)] || '未分類') : '資料';
        if (!partitions.has(name)) partitions.set(name, []);
        partitions.get(name).push(row);
      }
      let tabIndex = 0;
      for (const [label, rows] of partitions) {
        const name = category ? '類別 ' + (++tabIndex) + ' ' + label.replace(/[\x00-\x1F\[\]:*?/\\]/g, ' ').slice(0, 70) : '資料';
        const sheet = group.tabs.length ? child.insertSheet(name) : child.getSheets()[0].setName(name);
        writeTable_(sheet, config.columns, rows, config.mode);
        writeTimeColumns_(sheet, config.columns, 2, rows.length);
        const editable = config.workflow.editColumns.map(id => sheet.getRange(2, plan.byId.get(id) + 1, rows.length));
        privateSheetProtection_(sheet, owner, accessState_(config.workflow, group, 'edit') === 'open' ? editable : []);
        group.tabs.push({id: sheet.getSheetId(), rows: rows.length});
      }
      saveJson_(groupKey_(jobId, index), group);
      index++;
    }
    SpreadsheetApp.flush();
    job.status = 'ready';
    saveJson_(jobKey_(jobId), job);
    return {jobId, masterUrl: master.getUrl(), count: index};
  });
}

function readyJob_(jobId) {
  const job = loadJson_(jobKey_(jobId));
  requireThat_(job.status === 'ready', '建表尚未完成');
  return job;
}

function tokenKey_(token) {
  return 'prototype:link:' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token));
}

function sendInvitation(jobId, index) {
  return sendInvitation_(jobId, index, false);
}

function sendInvitation_(jobId, index, fromOwnerPage, approval) {
  const owner = admin_(false);
  requireThat_(fromOwnerPage || properties_().getProperty(PROTOTYPE_LIVE) === 'true', '尚未允許測試分享與寄信');
  return withLock_(() => {
    requireThat_(!properties_().getProperty('revision:retired'), '這版表格已停用');
    const job = readyJob_(jobId);
    requireThat_(job.owner === owner && Number.isInteger(index) && index >= 0 && index < job.count, '分表序號無效');
    const key = groupKey_(jobId, index);
    const group = loadJson_(key);
    requireThat_(group.delivery === 'none', '已處理邀請或寄送狀態待查，請先核對寄件紀錄');
    requireThat_(!/@example\.(com|org|net)$/i.test(group.assignee), '請使用自己控制的測試帳號');
    const url = ScriptApp.getService().getUrl();
    requireThat_(url && url.endsWith('/exec'), '請先部署 Web App');
    const token = fromOwnerPage || job.config.workflow.allowAssigneeSubmit !== true
      ? null : Utilities.getUuid() + Utilities.getUuid();
    const message = invitationMessage_(jobId, job, group, fromOwnerPage, linkForInvitation_(url, token, group));
    if (fromOwnerPage) requireInvitationPreview_(approval, message);
    let receipt;
    if (fromOwnerPage) {
      receipt = recordInvitation_(index, group.assignee, message);
    }
    if (token) saveJson_(tokenKey_(token), {jobId, index, expiresAt: Date.now() + 7 * 86400000});
    DriveApp.getFileById(group.fileId).addEditor(group.assignee);
    group.delivery = 'pending';
    saveJson_(key, group);
    try {
      MailApp.sendEmail(group.assignee, message.subject, message.body);
    } catch (error) {
      if (fromOwnerPage) {
        try { updateInvitationStatus_(receipt, '寄送結果待核對'); }
        catch (recordError) { console.error(recordError); }
      }
      throw error;
    }
    group.delivery = 'sent';
    saveJson_(key, group);
    if (fromOwnerPage) {
      try {
        updateInvitationStatus_(receipt, '已寄出');
      } catch (error) {
        console.error(error);
        return {sent: true, guideUpdated: false};
      }
    }
    return {sent: true};
  });
}

function linkForInvitation_(url, token, group) {
  return token ? url + '?token=' + encodeURIComponent(token) : masterInvitationSheetUrl_(group.fileId);
}

function invitationDraft_(job) {
  return job.config.workflow.invitation || {subject: '填寫邀請', body: '請開啟下方連結填寫。'};
}

function invitationSubjectPrefix_(title) {
  return title.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 60) + '｜';
}

function invitationDetails_(job, assignedRows, fromOwnerPage, includeItems) {
  const sections = [];
  const {itemColumns} = invitationDraft_(job);
  if (includeItems && itemColumns) {
    const columns = job.config.columns;
    const itemIndices = itemColumns.map(id => columns.findIndex(column => column.id === id));
    const items = assignedRows()
      .map(row => '• ' + itemIndices.map(index => row[index]).join('／'));
    requireThat_(items.length > 0, '此帳號目前沒有分配項目');
    sections.push('負責項目\n' + items.join('\n'));
  }
  if (fromOwnerPage) {
    const flow = job.config.workflow;
    if (assigneeCanSubmit_(flow)) {
      sections.push('填寫完成後，到分表的「送出」分頁勾選送出，並等待狀態更新。');
    } else if (ownerCanSubmit_(flow)) {
      sections.push('填寫完成後，請通知承辦人，由承辦人在總表確認送出。');
    }
  }
  return sections;
}

function invitationMessage_(jobId, job, group, fromOwnerPage, link) {
  const override = job.hasInvitationOverrides && loadInvitationOverride_(jobId, group.assignee);
  const {subject, body} = invitationCopy_(invitationDraft_(job), override);
  validateInvitationText_(subject, body);
  const title = (typeof BUILD_REVISION !== 'undefined' && BUILD_REVISION.fileTitle) || job.config.title;
  let rows;
  const assignedRows = () => {
    if (!rows) {
      const index = job.config.columns.findIndex(column => column.id === job.config.workflow.assigneeColumn);
      rows = masterContext_(job).rows.filter(row => email_(row[index]) === group.assignee);
    }
    return rows;
  };
  const values = {'收件人信箱': group.assignee, '表格名稱': title};
  const renderedSubject = renderInvitationText_(subject, job.config, values, assignedRows).trim();
  let linkPlaced = false;
  const renderedBody = renderInvitationText_(body, job.config, {
    ...values, get '分表連結'() { linkPlaced = true; return link; },
  }, assignedRows, true).trim();
  validateInvitationText_(renderedSubject, renderedBody);
  const details = invitationDetails_(job, assignedRows, fromOwnerPage, !/\{\{\s*清單\s*[:：]/.test(body));
  if (!linkPlaced) details.push(link);
  return {
    subject: invitationSubjectPrefix_(title) + renderedSubject,
    body: [renderedBody, ...details].join('\n\n'),
    recipient: group.assignee,
  };
}

function requireInvitationPreview_(approval, message) {
  requireThat_(approval && approval.recipient === message.recipient && approval.subject === message.subject &&
    approval.body === message.body, '信件內容與預覽不符，請重新開啟預覽並確認寄送');
}

function masterInvitationSheetUrl_(fileId) {
  return 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(fileId) + '/edit';
}

function linkContext_(token, runsAsAssignee) {
  requireThat_(typeof token === 'string' && /^[a-f\d-]{72}$/i.test(token), '連結無效');
  const binding = loadJson_(tokenKey_(token));
  requireThat_(Date.now() < binding.expiresAt, '連結已過期');
  const job = readyJob_(binding.jobId);
  requireThat_(job.config.workflow.allowAssigneeSubmit === true, '此任務不允許填寫者自行送出');
  const key = groupKey_(binding.jobId, binding.index);
  const group = loadJson_(key);
  const actor = email_(Session.getActiveUser().getEmail());
  requireThat_(actor && actor === group.assignee, '請以受邀帳號開啟連結，並確認部署能辨識登入身分');
  requireThat_(email_(Session.getEffectiveUser().getEmail()) === (runsAsAssignee ? actor : job.owner), '部署的執行身分不符');
  return {job, key, group};
}

function doGet(event, runsAsAssignee) {
  try {
    const token = event && event.parameter && event.parameter.token;
    const {group} = linkContext_(token, runsAsAssignee);
    const url = 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(group.fileId) + '/edit';
    if (group.status === 'complete') return HtmlService.createHtmlOutput('<p>這份資料已送出。</p>');
    return HtmlService.createHtmlOutput(
      '<meta charset="utf-8"><h1>填寫與送出</h1><p><a target="_blank" rel="noopener" href="' + url +
      '">開啟我的填寫表</a></p><p>' +
      (runsAsAssignee ? '送出後請停止編輯。排程完成回寫後，填寫欄會鎖定。' : '確認後，這份表的填寫欄會鎖定，資料會回寫總表。') + '</p>' +
      '<button id="submit"' + (runsAsAssignee && group.submitRequested ? ' disabled' : '') + '>確認送出</button>' +
      '<p id="result" role="status">' + (runsAsAssignee && group.submitRequested ? '已收到送出請求，等待回寫。' :
        runsAsAssignee && group.submitError ? '上次送出未完成，請檢查必填欄與輸入格式後重試。' : '') + '</p>' +
      '<script>const button=document.getElementById("submit");const result=document.getElementById("result");' +
      'button.onclick=()=>{if(!confirm("確定要送出並鎖定嗎？"))return;button.disabled=true;' +
      'google.script.run.withSuccessHandler(reply=>{result.textContent=reply.submitted?"已送出。":"已收到送出請求，請勿繼續編輯。待承辦人排程回寫，可重新整理查詢。";})' +
      '.withFailureHandler(e=>{result.textContent=e.message;button.disabled=false;})' +
      (runsAsAssignee ? '.requestWebSubmission(' : '.submitFromLink(') + JSON.stringify(token) + ');};</script>');
  } catch (error) {
    return HtmlService.createHtmlOutput('<p>無法開啟填寫頁面。請確認受邀帳號，或向承辦人索取有效連結。</p>');
  }
}

function groupSheets_(group) {
  const file = SpreadsheetApp.openById(group.fileId);
  return group.tabs.map(tab => {
    const sheet = file.getSheets().find(candidate => candidate.getSheetId() === tab.id);
    requireThat_(sheet, '找不到原本的分頁');
    return {sheet, rows: tab.rows};
  });
}

function readGroup_(config, sheets, {allowEditableFormulas = false} = {}) {
  const editable = new Set(allowEditableFormulas ? config.workflow.editColumns : []);
  return sheets.flatMap(tab => {
    const headers = tab.sheet.getRange(1, 1, 1, config.columns.length).getValues()[0];
    requireThat_(headers.every((value, index) => value === config.columns[index].label), '分表欄位已變更');
    const range = tab.sheet.getRange(2, 1, tab.rows, config.columns.length);
    const formulas = range.getFormulas();
    requireThat_(formulas.every((row, rowIndex) => row.every((value, index) =>
      value === '' ? !(config.columns[index].timeFrom || config.columns[index].calculation) : (config.columns[index].calculation ? value === calculationFormula_(config.columns, config.columns[index].calculation, rowIndex + 2) : config.columns[index].timeFrom ?
        value === timeFormula_(config.columns, config.columns[index].timeFrom, rowIndex + 2) :
        editable.has(config.columns[index].id)))), '填寫區的公式遭修改或含不允許的公式');
    return range.getValues();
  });
}

function masterContext_(job) {
  const sheet = SpreadsheetApp.openById(job.masterId).getSheetByName('資料');
  const columns = job.config.columns;
  requireThat_(sheet && sheet.getLastRow() >= 2, '找不到總表資料');
  const headers = sheet.getRange(1, 1, 1, columns.length).getValues()[0];
  requireThat_(headers.every((value, index) => value === columns[index].label), '總表欄位已變更');
  return {sheet, rows: sheet.getRange(2, 1, sheet.getLastRow() - 1, columns.length).getValues()};
}

function writeBack_(sheet, changes, statusColumn) {
  if (typeof SheetsTransport_ !== 'undefined') {
    const cells = changes.flatMap(change => change.values.map(cell => ({
      row: change.index + 2, column: cell.index, value: cell.value,
    })));
    SheetsTransport_.writeCells(sheet, cells);
    if (statusColumn !== null) {
      writeSubmissionStatus_(sheet, changes.map(change => change.index), statusColumn, '已送出');
    }
    return;
  }
  for (const change of changes) {
    for (const cell of change.values) sheet.getRange(change.index + 2, cell.index + 1).setValue(literalCell_(cell.value));
  }
  SpreadsheetApp.flush();
  if (statusColumn !== null) {
    writeSubmissionStatus_(sheet, changes.map(change => change.index), statusColumn, '已送出');
  }
}

function writeSubmissionStatus_(sheet, rowIndices, statusColumn, status) {
  if (typeof SheetsTransport_ !== 'undefined') {
    SheetsTransport_.writeCells(sheet, rowIndices.map(index => ({
      row: index + 2, column: statusColumn, value: status,
    })));
    return;
  }
  for (const index of rowIndices) sheet.getRange(index + 2, statusColumn + 1).setValue(status);
  SpreadsheetApp.flush();
}

function writeChildSubmissionStatus_(tabs, statusColumn, status) {
  for (const tab of tabs) {
    if (tab.rows > 0) tab.sheet.getRange(2, statusColumn + 1, tab.rows, 1)
      .setValues(Array.from({length: tab.rows}, () => [status]));
  }
  SpreadsheetApp.flush();
}

function reopenGroupData_(job, tabs, correction, group = {}) {
  const {config, owner} = job;
  const columns = config.workflow.editColumns.map(id => config.columns.findIndex(column => column.id === id) + 1);
  const open = accessState_(config.workflow, group, 'edit') === 'open';
  for (const tab of tabs) {
    let editable = [];
    if (open && (!correction || correction.scope === 'all' || correction.sheetId === tab.sheet.getSheetId())) {
      editable = correction?.scope === 'cell' ? (correction.cells ?? [correction.cell]).map(cell => tab.sheet.getRange(cell)) :
        columns.map(column => tab.sheet.getRange(2, column, tab.rows));
    }
    privateSheetProtection_(tab.sheet, owner, editable);
  }
}

function submitFromLink(token) {
  return withLock_(() => {
    return finalizeSubmission_(linkContext_(token), true);
  });
}

function finalizeSubmission_({job, key, group}, fromAssignee = false) {
    // 送出前先確認分表狀態與使用者的送出權限。
    if (group.status === 'complete') return {submitted: true};
    requireThat_(group.status !== 'returning', '分表正在退回補正，請等承辦人完成後再送出');
    const config = job.config;
    if (fromAssignee && group.status === 'open') {
      requireThat_(accessState_(config.workflow, group, 'submit') === 'open', '目前未開放自行送出，請聯絡承辦人');
    }
    const master = masterContext_(job);
    const sheets = groupSheets_(group);
    if (group.status === 'open') {
      workflowPlan_(config, master.rows, group.assignee, readGroup_(config, sheets), true);
      group.status = 'freezing';
      saveJson_(key, group);
    }
    let changes;
    if (group.status === 'freezing') {
      for (const tab of sheets) privateSheetProtection_(tab.sheet, job.owner, []);
      SpreadsheetApp.flush();
      try {
        changes = workflowPlan_(config, master.rows, group.assignee, readGroup_(config, sheets), true);
      } catch (error) {
        reopenGroupData_(job, sheets, group.correction, group);
        SpreadsheetApp.flush();
        group.status = 'open';
        saveJson_(key, group);
        throw error;
      }
      group.status = 'writing';
      saveJson_(key, group);
    }
    requireThat_(group.status === 'writing', '送出狀態異常，請聯絡承辦人');
    if (!changes) changes = workflowPlan_(config, master.rows, group.assignee, readGroup_(config, sheets), true);
    writeBack_(master.sheet, changes, config.columns.findIndex(c => c.id === config.workflow.statusColumn));
    writeChildSubmissionStatus_(sheets, config.columns.findIndex(c => c.id === config.workflow.statusColumn), '已送出');
    group.status = 'complete';
    group.submissionVersion = (group.submissionVersion ?? 0) + 1;
    delete group.correction;
    saveJson_(key, group);
    return {submitted: true};
}

function runSyncNow(jobId) {
  admin_(false);
  return withLock_(() => syncJob_(jobId));
}

function syncJob_(jobId) {
  // 逐份同步尚未送出的分表，並分開記錄各份的錯誤。
  const job = readyJob_(jobId);
  requireThat_(hasScheduledSync_(job.config), '此任務未選用定時同步');
  const master = masterContext_(job);
  const failures = [];
  let written = 0;
  for (let index = 0; index < job.count; index++) {
    try {
      const group = loadJson_(groupKey_(jobId, index));
      if (group.status !== 'open' || group.submitRequested) continue;
      const changes = workflowPlan_(job.config, master.rows, group.assignee, readGroup_(job.config, groupSheets_(group)), false);
      writeBack_(master.sheet, changes, null);
      written += changes.length;
    } catch (error) {
      failures.push({group: index + 1, message: error.message});
    }
  }
  return {written, failures};
}

function installSyncSchedule(jobId) {
  admin_(false);
  return withLock_(() => {
    requireThat_(!properties_().getProperty('revision:retired'), '這版表格已停用');
    const job = readyJob_(jobId);
    requireThat_(hasScheduledSync_(job.config), '此任務未選用定時同步');
    const minutes = job.config.workflow.minutes;
    const existing = syncSchedules_().find(schedule => schedule.jobId === jobId);
    if (existing) {
      if (syncTriggers_().has(existing.id)) return {jobId, minutes, active: true};
      // The trigger was removed from the Apps Script editor.
      properties_().deleteProperty(existing.key);
    }
    const trigger = ScriptApp.newTrigger('scheduledSync_').timeBased().everyMinutes(minutes).create();
    const id = String(trigger.getUniqueId());
    try {
      saveJson_(SYNC_SCHEDULE_PREFIX + id, {id, jobId, minutes});
    } catch (error) {
      ScriptApp.deleteTrigger(trigger);
      throw error;
    }
    return {jobId, minutes, active: true};
  });
}

function syncSchedules_() {
  return Object.entries(properties_().getProperties())
    .filter(([key]) => key === LEGACY_SYNC_SCHEDULE || key.startsWith(SYNC_SCHEDULE_PREFIX))
    .map(([key, value]) => {
      const schedule = JSON.parse(value);
      return {...schedule, id: String(schedule.id), key};
    });
}

function syncTriggers_() {
  return new Map(ScriptApp.getProjectTriggers()
    .filter(trigger => trigger.getHandlerFunction() === 'scheduledSync_')
    .map(trigger => [String(trigger.getUniqueId()), trigger]));
}

function listSyncSchedules() {
  admin_(false);
  return withLock_(() => {
    const triggers = syncTriggers_();
    return syncSchedules_().map(({id, jobId, minutes}) => ({
      jobId,
      minutes: minutes ?? loadJson_(jobKey_(jobId)).config.workflow.minutes,
      active: triggers.has(id),
    }));
  });
}

function scheduledSync_(event) {
  admin_(true);
  return withLock_(() => {
    requireThat_(event && event.triggerUid, '排程身分不符');
    const id = String(event.triggerUid);
    const stored = properties_().getProperty(SYNC_SCHEDULE_PREFIX + id) ||
      properties_().getProperty(LEGACY_SYNC_SCHEDULE);
    const schedule = stored && JSON.parse(stored);
    // A callback may already be queued when its schedule is removed.
    if (!schedule || String(schedule.id) !== id) return;
    const result = syncJob_(schedule.jobId);
    console.log(JSON.stringify({jobId: schedule.jobId, ...result}));
    if (result.failures.length) throw new Error('部分分表同步失敗，詳見執行紀錄');
  });
}

function removeSyncSchedule(jobId) {
  admin_(false);
  return withLock_(() => {
    const schedules = syncSchedules_();
    requireThat_(jobId || schedules.length <= 1, '目前有多個排程，請指定要停止的工作 ID');
    const schedule = jobId ? schedules.find(item => item.jobId === jobId) : schedules[0];
    if (!schedule) return {removed: false};
    const trigger = syncTriggers_().get(schedule.id);
    if (trigger) ScriptApp.deleteTrigger(trigger);
    properties_().deleteProperty(schedule.key);
    return {removed: true, jobId: schedule.jobId};
  });
}
