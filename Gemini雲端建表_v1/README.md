# AI 試算表助手

描述要處理的工作，確認方案後，程式在你授權的 Google 帳號中建立試算表。可以做活動報名表，也可以依信箱拆分評分或巡檢資料、發送邀請、收回資料並統計等多種不同用途的試算表。

## 前置準備

使用 Windows、Python 3.10 以上和 Node.js。若已安裝 Python 與 Node.js，且兩者皆已加入 PATH，可略過安裝與前兩行的版本確認。若已安裝 requirements.txt 所列套件，也可略過最後一行。需要時，在本資料夾開啟 PowerShell 執行以下指令。

```powershell
python --version
node --version
python -m pip install -r requirements.txt
```

1. **Gemini API**：在本資料夾建立 `.evn`，寫入一行 `GEMINI_API_KEY=你的金鑰`。入口目前使用付費 Gemini API，程式指定的模型為 `gemini-3.8-flash`。費用依金鑰所屬專案計算。
2. **Google Cloud**：在準備使用的 Cloud 專案啟用 Apps Script API 與 Google Sheets API。在 Google Auth Platform 建立「電腦版應用程式」OAuth 用戶端。若應用仍在測試模式，將負責建表的 Google 帳號加入測試使用者。
3. **Google 授權檔**：下載 OAuth JSON，放到本資料夾並命名為 `oauth-client.local.json`。登入同一個帳號，在 [Apps Script 使用者設定](https://script.google.com/home/usersettings) 開啟 Apps Script API 存取。

團隊測試請使用虛構業務資料、自己控制的測試帳號和各自的憑證。需求與補充會送到 Gemini，對話、模型呼叫紀錄及部署進度會存入本機 `outputs/`。分表連結及使用說明可能含收件人資訊，應按任務的存取權限提供。

## 執行

雙擊 **`開啟建表助手.pyw`**。若 Windows 未關聯此檔案，可在本資料夾執行：

```powershell
python ".\簡易入口.py"
```

### 選模式

| 模式 | 產出與用途 |
| --- | --- |
| 建立單表（`quick`） | 一份試算表，可加下拉選單、整數範圍與統計。適合報名、盤點或登記。 |
| 分發後收回（`submit`） | 依填寫者信箱建立各自的分表，可再按類別分成分頁。正式送出時驗證必填欄位、回寫總表並鎖定分表。 |
| 分發並持續同步（`sync`） | 包含分發後收回的功能。承辦人可啟用每 5、10、15 或 30 分鐘的定時同步，將未送出的分表內容單向回寫總表。正式送出仍依方案操作。 |

統計支援筆數、平均、名額上限與剩餘名額，也能組合條件或依欄位分組。分表時請提供每列的分配資料，以及能唯一辨識資料的欄位，例如「設備編號＋場域」。每個任務使用一種模式，要換模式請開新任務。

### 從需求到建表

1. 選擇模式，輸入需求並按「開始新任務」。例如「做一份活動報名表，欄位有姓名、班級和參加狀態。狀態只能選參加、候補、取消，另外算參加人數和 30 人還剩幾個名額。」
2. 用「送出回覆或提問」補充資料、問操作方式，或採用 AI 的可選建議。加入收件人、統計或欄位規則前，先核對方案。
3. 按「確認方案並開始建表」。檢查實際設定中的下拉欄位、統計、送出方式，再確認檔名。預設檔名含建立時間，可以修改。若設定有誤，可取消並按「修改需求」。
4. 瀏覽器會開啟 Google 授權及建表頁。使用同一個 Google 帳號完成授權。如果 Apps Script 另請求授權，完成後回原本建表頁。等待期間保留本機入口和建表頁。
5. 建表頁會執行初始化並顯示進度。完成後開啟總表核對資料，並查看頁面或本機入口的操作說明。Drive 也會建立 `檔名_使用說明.txt`。

若取消核對、關閉建表頁或中途中斷，可在同一個本機視窗再按「確認方案並開始建表」接續。重開程式後，命令列可用 `main.py --help` 查閱 `--resume` 和部署參數。

### 分發、寄信與送出

- **寄邀請**：承辦人從總表「管理」分頁點選「寄送邀請」，直接核對或修改主旨和完整內文，再按「已預覽或修改直接送出」。這一步才分享分表並寄信。使用說明會記錄實際收件者、主旨、內文及寄送狀態。
- **填寫者自行送出**：如果方案指定由填寫者送出，請用受邀帳號開啟分表，到「送出」分頁勾選，等狀態顯示「已送出」。承辦人也可在總表代送。
- **承辦人代送**：在總表「管理」找到該填寫者，按「送出並回寫」並確認。程式會檢查填寫結果，完成後鎖定分表並更新總表。
- **定時同步**：持續同步模式要在總表「管理」按「啟用定時同步」。巡檢或評分的暫存進度會依排程回寫，正式送出狀態仍由送出流程更新。

### 建表後修改

建表完成後，可繼續提問，或用「重新修改」沿用原對話規劃新版。確認新版方案後，程式另建檔案，舊表中後來填寫的資料須自行保留或轉移。

按「重新修改」時，可以選擇之後清理舊版。新版完成後，可從清單核對舊版總表、分表和使用說明，再確認移到垃圾桶。程式使用檔案 ID 辨識舊檔。若要繼續使用既有表的管理、送出和同步功能，請保留該表依賴的 Apps Script 專案與部署。

## 程式架構

```mermaid
flowchart TD
    UI["本機 Tkinter 入口"] --> MAIN["Python 任務與多輪對話"]
    MAIN --> AI["Gemini 規劃、提問及產生 JSON"]
    AI --> MAIN
    MAIN --> VALIDATE["Python 規格與 Apps Script Engine 驗證"]
    VALIDATE --> BUILD["以通用模組生成 Code.gs"]
    BUILD --> PUBLISH["Google OAuth 與部署私有 Web App"]
    PUBLISH --> INIT["瀏覽器授權與初始化"]
    INIT --> DRIVE["Google Drive 總表、分表與使用說明"]
    INIT --> UI
    DRIVE --> ACTIONS["總表管理、寄信、送出與排程"]
```

| 檔案 | 用途 |
| --- | --- |
| `開啟建表助手.pyw`、`launcher.py` | Windows 啟動入口，載入本機介面。 |
| `簡易入口.py` | 管理按鈕、進度、設定預覽與建表結果。`confirm_plan()` 接續確認流程，`start_callback()` 接收建表完成通知。 |
| `main.py` | `plan_interactively()` 處理需求和方案確認，`validated_response()` 把規格錯誤交回 Gemini 修正，`run_session()` 管理任務進度，`post_build_chat()` 處理建表後提問。 |
| `gemini.py` | `Client.call()` 呼叫 Gemini，保存請求、回覆及耗時。 |
| `cloud.py`、`功能模組/deploy.py` | `credentials()` 處理 OAuth，`provision_project()` 建立 Apps Script 專案，`publish()` 上傳、建立版本並部署，底層由 `google_request()` 呼叫 API。 |
| `功能模組/keywords.py`、`keyword_descriptions.py` | 定義可用參數、必填項、模式限制與提示詞中的規格說明。 |
| `功能模組/pipeline.py`、`Engine.gs` | `validate_project()` 驗證設定，`build_project()` 組合設定與功能模組。`validateConfig_()`、`statisticsPlan_()` 和 `workflowPlan_()` 負責欄位、統計及分表規則。 |
| `功能模組/初始化.gs`、`Google.gs` | `resumeGeneratedJob_()` 以已保存的進度接續建表。`writeTable_()` 寫入資料及格式，`finalizeSubmission_()` 處理送出，`installSyncSchedule()` 安裝排程。 |
| `Web初始化.gs` | `initializeFromWeb()` 啟動建表，`buildUsageGuide_()` 產生使用說明，`manageFromMaster()` 處理管理操作，`trashRevisionFiles()` 在確認後清理已核對的舊檔。 |

功能範圍以程式的通用模組為準。跨帳號分享和授權也受 Google Workspace 政策影響，展示前請用預定的帳號實際試走一次。
