/** JSON validation and workflow shared by the three Google Sheets modes. */
function capabilities() {
  return {
    quick: ['columns', 'dropdown', 'integer_range', 'count', 'average', 'remaining'],
    submit: ['quick', 'split_by_assignee', 'email_invitation', 'confirmed_submit', 'lock_and_write_back'],
    sync: ['submit', 'one_way_scheduled_sync']
  };
}

function requireThat_(condition, message) {
  if (!condition) throw new Error(message);
}

function fieldsOnly_(value, allowed, label) {
  requireThat_(value && typeof value === 'object' && !Array.isArray(value), label + ' 必須是物件');
  for (const key of Object.keys(value)) requireThat_(allowed.includes(key), label + ' 不支援 ' + key);
}

function email_(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function emailLooksValid_(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function scalar_(value) {
  return value === null || typeof value === 'string' || typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value));
}

function isBlank_(value) {
  return value === '' || value === null || value === undefined ||
    (typeof value === 'string' && value.trim() === '');
}

function checkedValue_(column, value, required) {
  if (isBlank_(value)) {
    requireThat_(!required, '請填寫「' + column.label + '」');
    return '';
  }
  requireThat_(scalar_(value), '欄位含無效資料：' + column.label);
  if (column.options) requireThat_(column.options.includes(value), '選項無效：' + column.label);
  if (column.integer) {
    requireThat_(Number.isInteger(value) && value >= column.integer[0] &&
      value <= column.integer[1], '整數超出範圍：' + column.label);
  }
  return value;
}

function rowKey_(row, keyColumns, byId) {
  const parts = keyColumns.map(id => row[byId.get(id)]);
  requireThat_(parts.every(v => typeof v === 'string' && !isBlank_(v) && v === v.trim()), '配對鍵須為非空白文字');
  return JSON.stringify(parts);
}

