// Sheets API compatibility layer for generated server-side spreadsheet operations.
const FileScopedSheets_ = {
  books: new Map(),
  ProtectionType: {SHEET: 'SHEET', RANGE: 'RANGE'},
  openById(id) {
    if (!this.books.has(id)) this.books.set(id, new ApiBook_(id));
    return this.books.get(id);
  },
  flush() { for (const book of this.books.values()) book.flush(); },
  newDataValidation() { return new ApiValidation_(); },
  newRichTextValue() {
    const value = {text: '', url: null};
    return {setText(text) {value.text = text; return this;},
      setLinkUrl(url) {value.url = url; return this;}, build() {return value;}};
  },
};

class ApiBook_ {
  constructor(id) {
    this.id = id;
    this.pending = [];
    this.meta = Sheets.Spreadsheets.get(id, {fields: 'properties,sheets(properties,protectedRanges)'});
    this.sheets = this.meta.sheets.map(sheet => new ApiSheet_(this, sheet));
  }
  getId() {return this.id;}
  getUrl() {return 'https://docs.google.com/spreadsheets/d/' + this.id + '/edit';}
  getSheets() {return this.sheets;}
  getSheetByName(name) {return this.sheets.find(sheet => sheet.getName() === name) || null;}
  rename(title) {this.pending.push({updateSpreadsheetProperties: {properties: {title}, fields: 'title'}}); return this;}
  insertSheet(title) {
    this.flush();
    const result = Sheets.Spreadsheets.batchUpdate({requests: [{addSheet: {properties: {title}}}]}, this.id);
    const sheet = new ApiSheet_(this, {properties: result.replies[0].addSheet.properties});
    this.sheets.push(sheet);
    return sheet;
  }
  flush() {
    if (!this.pending.length) return;
    Sheets.Spreadsheets.batchUpdate({requests: this.pending}, this.id);
    this.pending = [];
  }
}

