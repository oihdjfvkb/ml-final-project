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
      writeTable_(sheet, config.columns, plan.rows, config.mode);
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
        writeTable_(sheet, config.columns, tabRows, config.mode);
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
  writeStatistics_(book, plan);
}