function validateConfig_(config) {
  fieldsOnly_(config, ['mode', 'title', 'columns', 'rows', 'statistics', 'workflow'], '規格');
  requireThat_(Object.keys(capabilities()).includes(config.mode), '不支援的模式');
  requireThat_(typeof config.title === 'string' && config.title.trim().length > 0, '請設定表格名稱');
  requireThat_(Array.isArray(config.columns) && config.columns.length > 0 && config.columns.length <= 40, '欄位數必須在 1～40');
  const byId = new Map();
  const labels = new Set();
  config.columns.forEach((column, i) => {
    fieldsOnly_(column, ['id', 'label', 'options', 'integer'], '欄位');
    requireThat_(typeof column.id === 'string' && /^[a-z][a-z0-9_]*$/.test(column.id) && !byId.has(column.id), '欄位 ID 不合法或重複');
    requireThat_(typeof column.label === 'string' && column.label.trim() !== '' && !labels.has(column.label), '欄名不可空白或重複');
    byId.set(column.id, i);
    labels.add(column.label);
    if (column.options !== undefined) {
      requireThat_(Array.isArray(column.options) && column.options.length > 0 && column.options.length <= 50 &&
        column.options.every(value => typeof value === 'string' && !isBlank_(value)) &&
        new Set(column.options).size === column.options.length && column.integer === undefined, '下拉選項不合法');
    }
    if (column.integer !== undefined) {
      requireThat_(Array.isArray(column.integer) && column.integer.length === 2 &&
        column.integer.every(Number.isSafeInteger) && column.integer[0] <= column.integer[1], '整數範圍不合法');
    }
  });
  requireThat_(Array.isArray(config.rows) && config.rows.length <= 300, '最多支援 300 列');
  const rows = config.rows.map(row => {
    requireThat_(Array.isArray(row) && row.length === byId.size, '資料列寬度與欄位不符');
    return row.map((value, i) => {
      requireThat_(scalar_(value), '資料列只能填文字、數字、布林或空白');
      return checkedValue_(config.columns[i], value, false);
    });
  });
  const statistics = config.statistics === undefined ? [] : config.statistics;
  requireThat_(Array.isArray(statistics) && statistics.length <= 30, '統計最多 30 項');
  for (const stat of statistics) {
    fieldsOnly_(stat, ['label', 'type', 'filters', 'column', 'groupBy', 'capacity'], '統計');
    requireThat_(typeof stat.label === 'string' && stat.label.trim() && ['count', 'average', 'remaining'].includes(stat.type), '不支援的統計');
    requireThat_(Array.isArray(stat.filters) && stat.filters.length <= 8, '統計條件須為陣列，最多 8 項');
    for (const filter of stat.filters) {
      fieldsOnly_(filter, ['column', 'equals'], '統計條件');
      requireThat_(byId.has(filter.column) && scalar_(filter.equals), '無效的統計條件');
    }
    if (stat.type === 'average') requireThat_(byId.has(stat.column), '平均分數須指定資料欄');
    if (stat.groupBy !== undefined) requireThat_(byId.has(stat.groupBy), '分組欄不存在');
    if (stat.type === 'remaining') requireThat_(Number.isSafeInteger(stat.capacity) && stat.capacity >= 0, '名額必須是非負整數');
  }
  const groups = new Map();
  if (config.mode === 'quick') {
    requireThat_(config.workflow === undefined, '快速建表沒有送出或同步設定');
  } else {
    const flow = config.workflow;
    fieldsOnly_(flow, ['assigneeColumn', 'keys', 'editColumns', 'required', 'statusColumn', 'categoryColumn', 'minutes', 'invitation'], '流程');
    requireThat_(byId.has(flow.assigneeColumn) && byId.has(flow.statusColumn) &&
      flow.assigneeColumn !== flow.statusColumn && !config.columns[byId.get(flow.statusColumn)].options &&
      !config.columns[byId.get(flow.statusColumn)].integer, '須指定不同的分配帳號與自由文字狀態欄');
    for (const key of ['keys', 'editColumns', 'required']) {
      requireThat_(Array.isArray(flow[key]) && new Set(flow[key]).size === flow[key].length &&
        flow[key].every(id => byId.has(id)), '流程欄位不合法：' + key);
    }
    requireThat_(flow.keys.length && flow.editColumns.length && rows.length &&
      flow.required.every(id => flow.editColumns.includes(id)), '缺少配對鍵、可編輯欄或待分配資料');
    const identity = [flow.assigneeColumn, flow.statusColumn, ...flow.keys];
    if (flow.categoryColumn !== undefined) {
      requireThat_(byId.has(flow.categoryColumn), '類別欄不存在');
      identity.push(flow.categoryColumn);
    }
    requireThat_(!flow.keys.includes(flow.statusColumn) &&
      flow.editColumns.every(id => !identity.includes(id)), '不得修改分配、配對、類別或狀態欄');
    if (config.mode === 'sync') requireThat_([5, 10, 15, 30].includes(flow.minutes), '同步間隔只能為 5、10、15 或 30 分鐘');
    else requireThat_(flow.minutes === undefined, '多表送出不使用排程');
    if (flow.invitation !== undefined) {
      fieldsOnly_(flow.invitation, ['subject', 'body', 'itemColumns'], '邀請信');
      requireThat_(typeof flow.invitation.subject === 'string' && flow.invitation.subject.trim() &&
        typeof flow.invitation.body === 'string', '邀請信須有主旨與內文');
      if (flow.invitation.itemColumns !== undefined) {
        requireThat_(Array.isArray(flow.invitation.itemColumns) && flow.invitation.itemColumns.length > 0 &&
          flow.invitation.itemColumns.every(id => byId.has(id) && !flow.editColumns.includes(id)),
        '邀請信的項目欄位須存在，且不能包含待填寫的欄位');
      }
    }
    const keys = new Set();
    for (const row of rows) {
      const assignee = email_(row[byId.get(flow.assigneeColumn)]);
      requireThat_(emailLooksValid_(assignee), '有資料未提供有效的分配帳號');
      const key = rowKey_(row, flow.keys, byId);
      requireThat_(!keys.has(key), '總表配對鍵重複');
      keys.add(key);
      row[byId.get(flow.assigneeColumn)] = assignee;
      row[byId.get(flow.statusColumn)] = '未送出';
      if (!groups.has(assignee)) groups.set(assignee, []);
      groups.get(assignee).push(row);
    }
    requireThat_(groups.size <= 12, '原型最多支援 12 個分表');
  }
  return {config, rows, byId, groups};
}