class ApiSheet_ {
  constructor(book, meta) {this.book = book; this.meta = meta;}
  getParent() {return this.book;}
  getSheetId() {return this.meta.properties.sheetId;}
  getName() {return this.meta.properties.title;}
  getMaxRows() {return this.meta.properties.gridProperties.rowCount;}
  getMaxColumns() {return this.meta.properties.gridProperties.columnCount;}
  setName(title) {this.updateProperties({title}, 'title'); return this;}
  updateProperties(properties, fields) {
    Object.assign(this.meta.properties, properties);
    this.book.pending.push({updateSheetProperties: {properties: {sheetId: this.getSheetId(), ...properties}, fields}});
  }
  setFrozenRows(count) {
    this.meta.properties.gridProperties.frozenRowCount = count;
    this.book.pending.push({updateSheetProperties: {properties: {sheetId: this.getSheetId(), gridProperties: {frozenRowCount: count}}, fields: 'gridProperties.frozenRowCount'}});
    return this;
  }
  grow(dimension, after, count) {
    this.book.pending.push({insertDimension: {range: {sheetId: this.getSheetId(), dimension, startIndex: after, endIndex: after + count}, inheritFromBefore: true}});
    this.meta.properties.gridProperties[dimension === 'ROWS' ? 'rowCount' : 'columnCount'] += count;
    return this;
  }
  insertRowsAfter(after, count) {return this.grow('ROWS', after, count);}
  insertColumnsAfter(after, count) {return this.grow('COLUMNS', after, count);}
  setColumnWidth(column, pixelSize) {
    this.book.pending.push({updateDimensionProperties: {range: {sheetId: this.getSheetId(), dimension: 'COLUMNS', startIndex: column - 1, endIndex: column}, properties: {pixelSize}, fields: 'pixelSize'}});
    return this;
  }
  getLastRow() {
    this.book.flush();
    const values = Sheets.Spreadsheets.Values.get(this.book.id, this.quotedName(), {valueRenderOption: 'FORMULA'}).values || [];
    return values.length;
  }
  quotedName() {return "'" + this.getName().replace(/'/g, "''") + "'";}
  getRange(row, column = 1, rows = 1, columns = 1) {
    if (typeof row === 'string') {
      const match = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/i.exec(row);
      if (!match) throw new Error('不支援的儲存格範圍 ' + row);
      const number = text => [...text.toUpperCase()].reduce((value, char) => value * 26 + char.charCodeAt(0) - 64, 0);
      return new ApiRange_(this, Number(match[2]), number(match[1]), Number(match[4] || match[2]) - Number(match[2]) + 1, number(match[3] || match[1]) - number(match[1]) + 1);
    }
    return new ApiRange_(this, row, column, rows, columns);
  }
  getProtections(type) {
    this.book.flush();
    const meta = Sheets.Spreadsheets.get(this.book.id, {fields: 'sheets(properties,protectedRanges)'}).sheets.find(sheet => sheet.properties.sheetId === this.getSheetId());
    return (meta.protectedRanges || []).filter(item => (item.range.startRowIndex === undefined && item.range.startColumnIndex === undefined) === (type === 'SHEET')).map(item => new ApiProtection_(this, item));
  }
  protect() {return new ApiProtection_(this, {range: {sheetId: this.getSheetId()}});}
}

class ApiRange_ {
  constructor(sheet, row, column, rows, columns) {Object.assign(this, {sheet, row, column, rows, columns});}
  getSheet() {return this.sheet;}
  getRow() {return this.row;}
  getColumn() {return this.column;}
  getNumRows() {return this.rows;}
  getNumColumns() {return this.columns;}
  getLastRow() {return this.row + this.rows - 1;}
  getA1Notation() {return columnLetter_(this.column - 1) + this.row + ':' + columnLetter_(this.column + this.columns - 2) + this.getLastRow();}
  grid() {return {sheetId: this.sheet.getSheetId(), startRowIndex: this.row - 1, endRowIndex: this.getLastRow(), startColumnIndex: this.column - 1, endColumnIndex: this.column + this.columns - 1};}
  a1() {return this.sheet.quotedName() + '!' + this.getA1Notation();}
  read(formulas) {
    this.sheet.book.flush();
    const response = Sheets.Spreadsheets.get(this.sheet.book.id, {ranges: [this.a1()], includeGridData: true, fields: 'sheets(data(rowData(values(effectiveValue,userEnteredValue,effectiveFormat.numberFormat))))'});
    const data = response.sheets?.[0]?.data?.[0]?.rowData || [];
    return Array.from({length: this.rows}, (_, i) => Array.from({length: this.columns}, (_, j) => {
      const cell = data[i]?.values?.[j] || {};
      if (formulas) return cell.userEnteredValue?.formulaValue || '';
      const value = cell.effectiveValue || {};
      if (value.errorValue) return value.errorValue.message;
      if (value.numberValue !== undefined && ['DATE', 'DATE_TIME'].includes(cell.effectiveFormat?.numberFormat?.type)) {
        // Google Sheets serial dates represent local wall-clock time.
        const date = new Date(Math.round((value.numberValue - 25569) * 86400000));
        return Utilities.parseDate(Utilities.formatDate(date, 'UTC', 'yyyy-MM-dd HH:mm:ss'), this.sheet.book.meta.properties.timeZone || 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss');
      }
      return value.numberValue ?? value.stringValue ?? value.boolValue ?? '';
    }));
  }
  getValues() {return this.read(false);}
  getFormulas() {return this.read(true);}
  getValue() {return this.getValues()[0][0];}
  getFormula() {return this.getFormulas()[0][0];}
  setValue(value) {return this.setValues(Array.from({length:this.rows},()=>Array(this.columns).fill(value)));}
  setFormulas(values) {return this.setValues(values);}
  setValues(values) {
    if (values.length !== this.rows || values.some(row => row.length !== this.columns)) throw new Error('寫入資料大小不符');
    const zone = this.sheet.book.meta.properties.timeZone || 'Asia/Taipei';
    const rows = values.map(row => ({values: row.map(value => {
      if (value === null || value === '') return {userEnteredValue: {}};
      if (value instanceof Date) {
        const wallClock = Utilities.formatDate(value, zone, "yyyy-MM-dd'T'HH:mm:ss");
        return {userEnteredValue: {numberValue: Date.parse(wallClock + 'Z') / 86400000 + 25569}};
      }
      const type = typeof value === 'number' ? 'numberValue' : typeof value === 'boolean' ? 'boolValue' : String(value).startsWith('=') ? 'formulaValue' : 'stringValue';
      if (type === 'stringValue' && String(value).startsWith("'")) value = String(value).slice(1);
      return {userEnteredValue: {[type]: value}};
    })}));
    this.sheet.book.pending.push({updateCells: {range: this.grid(), rows, fields: 'userEnteredValue'}});
    return this;
  }
  format(value, fields) {this.sheet.book.pending.push({repeatCell: {range: this.grid(), cell: {userEnteredFormat: value}, fields: 'userEnteredFormat.' + fields}}); return this;}
  setFontWeight(value) {return this.format({textFormat: {bold: value === 'bold'}}, 'textFormat.bold');}
  setWrap(value) {return this.format({wrapStrategy: value ? 'WRAP' : 'OVERFLOW_CELL'}, 'wrapStrategy');}
  setBackground(hex) {return this.format({backgroundColor: {red: parseInt(hex.slice(1,3),16)/255, green: parseInt(hex.slice(3,5),16)/255, blue: parseInt(hex.slice(5,7),16)/255}}, 'backgroundColor');}
  setNumberFormat(pattern) {return this.format({numberFormat: {type: /[yd]/i.test(pattern) ? 'DATE' : pattern.includes('%') ? 'PERCENT' : 'NUMBER', pattern}}, 'numberFormat');}
  setDataValidation(rule) {this.sheet.book.pending.push({setDataValidation: {range: this.grid(), rule}}); return this;}
  insertCheckboxes() {this.setDataValidation({condition: {type: 'BOOLEAN'}, strict: true, showCustomUi: true}); return this.setValue(false);}
  isChecked() {return this.getValue() === true;}
  uncheck() {return this.setValue(false);}
  clearContent() {return this.setValues(Array.from({length:this.rows},()=>Array(this.columns).fill('')));}
  sort(spec) {this.sheet.book.pending.push({sortRange: {range: this.grid(), sortSpecs: [{dimensionIndex: spec.column - 1, sortOrder: spec.ascending ? 'ASCENDING' : 'DESCENDING'}]}}); return this;}
  protect() {return new ApiProtection_(this.sheet, {range:this.grid()});}
  setRichTextValues(values) {
    const rows = values.map(row=>({values:row.map(value=>({userEnteredValue:{stringValue:value.text},userEnteredFormat:{textFormat:{link:value.url ? {uri:value.url} : {}}}}))}));
    this.sheet.book.pending.push({updateCells:{range:this.grid(),rows,fields:'userEnteredValue,userEnteredFormat.textFormat.link'}});
    return this;
  }
}

class ApiValidation_ {
  constructor() {this.rule = {strict:true};}
  setAllowInvalid(value) {this.rule.strict = !value; return this;}
  requireValueInList(values, show) {this.rule.condition={type:'ONE_OF_LIST',values:values.map(userEnteredValue=>({userEnteredValue}))};this.rule.showCustomUi=show;return this;}
  requireDate() {this.rule.condition={type:'DATE_IS_VALID'};return this;}
  requireFormulaSatisfied(userEnteredValue) {this.rule.condition={type:'CUSTOM_FORMULA',values:[{userEnteredValue}]};return this;}
  build() {return this.rule;}
}

class ApiProtection_ {
  constructor(sheet, data) {this.sheet=sheet;this.data=data;}
  update(changes) {
    Object.assign(this.data,changes);
    this.sheet.book.flush();
    if (!this.data.protectedRangeId) {
      const result=Sheets.Spreadsheets.batchUpdate({requests:[{addProtectedRange:{protectedRange:this.data}}]},this.sheet.book.id);
      this.data=result.replies[0].addProtectedRange.protectedRange;
    } else Sheets.Spreadsheets.batchUpdate({requests:[{updateProtectedRange:{protectedRange:this.data,fields:Object.keys(changes).join(',')}}]},this.sheet.book.id);
    return this;
  }
  getDescription() {return this.data.description || '';}
  setDescription(description) {return this.update({description});}
  setWarningOnly(warningOnly) {return this.update({warningOnly});}
  getEditors() {return (this.data.editors?.users || []).map(email=>({getEmail:()=>email}));}
  addEditor(email) {return this.update({editors:{...this.data.editors,users:[...new Set([...(this.data.editors?.users || []),email])]}});}
  removeEditors(users) {const remove=new Set(users.map(user=>typeof user==='string'?user:user.getEmail()));return this.update({editors:{...this.data.editors,users:(this.data.editors?.users || []).filter(email=>!remove.has(email))}});}
  canDomainEdit() {return this.data.editors?.domainUsersCanEdit === true;}
  setDomainEdit(value) {return this.update({editors:{...this.data.editors,domainUsersCanEdit:value}});}
  setUnprotectedRanges(ranges) {return this.update({unprotectedRanges:ranges.map(range=>range.grid())});}
  remove() {this.sheet.book.flush();Sheets.Spreadsheets.batchUpdate({requests:[{deleteProtectedRange:{protectedRangeId:this.data.protectedRangeId}}]},this.sheet.book.id);}
}
