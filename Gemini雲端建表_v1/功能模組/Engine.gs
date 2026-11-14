/** JSON validation and workflow shared by the three Google Sheets modes. */
function capabilities() {
  return {
    quick: ['columns', 'dropdown', 'integer_range', 'count', 'average', 'remaining', 'capacity'],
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
    fieldsOnly_(column, ['id', 'label', 'options', 'integer', 'dropdownRows'], '欄位');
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
      return checkedValue_(config.columns[i], value, false);
    });
  });
  const statistics = config.statistics === undefined ? [] : config.statistics;
  requireThat_(Array.isArray(statistics) && statistics.length <= 30, '統計最多 30 項');
  for (const stat of statistics) {
    fieldsOnly_(stat, ['label', 'type', 'filters', 'column', 'groupBy', 'capacity'], '統計');
    requireThat_(typeof stat.label === 'string' && stat.label.trim() && ['count', 'average', 'remaining', 'capacity'].includes(stat.type), '不支援的統計');
    requireThat_(Array.isArray(stat.filters) && stat.filters.length <= 8, '統計條件須為陣列，最多 8 項');
    for (const filter of stat.filters) {
      fieldsOnly_(filter, ['column', 'equals'], '統計條件');
      requireThat_(byId.has(filter.column) && scalar_(filter.equals), '無效的統計條件');
    }
    if (stat.type === 'average') requireThat_(byId.has(stat.column), '平均分數須指定資料欄');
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
    fieldsOnly_(flow, ['assigneeColumn', 'keys', 'editColumns', 'required', 'statusColumn', 'categoryColumn', 'submissionActor', 'minutes', 'invitation'], '流程');
    requireThat_(flow.submissionActor === undefined || ['owner', 'assignee'].includes(flow.submissionActor), '送出角色無效');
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
    if (stat.type === 'capacity') {
      output.push([stat.label, '', '=' + stat.capacity]);
      continue;
    }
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
