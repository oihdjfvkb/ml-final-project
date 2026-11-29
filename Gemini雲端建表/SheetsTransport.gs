// Batch submission writes. Data must commit before submission status changes.
const SheetsTransport_ = {
  writeCells(sheet, cells) {
    if (!cells.length) return;
    SpreadsheetApp.flush();
    const prefix = "'" + sheet.getName().replace(/'/g, "''") + "'!";
    const data = cells.map(cell => ({
      range: prefix + columnLetter_(cell.column) + cell.row,
      majorDimension: 'ROWS', values: [[literalCell_(cell.value)]],
    }));
    Sheets.Spreadsheets.Values.batchUpdate({valueInputOption: 'USER_ENTERED', data},
      sheet.getParent().getId());
  },
};