function columnLetter_(index) {
  let label = '';
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) {
    label = String.fromCharCode(65 + (n - 1) % 26) + label;
  }
  return label;
}

function criteria_(value) {
  const escaped = String(value === null ? '' : value).replace(/~/g, '~~')
    .replace(/\*/g, '~*').replace(/\?/g, '~?').replace(/"/g, '""');
  return '"=' + escaped + '"';
}

function statisticsPlan_(plan) {
  const range = id => {
    const col = columnLetter_(plan.byId.get(id));
    return "'資料'!" + col + '2:' + col;
  };
  const output = [];
  for (const stat of plan.config.statistics || []) {
    const groups = stat.groupBy === undefined ? [null] :
      [...new Set(plan.rows.map(row => row[plan.byId.get(stat.groupBy)]).filter(v => !isBlank_(v)))];
    for (const group of groups) {
      const filters = [...stat.filters];
      if (stat.groupBy !== undefined) filters.push({column: stat.groupBy, equals: group});
      const args = filters.map(f => range(f.column) + ',' + criteria_(f.equals));
      const count = args.length ? 'COUNTIFS(' + args.join(',') + ')' : "COUNTA('資料'!A2:A)";
      let expression = count;
      if (stat.type === 'remaining') expression = 'MAX(0,' + stat.capacity + '-' + count + ')';
      if (stat.type === 'average') {
        const avg = args.length ? 'AVERAGEIFS(' + [range(stat.column), ...args].join(',') + ')' :
          'AVERAGE(' + range(stat.column) + ')';
        expression = 'IFERROR(' + avg + ',"尚無資料")';
      }
      output.push([stat.label, group === null ? '' : group, '=' + expression]);
    }
  }
  return output;
}

function workflowPlan_(config, masterRows, assignee, childRows, submit) {
  const byId = new Map(config.columns.map((column, i) => [column.id, i]));
  const flow = config.workflow;
  const masterIndex = new Map();
  masterRows.forEach((row, index) => {
    if (row.every(isBlank_)) return;
    const key = rowKey_(row, flow.keys, byId);
    requireThat_(!masterIndex.has(key), '總表配對鍵重複');
    masterIndex.set(key, {index, row});
  });
  const assigneeIndex = byId.get(flow.assigneeColumn);
  const statusIndex = byId.get(flow.statusColumn);
  const expected = new Set([...masterIndex].filter(([, item]) => email_(item.row[assigneeIndex]) === assignee)
    .map(([key]) => key));
  const visited = new Set();
  const result = [];
  for (const child of childRows) {
    const key = rowKey_(child, flow.keys, byId);
    requireThat_(!visited.has(key) && expected.has(key) && email_(child[assigneeIndex]) === assignee, '分表資料與分配範圍不符');
    visited.add(key);
    const target = masterIndex.get(key);
    const values = flow.editColumns.map(id => {
      const index = byId.get(id);
      return {index, value: checkedValue_(config.columns[index], child[index], submit && flow.required.includes(id))};
    });
    if (!submit && target.row[statusIndex] === '已送出') continue;
    result.push({index: target.index, values});
  }
  requireThat_(visited.size === expected.size && expected.size > 0, '分表紀錄不完整');
  return result;
}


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

function writeTable_(sheet, columns, rows) {
  if (columns.length > sheet.getMaxColumns()) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), columns.length - sheet.getMaxColumns());
  }
  if (rows.length + 1 > sheet.getMaxRows()) {
    sheet.insertRowsAfter(sheet.getMaxRows(), rows.length + 1 - sheet.getMaxRows());
  }
  const header = sheet.getRange(1, 1, 1, columns.length);
  header.setValues([columns.map(c => literalCell_(c.label))]).setFontWeight('bold').setBackground('#DCE9F5');
  if (rows.length) sheet.getRange(2, 1, rows.length, columns.length).setValues(rows.map(row => row.map(literalCell_)));
  columns.forEach((column, index) => {
    let rule = SpreadsheetApp.newDataValidation().setAllowInvalid(false);
    if (column.options) {
      rule = rule.requireValueInList(column.options, true);
    } else if (column.integer) {
      const cell = columnLetter_(index) + '2';
      rule = rule.requireFormulaSatisfied('=OR(ISBLANK(' + cell + '),IF(ISNUMBER(' + cell + '),AND(' +
        cell + '=INT(' + cell + '),' + cell + '>=' + column.integer[0] + ',' +
        cell + '<=' + column.integer[1] + '),FALSE))');
    } else {
      return;
    }
    sheet.getRange(2, index + 1, sheet.getMaxRows() - 1).setDataValidation(rule.build());
  });
  sheet.setFrozenRows(1);
  sheet.autoResizeColumns(1, columns.length);
}

