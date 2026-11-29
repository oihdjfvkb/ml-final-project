# 織格 WeaveSheet 權限縮權歷程

更新日期：2026-11-30

## 調整目標

縮小建表時 Google Drive OAuth 範圍，並評估能否以 Sheets API 取代 `SpreadsheetApp`，進一步移除完整試算表檔案權限。Apps Script 專案管理 OAuth、建表專案執行 OAuth、寄信和排程各自用途不同，需分開檢視。

## 範圍與實作

- 原始執行範圍由 `cloud.py` 的 `SCRIPT_SCOPES` 管理。單表不要求寄送邀請，因此不請求 `script.send_mail`；分表模式若啟用邀請信仍使用寄信權限。
- Drive 縮權試驗以 Advanced Drive service 的 `drive.file` 建立、尋找及管理本次工作流程的檔案，取代完整 Drive 範圍。外部 API 呼叫使用 `script.external_request`。
- Sheets API 原型把表格讀寫及格式設定包在 `FileScopedSheets.gs`，並以 `SheetsTransport.gs` 批次回寫，目標是評估移除完整 `spreadsheets` 範圍。
- 新建網頁建表任務預設啟用 `drive.file` 與 Sheets API；將 `WEAVESHEET_FILE_SCOPED_DRIVE` 或 `WEAVESHEET_FILE_SCOPED_SHEETS` 設為 `0` 可在部署新任務時停用相應功能。已部署的任務沿用原本設定。

## 已取得的實測證據

| 項目 | 結果 | 可支持的結論 |
| --- | --- | --- |
| 獨立 Apps Script 權限探針 | `drive.file` 可建立兩份試算表，重複執行也能再次建立 | 建檔用途可使用個別檔案範圍；不代表所有產品流程都通過 |
| 織格整合縮權建置 | Google Drive 採 `drive.file` 時建立單表；分表模式建立總表、兩份分表與使用說明 | 驗證建置及初始化路徑可行 |
| Sheets API 原型 | 已在不含 `spreadsheets` OAuth scope 的實驗設定建立表格並完成初始化 | 只證明建檔和初始設定路徑可行，不足以代表所有讀寫、欄位規則及工作流程 |
| 寫入速度小樣本 | 100 個數值儲存格、5 輪交替；`setValue`+flush 中位數 442 ms，Sheets API batch 中位數 336 ms | 此小樣本 API 批次約快 24%；不能外推整體建表或大型資料的速度 |

## 驗收界線

上述整合建置證據尚未涵蓋兩個副帳實際登入後的跨帳號分表編輯與提交。分表分享、欄位驗證、正式送出鎖定、總表即時回寫、定時同步與不同欄位型別仍需分項實測；在取得對應操作紀錄前，不將其記為已通過。也不能僅由 API 原型成功初始化，推論 `FileScopedSheets.gs` 已完整取代 `SpreadsheetApp`。

## 專案授權說明

Apps Script Management API 建立及部署專案所用的 OAuth 權限，與建表後由 Apps Script 執行工作所需的 Drive、Sheets、寄信或排程範圍不同。縮減其中一組，不會自動消除另一組；寄信和時間觸發器只應在功能確實啟用時保留對應範圍。
