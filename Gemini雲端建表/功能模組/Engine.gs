/** JSON validation and workflow shared by the three Google Sheets modes. */
function capabilities() {
  return {
    quick: ['columns', 'dropdown', 'integer_range', 'date', 'time_parts', 'input_blocks', 'auto_sort', 'count', 'average', 'sum', 'difference', 'remaining', 'capacity'],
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

function invitationColumnIndex_(config, label) {
  const index = config.columns.findIndex(column => column.label === label);
  requireThat_(index !== -1, '邀請信指定的欄位不存在：' + label);
  const {id} = config.columns[index];
  const {editColumns, statusColumn} = config.workflow;
  requireThat_(!editColumns.includes(id) && id !== statusColumn, '邀請信只能帶入分表中的固定資料欄位：' + label);
  return index;
}

function renderInvitationText_(text, config, values, assignedRows, allowList = false) {
  return text.replace(/\{\{([^{}\r\n]*)\}\}|\{\{/g, (token, key) => {
    requireThat_(key !== undefined, '邀請信變數須以 {{ 和 }} 包住');
    key = key.trim();
    if (Object.prototype.hasOwnProperty.call(values, key)) return values[key];
    const field = /^(欄位|清單)\s*[:：]\s*(.+)$/.exec(key);
    requireThat_(field && (field[1] === '欄位' || allowList), '此處不支援邀請信變數 ' + token);
    const [, kind, label] = field;
    if (kind === '清單') {
      const labels = label.split('｜').map(name => name.trim());
      requireThat_(labels.every(Boolean), '請填入清單欄名，並用「｜」分隔');
      const indices = labels.map(name => invitationColumnIndex_(config, name));
      const rows = assignedRows();
      requireThat_(rows.length > 0, '此帳號目前沒有分配項目');
      return rows.map(row => '• ' + indices.map(index =>
        String(row[index] ?? '').trim().replace(/[\r\n]+/g, ' ') || '—').join('｜')).join('\n');
    }
    const index = invitationColumnIndex_(config, label);
    const entries = new Set(assignedRows().map(row => String(row[index] ?? '').trim()).filter(Boolean));
    requireThat_(entries.size > 0, '收件者的分配資料中沒有可帶入的值：' + label);
    return [...entries].join('、');
  });
}

function validateInvitationText_(subject, body) {
  requireThat_(subject.trim() && !/[\x00-\x1f\x7f]/.test(subject) && subject.length <= 120,
    '邀請信主旨限 120 字且不可換行，請核對代入後的主旨');
  requireThat_(body.trim() && body.length <= 3500,
    '邀請信內文須有內容且限 3500 字，請核對代入後的內文');
}

function invitationCopy_(shared, override) {
  return {
    subject: override?.subject ?? shared.subject,
    body: override?.body ?? shared.body,
  };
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

function assigneeCanSubmit_(flow) {
  return flow.allowAssigneeSubmit ?? (flow.submissionActor === 'assignee');
}

function ownerCanSubmit_(flow) {
  return flow.allowOwnerSubmit ?? true;
}

function hasScheduledSync_(config) {
  return config.mode === 'sync' && [5, 10, 15, 30].includes(config.workflow?.minutes);
}

function accessTime_(value) {
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})[+-](?:[01]\d|2[0-3]):[0-5]\d$/.exec(value);
  requireThat_(match && !match[1].startsWith('0000-'), '時間格式須為 YYYY-MM-DDTHH:mm±HH:mm，不含秒');
  const local = new Date(match[1] + 'Z');
  const instant = Date.parse(value);
  requireThat_(Number.isFinite(instant) && Number.isFinite(local.getTime()) &&
    local.toISOString().slice(0, 16) === match[1], '日期或時間無效');
  return instant;
}

function accessWindow_(flow, group, action) {
  return group.accessWindows?.[action] ?? flow.accessWindows?.[action];
}

function validateAccessWindow_(window) {
  fieldsOnly_(window, ['start', 'end'], '開始與截止時間');
  const start = window.start === undefined ? -Infinity : accessTime_(window.start);
  const end = window.end === undefined ? Infinity : accessTime_(window.end);
  requireThat_(start < end, '開始時間必須早於截止時間');
}

function accessState_(flow, group, action, now = Date.now()) {
  const override = group.accessOverrides?.[action];
  if (override === 'open' || override === 'closed') return override;
  const window = accessWindow_(flow, group, action);
  if (window?.start && now < Date.parse(window.start)) return 'waiting';
  if (window?.end && now >= Date.parse(window.end)) return 'expired';
  return 'open';
}

function validateConfig_(config) {
  fieldsOnly_(config, ['mode', 'title', 'columns', 'rows', 'statistics', 'workflow', 'autoSort', 'statisticsPlacement', 'inputBlocks'], '規格');
  requireThat_(config.statisticsPlacement === undefined || config.mode === 'quick' && config.statisticsPlacement === 'top', '同頁上方統計僅支援單表');
  requireThat_(Object.keys(capabilities()).includes(config.mode), '不支援的模式');
  requireThat_(typeof config.title === 'string' && config.title.trim().length > 0, '請設定表格名稱');
  requireThat_(Array.isArray(config.columns) && config.columns.length > 0 && config.columns.length <= 40, '欄位數必須在 1～40');
  const byId = new Map();
  const labels = new Set();
  config.columns.forEach((column, i) => {
    fieldsOnly_(column, ['id', 'label', 'options', 'integer', 'date', 'dropdownRows', 'timeFrom', 'calculation'], '欄位');
    if (column.date !== undefined) requireThat_(column.date === true && column.options === undefined && column.integer === undefined, '日期欄不可合併下拉或整數限制');
    if (column.date) requireThat_(config.mode === 'quick', '日期欄驗證目前僅支援單表');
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
    if (column.dropdownRows !== undefined) {
      requireThat_(column.options !== undefined && ['data', 'sheet'].includes(column.dropdownRows),
        'dropdownRows 只適用於下拉欄位，且必須是 data 或 sheet');
    }
  });
  requireThat_(Array.isArray(config.rows) && config.rows.length <= 300, '最多支援 300 列');
  const rows = config.rows.map(row => {
    requireThat_(Array.isArray(row) && row.length === byId.size, '資料列寬度與欄位不符');
    return row.map((value, i) => {
      requireThat_(scalar_(value), '資料列只能填文字、數字、布林或空白');
      if (config.columns[i].date) requireThat_(isBlank_(value), '日期欄目前請在建表後填寫');
      return checkedValue_(config.columns[i], value, false);
    });
  });
  if (config.autoSort !== undefined) {
    const sort = config.autoSort;
    fieldsOnly_(sort, ['column', 'ascending', 'waitFor'], '自動排序');
    requireThat_(config.mode === 'quick' && byId.has(sort.column) && typeof sort.ascending === 'boolean', '自動排序僅支援單表且須指定欄位及方向');
    requireThat_(Array.isArray(sort.waitFor) && sort.waitFor.every(id => byId.has(id)), '排序等待欄位不存在');
  }
  config.columns.forEach((column, index) => {
    if (!column.calculation) return;
    const c = column.calculation;
    fieldsOnly_(c, ['op','args','onError'], '運算');
    const ops = ['add','subtract','multiply','divide','percent','eq','ne','gt','gte','lt','lte','if','abs','round','min','max','and','or','not'];
    requireThat_(ops.includes(c.op) && Array.isArray(c.args), '運算設定無效');
    const expected = c.op === 'if' ? 3 : ['abs','not'].includes(c.op) ? 1 : 2;
    requireThat_(['min','max','and','or'].includes(c.op) ? c.args.length >= 2 && c.args.length <= 8 : c.args.length === expected, '運算參數數量不符');
    requireThat_(c.onError === undefined || ['blank','zero'].includes(c.onError), '錯誤處理無效');
    for (const a of c.args) {
      fieldsOnly_(a, ['column','value'], '運算參數');
      requireThat_(Object.keys(a).length === 1 && (a.column ? byId.has(a.column) && byId.get(a.column) < index : a.value !== null && scalar_(a.value)), '運算只能引用前面欄位或常數');
    }
    requireThat_(!column.timeFrom && !column.date && !column.options && !column.integer && config.rows.every(r => isBlank_(r[index])), '運算欄不可混用驗證或初始值');
  });
  for (const column of config.columns) if (column.timeFrom) {
    const source = column.timeFrom;
    fieldsOnly_(source, ['hour', 'minute', 'period', 'periodOffsets'], '組合時間');
    requireThat_(byId.has(source.hour) &&
      column.date === undefined && column.options === undefined && column.integer === undefined, '組合時間欄設定無效');
    for (const key of ['hour', 'minute', 'period']) if (source[key] !== undefined) {
      requireThat_(byId.has(source[key]) && source[key] !== column.id && !config.columns[byId.get(source[key])].timeFrom && !config.columns[byId.get(source[key])].calculation, '時間來源須為其他原始輸入欄');
    }
    if (source.period !== undefined) requireThat_(source.periodOffsets && Object.keys(source.periodOffsets).length &&
      Object.values(source.periodOffsets).every(value => value === 0 || value === 12), '時段偏移須為 0 或 12');
    else requireThat_(source.periodOffsets === undefined, '時段對照須指定時段欄');
    requireThat_(config.rows.every(row => isBlank_(row[byId.get(column.id)])), '組合時間欄初始值請留空');
  }
  if (config.inputBlocks !== undefined) {
    requireThat_(config.mode === 'quick' && Array.isArray(config.inputBlocks) &&
      config.inputBlocks.length >= 1 && config.inputBlocks.length <= 3, '單表可設定 1～3 個輸入區塊');
    for (const block of config.inputBlocks) {
      fieldsOnly_(block, ['label', 'fields', 'required', 'action'], '輸入區塊');
      requireThat_(typeof block.label === 'string' && block.label.trim() && block.label.length <= 80 &&
        block.action === 'append', '輸入區塊必須有名稱及可用的寫入動作');
      requireThat_(Array.isArray(block.fields) && block.fields.length > 0 &&
        new Set(block.fields).size === block.fields.length &&
        block.fields.every(id => byId.has(id) && !config.columns[byId.get(id)].timeFrom && !config.columns[byId.get(id)].calculation),
        '輸入區塊只能使用不重複的原始欄位');
      requireThat_(Array.isArray(block.required) && new Set(block.required).size === block.required.length &&
        block.required.every(id => block.fields.includes(id)), '必填欄位須在輸入區塊內');
    }
  }
  const statistics = config.statistics === undefined ? [] : config.statistics;
  requireThat_(Array.isArray(statistics) && statistics.length <= 30, '統計最多 30 項');
  const priorStatistics = new Map();
  for (const stat of statistics) {
    fieldsOnly_(stat, ['label', 'type', 'filters', 'column', 'groupBy', 'capacity', 'minuend', 'subtrahend'], '統計');
    requireThat_(typeof stat.label === 'string' && stat.label.trim() && ['count', 'average', 'sum', 'difference', 'remaining', 'capacity'].includes(stat.type), '不支援的統計');
    requireThat_(!priorStatistics.has(stat.label), '統計名稱不可重複');
    if (stat.type === 'difference') {
      requireThat_(!stat.filters.length && stat.groupBy === undefined && stat.column === undefined && stat.capacity === undefined, '相減統計只引用其他統計結果');
      for (const label of [stat.minuend, stat.subtrahend]) {
        requireThat_(priorStatistics.has(label) && priorStatistics.get(label).groupBy === undefined, '相減來源須為前面未分組的統計名稱');
      }
    }
    priorStatistics.set(stat.label, stat);
    requireThat_(Array.isArray(stat.filters) && stat.filters.length <= 8, '統計條件須為陣列，最多 8 項');
    for (const filter of stat.filters) {
      fieldsOnly_(filter, ['column', 'equals'], '統計條件');
      requireThat_(byId.has(filter.column) && scalar_(filter.equals), '無效的統計條件');
    }
    if (['average', 'sum'].includes(stat.type)) requireThat_(byId.has(stat.column), '平均或加總須指定資料欄');
    if (stat.groupBy !== undefined) requireThat_(byId.has(stat.groupBy), '分組欄不存在');
    if (stat.type === 'remaining' || stat.type === 'capacity') {
      requireThat_(Number.isSafeInteger(stat.capacity) && stat.capacity >= 0, '名額必須是非負整數');
    }
    if (stat.type === 'capacity') {
      requireThat_(!stat.filters.length && stat.groupBy === undefined && stat.column === undefined, '固定總名額不可篩選或分組');
    }
  }
  const groups = new Map();
  if (config.mode === 'quick') {
    requireThat_(config.workflow === undefined, '快速建表沒有送出或同步設定');
  } else {
    const flow = config.workflow;
    fieldsOnly_(flow, ['assigneeColumn', 'keys', 'editColumns', 'required', 'statusColumn', 'categoryColumn', 'submissionActor', 'allowAssigneeSubmit', 'allowOwnerSubmit', 'minutes', 'invitation', 'accessWindows'], '流程');
    if (flow.accessWindows !== undefined) {
      fieldsOnly_(flow.accessWindows, ['edit', 'submit'], '分表時間');
      for (const [action, window] of Object.entries(flow.accessWindows)) {
        validateAccessWindow_(window);
        requireThat_(action !== 'submit' || assigneeCanSubmit_(flow), '須啟用填寫者自行送出才能限制送出時間');
      }
    }
    requireThat_(flow.submissionActor === undefined || ['owner', 'assignee'].includes(flow.submissionActor), '送出角色無效');
    for (const key of ['allowAssigneeSubmit', 'allowOwnerSubmit']) {
      requireThat_(flow[key] === undefined || typeof flow[key] === 'boolean', key + ' 須為布林值');
    }
    requireThat_(byId.has(flow.assigneeColumn) && byId.has(flow.statusColumn) &&
      flow.assigneeColumn !== flow.statusColumn && !config.columns[byId.get(flow.statusColumn)].options &&
      !config.columns[byId.get(flow.statusColumn)].integer, '須指定不同的分配帳號與自由文字狀態欄');
    for (const key of ['keys', 'editColumns', 'required']) {
      requireThat_(Array.isArray(flow[key]) && new Set(flow[key]).size === flow[key].length &&
        flow[key].every(id => byId.has(id)), '流程欄位不合法：' + key);
    }
    requireThat_(flow.keys.length && flow.editColumns.length && rows.length &&
      flow.required.every(id => flow.editColumns.includes(id)), '缺少配對鍵、可編輯欄或待分配資料');
    const computedIds = new Set(config.columns.filter(column => column.timeFrom || column.calculation).map(column => column.id));
    requireThat_([flow.assigneeColumn, flow.statusColumn, flow.categoryColumn, ...flow.keys, ...flow.editColumns].every(id => !computedIds.has(id)), '組合時間欄不能用於分配、配對、類別、狀態或手動填寫');
    const identity = [flow.assigneeColumn, flow.statusColumn, ...flow.keys];
    if (flow.categoryColumn !== undefined) {
      requireThat_(byId.has(flow.categoryColumn), '類別欄不存在');
      identity.push(flow.categoryColumn);
    }
    requireThat_(!flow.keys.includes(flow.statusColumn) &&
      flow.editColumns.every(id => !identity.includes(id)), '不得修改分配、配對、類別或狀態欄');
    if (flow.minutes !== undefined) {
      requireThat_(hasScheduledSync_(config), '只有已選用定時同步的分表可設定 5、10、15 或 30 分鐘');
    }
    if (flow.invitation !== undefined) {
      fieldsOnly_(flow.invitation, ['subject', 'body', 'itemColumns', 'recipientOverrides'], '邀請信');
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
    if (flow.invitation) {
      const overrides = new Map();
      if (flow.invitation.recipientOverrides !== undefined) {
        requireThat_(Array.isArray(flow.invitation.recipientOverrides), '個別邀請信須為清單');
        for (const override of flow.invitation.recipientOverrides) {
          fieldsOnly_(override, ['recipient', 'subject', 'body'], '個別邀請信');
          const recipient = email_(override.recipient);
          requireThat_(groups.has(recipient) && !overrides.has(recipient), '個別邀請信的收件人不在分表名單中或出現重複');
          requireThat_((override.subject !== undefined || override.body !== undefined) &&
            (override.subject === undefined || typeof override.subject === 'string') &&
            (override.body === undefined || typeof override.body === 'string'), '個別邀請信須指定主旨或內文');
          overrides.set(recipient, override);
        }
      }
      for (const [assignee, assignedRows] of groups) {
        const copy = invitationCopy_(flow.invitation, overrides.get(assignee));
        validateInvitationText_(copy.subject.trim(), copy.body.trim());
        const values = {'收件人信箱': assignee, '表格名稱': config.title};
        const subject = renderInvitationText_(copy.subject, config, values, () => assignedRows);
        const body = renderInvitationText_(copy.body, config, {
          ...values, '分表連結': 'https://docs.google.com/spreadsheets/d/preview/edit',
        }, () => assignedRows, true);
        validateInvitationText_(subject.trim(), body.trim());
      }
    }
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

function statisticsPlan_(plan, firstDataRow = 2) {
  const range = id => {
    const col = columnLetter_(plan.byId.get(id));
    return "'資料'!" + col + firstDataRow + ':' + col;
  };
  const output = [];
  const resultRows = new Map();
  for (const stat of plan.config.statistics || []) {
    if (stat.type === 'difference') {
      const left = resultRows.get(stat.minuend);
      const right = resultRows.get(stat.subtrahend);
      requireThat_(left !== undefined && right !== undefined, '找不到相減來源');
      output.push([stat.label, '', '=C' + left + '-C' + right]);
      resultRows.set(stat.label, output.length + 1);
      continue;
    }
    if (stat.groupBy === undefined) resultRows.set(stat.label, output.length + 2);
    if (stat.type === 'capacity') {
      output.push([stat.label, '', '=' + stat.capacity]);
      continue;
    }
    const groupIndex = plan.byId.get(stat.groupBy);
    const groups = stat.groupBy === undefined ? [null] : [...new Set([
      ...(plan.config.columns?.[groupIndex]?.options || []),
      ...plan.rows.map(row => row[groupIndex]).filter(value => !isBlank_(value)),
    ])];
    for (const group of groups) {
      const filters = [...stat.filters];
      if (stat.groupBy !== undefined) filters.push({column: stat.groupBy, equals: group});
      const args = filters.map(f => range(f.column) + ',' + criteria_(f.equals));
      const count = args.length ? 'COUNTIFS(' + args.join(',') + ')' : "COUNTA('資料'!A" + firstDataRow + ":A)";
      let expression = count;
      if (stat.type === 'sum') expression = args.length ?
        'SUMIFS(' + [range(stat.column), ...args].join(',') + ')' : 'SUM(' + range(stat.column) + ')';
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

function matchAssignedRows_(flow, byId, masterRows, assignee, childRows) {
  const masterIndex = new Map();
  masterRows.forEach((row, index) => {
    if (row.every(isBlank_)) return;
    const key = rowKey_(row, flow.keys, byId);
    requireThat_(!masterIndex.has(key), '總表配對鍵重複');
    masterIndex.set(key, {index, row});
  });
  const assigneeIndex = byId.get(flow.assigneeColumn);
  const expected = new Set([...masterIndex].filter(([, item]) => email_(item.row[assigneeIndex]) === assignee)
    .map(([key]) => key));
  const visited = new Set();
  const matches = childRows.map(child => {
    const key = rowKey_(child, flow.keys, byId);
    requireThat_(!visited.has(key) && expected.has(key) && email_(child[assigneeIndex]) === assignee, '分表資料與分配範圍不符');
    visited.add(key);
    return {child, target: masterIndex.get(key)};
  });
  requireThat_(visited.size === expected.size && expected.size > 0, '分表紀錄不完整');
  return matches;
}

function workflowPlan_(config, masterRows, assignee, childRows, submit) {
  const byId = new Map(config.columns.map((column, i) => [column.id, i]));
  const flow = config.workflow;
  const statusIndex = byId.get(flow.statusColumn);
  const result = [];
  for (const {child, target} of matchAssignedRows_(flow, byId, masterRows, assignee, childRows)) {
    const values = flow.editColumns.map(id => {
      const index = byId.get(id);
      return {index, value: checkedValue_(config.columns[index], child[index], submit && flow.required.includes(id))};
    });
    if (!submit && target.row[statusIndex] === '已送出') continue;
    result.push({index: target.index, values});
  }
  return result;
}
