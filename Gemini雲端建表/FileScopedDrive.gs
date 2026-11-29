// Drive API calls use drive.file. Sheets operations still use SpreadsheetApp.
const FileScopedDrive_ = {
  fields: 'id,name,mimeType,trashed,webViewLink,owners(emailAddress)',

  wrap(file) {
    const id = file.id;
    return {
      getId: () => id,
      getName: () => file.name,
      getMimeType: () => file.mimeType,
      isTrashed: () => file.trashed === true,
      getOwner: () => file.owners?.[0]?.emailAddress
        ? {getEmail: () => file.owners[0].emailAddress} : null,
      getUrl: () => file.webViewLink || 'https://drive.google.com/open?id=' + encodeURIComponent(id),
      setName: name => Drive.Files.update({name}, id),
      setTrashed: trashed => Drive.Files.update({trashed}, id),
      addEditor: emailAddress => Drive.Permissions.create(
        {type: 'user', role: 'writer', emailAddress}, id, {sendNotificationEmail: false}),
      setContent: text => Drive.Files.update(
        {mimeType: file.mimeType}, id, Utilities.newBlob(text, file.mimeType, file.name)),
      getBlob: () => UrlFetchApp.fetch(
        'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?alt=media',
        {headers: {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()}}).getBlob(),
    };
  },

  getFileById(id) {
    return this.wrap(Drive.Files.get(id, {fields: this.fields}));
  },

  getFilesByName(name) {
    const escaped = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const files = [];
    let pageToken;
    do {
      const page = Drive.Files.list({
        q: "trashed = false and name = '" + escaped + "'",
        fields: 'nextPageToken,files(' + this.fields + ')',
        pageToken,
      });
      files.push(...(page.files || []));
      pageToken = page.nextPageToken;
    } while (pageToken && files.length < 2);
    let index = 0;
    return {hasNext: () => index < files.length, next: () => this.wrap(files[index++])};
  },

  createFile(name, text, mimeType) {
    return this.wrap(Drive.Files.create({name, mimeType}, Utilities.newBlob(text, mimeType, name),
      {fields: this.fields}));
  },

  createSpreadsheet(name) {
    const file = Drive.Files.create({name, mimeType: 'application/vnd.google-apps.spreadsheet'});
    return SpreadsheetApp.openById(file.id);
  },
};