function writeStatistics_(spreadsheet, plan) {
  const rows = statisticsPlan_(plan);
  if (!rows.length) return;
  const sheet = spreadsheet.insertSheet('統計');
  sheet.getRange(1, 1, 1, 3).setValues([['項目', '分組', '結果']]).setFontWeight('bold');
  if (rows.length + 1 > sheet.getMaxRows()) {
    sheet.insertRowsAfter(sheet.getMaxRows(), rows.length + 1 - sheet.getMaxRows());
  }
  sheet.getRange(2, 1, rows.length, 2).setValues(rows.map(row => row.slice(0, 2).map(literalCell_)));
  sheet.getRange(2, 3, rows.length, 1).setFormulas(rows.map(row => [row[2]]));
  sheet.setFrozenRows(1);
  sheet.autoResizeColumns(1, 3);
}

function privateSheetProtection_(sheet, owner, openRanges) {
  const protections = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET);
  requireThat_(protections.length <= 1, '工作表保護設定有異常');
  const protection = protections[0] || sheet.protect().setDescription('三模式原型管理的工作表');
  protection.setWarningOnly(false);
  protection.addEditor(owner);
  const editors = protection.getEditors().filter(user => email_(user.getEmail()) !== owner);
  if (editors.length) protection.removeEditors(editors);
  if (protection.canDomainEdit()) protection.setDomainEdit(false);
  protection.setUnprotectedRanges(openRanges);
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

function createFromJson(jsonText) {
  const owner = admin_(false);
  return withLock_(() => {
    const plan = validateConfig_(JSON.parse(jsonText));
    const jobId = Utilities.getUuid();
    const {rows, ...config} = plan.config;
    const job = {owner, config, status: 'building', count: plan.groups.size};
    saveJson_(jobKey_(jobId), job);
    const master = SpreadsheetApp.create(config.title);
    job.masterId = master.getId();
    saveJson_(jobKey_(jobId), job);
    writeTable_(master.getSheets()[0].setName('資料'), config.columns, plan.rows);
    writeStatistics_(master, plan);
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
        writeTable_(sheet, config.columns, rows);
        const editable = config.workflow.editColumns.map(id => sheet.getRange(2, plan.byId.get(id) + 1, rows.length));
        privateSheetProtection_(sheet, owner, editable);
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
  const owner = admin_(false);
  requireThat_(properties_().getProperty(PROTOTYPE_LIVE) === 'true', '尚未允許測試分享與寄信');
  return withLock_(() => {
    const job = readyJob_(jobId);
    requireThat_(job.owner === owner && Number.isInteger(index) && index >= 0 && index < job.count, '分表序號無效');
    const key = groupKey_(jobId, index);
    const group = loadJson_(key);
    requireThat_(group.delivery === 'none', '已處理邀請或寄送狀態待查，請先核對寄件紀錄');
    requireThat_(!/@example\.(com|org|net)$/i.test(group.assignee), '請使用自己控制的測試帳號');
    const url = ScriptApp.getService().getUrl();
    requireThat_(url && url.endsWith('/exec'), '請先部署 Web App');
    const token = Utilities.getUuid() + Utilities.getUuid();
    const invitation = job.config.workflow.invitation || {subject: '填寫邀請', body: '請開啟專屬頁面填寫並確認送出。'};
    let body = invitation.body;
    if (invitation.itemColumns) {
      const columns = job.config.columns;
      const assigneeColumn = columns.findIndex(column => column.id === job.config.workflow.assigneeColumn);
      const itemColumns = invitation.itemColumns.map(id => columns.findIndex(column => column.id === id));
      const items = masterContext_(job).rows.filter(row => email_(row[assigneeColumn]) === group.assignee)
        .map(row => '• ' + itemColumns.map(index => row[index]).join('／'));
      requireThat_(items.length > 0, '此帳號目前沒有分配項目');
      body += '\n\n負責項目\n' + items.join('\n');
    }
    saveJson_(tokenKey_(token), {jobId, index, expiresAt: Date.now() + 7 * 86400000});
    DriveApp.getFileById(group.fileId).addEditor(group.assignee);
    group.delivery = 'pending';
    saveJson_(key, group);
    MailApp.sendEmail(group.assignee, invitation.subject, body + '\n\n' + url + '?token=' + encodeURIComponent(token));
    group.delivery = 'sent';
    saveJson_(key, group);
    return {sent: true};
  });
}

function linkContext_(token) {
  requireThat_(typeof token === 'string' && /^[a-f\d-]{72}$/i.test(token), '連結無效');
  const binding = loadJson_(tokenKey_(token));
  requireThat_(Date.now() < binding.expiresAt, '連結已過期');
  const job = readyJob_(binding.jobId);
  const key = groupKey_(binding.jobId, binding.index);
  const group = loadJson_(key);
  const actor = email_(Session.getActiveUser().getEmail());
  requireThat_(actor && actor === group.assignee, '請以受邀帳號開啟連結，並確認部署能辨識登入身分');
  requireThat_(email_(Session.getEffectiveUser().getEmail()) === job.owner, '部署的執行身分不符');
  return {job, key, group};
}

function doGet(event) {
  try {
    const token = event && event.parameter && event.parameter.token;
    const {group} = linkContext_(token);
    const url = 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(group.fileId) + '/edit';
    if (group.status === 'complete') return HtmlService.createHtmlOutput('<p>這份資料已送出。</p>');
    return HtmlService.createHtmlOutput(
      '<meta charset="utf-8"><h1>填寫與送出</h1><p><a target="_blank" rel="noopener" href="' + url +
      '">開啟我的填寫表</a></p><p>確認後，這份表的填寫欄會鎖定，資料會回寫總表。</p>' +
      '<button id="submit">確認送出</button><p id="result" role="status"></p>' +
      '<script>const button=document.getElementById("submit");const result=document.getElementById("result");' +
      'button.onclick=()=>{if(!confirm("確定要送出並鎖定嗎？"))return;button.disabled=true;' +
      'google.script.run.withSuccessHandler(()=>{result.textContent="已送出。";})' +
      '.withFailureHandler(e=>{result.textContent=e.message;button.disabled=false;})' +
      '.submitFromLink(' + JSON.stringify(token) + ');};</script>');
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

function readGroup_(config, sheets) {
  return sheets.flatMap(tab => {
    const headers = tab.sheet.getRange(1, 1, 1, config.columns.length).getValues()[0];
    requireThat_(headers.every((value, index) => value === config.columns[index].label), '分表欄位已變更');
    const range = tab.sheet.getRange(2, 1, tab.rows, config.columns.length);
    const formulas = range.getFormulas();
    requireThat_(formulas.every(row => row.every(value => value === '')), '填寫區請使用純值，不能包含公式');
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
  for (const change of changes) {
    for (const cell of change.values) sheet.getRange(change.index + 2, cell.index + 1).setValue(literalCell_(cell.value));
  }
  SpreadsheetApp.flush();
  if (statusColumn !== null) {
    for (const change of changes) sheet.getRange(change.index + 2, statusColumn + 1).setValue('已送出');
    SpreadsheetApp.flush();
  }
}

function submitFromLink(token) {
  return withLock_(() => {
    const {job, key, group} = linkContext_(token);
    if (group.status === 'complete') return {submitted: true};
    const config = job.config;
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
        for (const tab of sheets) {
          const editable = config.workflow.editColumns.map(id =>
            tab.sheet.getRange(2, config.columns.findIndex(column => column.id === id) + 1, tab.rows));
          privateSheetProtection_(tab.sheet, job.owner, editable);
        }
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
    group.status = 'complete';
    saveJson_(key, group);
    return {submitted: true};
  });
}

function runSyncNow(jobId) {
  admin_(false);
  return withLock_(() => syncJob_(jobId));
}

function syncJob_(jobId) {
  const job = readyJob_(jobId);
  requireThat_(job.config.mode === 'sync', '只有持續同步模式可執行同步');
  const master = masterContext_(job);
  const failures = [];
  let written = 0;
  for (let index = 0; index < job.count; index++) {
    try {
      const group = loadJson_(groupKey_(jobId, index));
      if (group.status !== 'open') continue;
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
    const job = readyJob_(jobId);
    requireThat_(job.config.mode === 'sync', '只有持續同步模式可安裝排程');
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


/** Resume one generated job. The generated entry point supplies the config and stable key. */
function resumeGeneratedJob_(key, config) {
  const owner = admin_(false);
  return withLock_(() => {
    const plan = validateConfig_(config);
    const properties = properties_();
    const stored = properties.getProperty(key);
    const progress = stored ? JSON.parse(stored) : {jobId: Utilities.getUuid(), nextGroup: 0};
    const save = () => saveJson_(key, progress);
    if (!stored) save();
    if (progress.done) return progress;

    const jobId = progress.jobId;
    const {rows, ...settings} = config;
    const job = {owner, config: settings, status: 'building', count: plan.groups.size};
    const deadline = Date.now() + 20000;
    if (!progress.masterId) {
      progress.masterId = findOrCreateGeneratedBook_('表格初始化 ' + jobId + ' 總表').getId();
      save();
    }
    job.masterId = progress.masterId;
    saveJson_(jobKey_(jobId), job);
    if (!progress.masterReady) {
      const book = SpreadsheetApp.openById(job.masterId);
      book.rename(config.title);
      const sheet = book.getSheetByName('資料') || book.getSheets()[0].setName('資料');
      writeTable_(sheet, config.columns, plan.rows);
      writeGeneratedStatistics_(book, plan);
      SpreadsheetApp.flush();
      progress.masterReady = true;
      progress.masterUrl = book.getUrl();
      save();
    }

    const groups = Array.from(plan.groups.entries());
    while (progress.nextGroup < groups.length && Date.now() < deadline) {
      const index = progress.nextGroup;
      const [assignee, assignedRows] = groups[index];
      if (!progress.childId) {
        progress.childId = findOrCreateGeneratedBook_('表格初始化 ' + jobId + ' 分表 ' + index).getId();
        save();
      }
      const book = SpreadsheetApp.openById(progress.childId);
      book.rename(config.title + '－分表 ' + (index + 1));
      const partitions = new Map();
      const category = config.workflow.categoryColumn;
      for (const row of assignedRows) {
        const label = category ? String(row[plan.byId.get(category)] || '未分類') : '資料';
        if (!partitions.has(label)) partitions.set(label, []);
        partitions.get(label).push(row);
      }
      const tabs = [];
      let tabIndex = 0;
      for (const [label, tabRows] of partitions) {
        const name = category ? '類別 ' + (tabIndex + 1) + ' ' + label.replace(/[\x00-\x1F\[\]:*?/\\]/g, ' ').slice(0, 70) : '資料';
        const sheet = book.getSheetByName(name) || (tabIndex === 0 ? book.getSheets()[0].setName(name) : book.insertSheet(name));
        writeTable_(sheet, config.columns, tabRows);
        const editable = config.workflow.editColumns.map(id => sheet.getRange(2, plan.byId.get(id) + 1, tabRows.length));
        privateSheetProtection_(sheet, owner, editable);
        tabs.push({id: sheet.getSheetId(), rows: tabRows.length});
        tabIndex++;
      }
      SpreadsheetApp.flush();
      saveJson_(groupKey_(jobId, index), {assignee, fileId: book.getId(), tabs, status: 'open', delivery: 'none'});
      progress.nextGroup++;
      delete progress.childId;
      save();
    }
    if (progress.nextGroup === groups.length) {
      job.status = 'ready';
      saveJson_(jobKey_(jobId), job);
      progress.done = true;
      progress.count = groups.length;
      save();
    }
    return progress;
  });
}

function findOrCreateGeneratedBook_(name) {
  const files = DriveApp.getFilesByName(name);
  if (!files.hasNext()) return SpreadsheetApp.create(name);
  const file = files.next();
  requireThat_(!files.hasNext(), '同一初始化工作找到多份候選表格，請核對 Drive');
  return SpreadsheetApp.openById(file.getId());
}

function writeGeneratedStatistics_(book, plan) {
  if (!book.getSheetByName('統計')) return writeStatistics_(book, plan);
  const sheet = book.getSheetByName('統計');
  const rows = statisticsPlan_(plan);
  sheet.getRange(1, 1, 1, 3).setValues([['項目', '分組', '結果']]).setFontWeight('bold');
  if (rows.length + 1 > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), rows.length + 1 - sheet.getMaxRows());
  if (rows.length) {
    sheet.getRange(2, 1, rows.length, 2).setValues(rows.map(row => row.slice(0, 2).map(literalCell_)));
    sheet.getRange(2, 3, rows.length, 1).setFormulas(rows.map(row => [row[2]]));
  }
  sheet.setFrozenRows(1);
  sheet.autoResizeColumns(1, 3);
}


function createGeneratedSpreadsheet() {
  return resumeGeneratedJob_("generated:init:d98397c43190afa2137b2812a8f02a54f59efd7e979c52fcc269c0ea96632524", JSON.parse("{\n  \"mode\": \"sync\",\n  \"title\": \"\u6821\u5712\u8a2d\u5099\u6aa2\u67e5\u8868\",\n  \"columns\": [\n    {\n      \"id\": \"equipment_id\",\n      \"label\": \"\u8a2d\u5099\u7de8\u865f\"\n    },\n    {\n      \"id\": \"space_name\",\n      \"label\": \"\u7a7a\u9593\u540d\u7a31\"\n    },\n    {\n      \"id\": \"equipment_name\",\n      \"label\": \"\u8a2d\u5099\u540d\u7a31\"\n    },\n    {\n      \"id\": \"assignee_email\",\n      \"label\": \"\u8ca0\u8cac\u4eba\u4fe1\u7bb1\"\n    },\n    {\n      \"id\": \"inspection_result\",\n      \"label\": \"\u6aa2\u67e5\u7d50\u679c\",\n      \"options\": [\n        \"\u6b63\u5e38\",\n        \"\u7570\u5e38\"\n      ]\n    },\n    {\n      \"id\": \"safety_score\",\n      \"label\": \"\u5b89\u5168\u5206\u6578\",\n      \"integer\": [\n        0,\n        100\n      ]\n    },\n    {\n      \"id\": \"issue_description\",\n      \"label\": \"\u7570\u5e38\u8aaa\u660e\"\n    },\n    {\n      \"id\": \"submission_status\",\n      \"label\": \"\u9001\u51fa\u72c0\u614b\"\n    }\n  ],\n  \"rows\": [\n    [\n      \"E01\",\n      \"\u5716\u66f8\u9928\",\n      \"\u6ec5\u706b\u5668\",\n      \"inspector-a@example.com\",\n      null,\n      null,\n      null,\n      null\n    ],\n    [\n      \"E01\",\n      \"\u9ad4\u80b2\u9928\",\n      \"\u6ec5\u706b\u5668\",\n      \"inspector-b@example.com\",\n      null,\n      null,\n      null,\n      null\n    ],\n    [\n      \"E02\",\n      \"\u5716\u66f8\u9928\",\n      \"\u6d88\u9632\u71c8\",\n      \"inspector-a@example.com\",\n      null,\n      null,\n      null,\n      null\n    ],\n    [\n      \"E03\",\n      \"\u9ad4\u80b2\u9928\",\n      \"\u6d88\u9632\u71c8\",\n      \"inspector-b@example.com\",\n      null,\n      null,\n      null,\n      null\n    ]\n  ],\n  \"statistics\": [\n    {\n      \"label\": \"\u7570\u5e38\u7b46\u6578\",\n      \"type\": \"count\",\n      \"groupBy\": \"space_name\",\n      \"filters\": [\n        {\n          \"column\": \"submission_status\",\n          \"equals\": \"\u5df2\u9001\u51fa\"\n        },\n        {\n          \"column\": \"inspection_result\",\n          \"equals\": \"\u7570\u5e38\"\n        }\n      ]\n    },\n    {\n      \"label\": \"\u5e73\u5747\u5b89\u5168\u5206\u6578\",\n      \"type\": \"average\",\n      \"column\": \"safety_score\",\n      \"groupBy\": \"space_name\",\n      \"filters\": [\n        {\n          \"column\": \"submission_status\",\n          \"equals\": \"\u5df2\u9001\u51fa\"\n        }\n      ]\n    }\n  ],\n  \"workflow\": {\n    \"assigneeColumn\": \"assignee_email\",\n    \"keys\": [\n      \"equipment_id\",\n      \"space_name\"\n    ],\n    \"editColumns\": [\n      \"inspection_result\",\n      \"safety_score\",\n      \"issue_description\"\n    ],\n    \"required\": [\n      \"inspection_result\",\n      \"safety_score\"\n    ],\n    \"statusColumn\": \"submission_status\",\n    \"categoryColumn\": \"space_name\",\n    \"minutes\": 10,\n    \"invitation\": {\n      \"subject\": \"\u6821\u5712\u8a2d\u5099\u6aa2\u67e5\u4efb\u52d9\u901a\u77e5\",\n      \"body\": \"\u8acb\u5354\u52a9\u524d\u5f80\u6307\u5b9a\u7a7a\u9593\u9032\u884c\u8a2d\u5099\u6aa2\u67e5\uff0c\u586b\u5beb\u6aa2\u67e5\u7d50\u679c\u3001\u5b89\u5168\u5206\u6578\u8207\u7570\u5e38\u8aaa\u660e\uff0c\u78ba\u8a8d\u7121\u8aa4\u5f8c\u8acb\u9001\u51fa\u8868\u55ae\u3002\",\n      \"itemColumns\": [\n        \"equipment_id\",\n        \"space_name\"\n      ]\n    }\n  }\n}"));
}
