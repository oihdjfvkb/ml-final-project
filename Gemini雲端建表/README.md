# AI 試算表助手

描述要處理的工作，確認方案後，程式在你授權的 Google 帳號中建立試算表。可以做活動報名表，也可以依信箱拆分評分或巡檢資料、發送邀請、收回資料並統計等多種不同用途的試算表。

| 入口 | 適用情境 |
| --- | --- |
| [網頁版](#網頁版前置準備) | 用電腦或手機連線，以 Google 帳號登入並接續自己的任務。自行架設請先看[網頁版前置準備](#網頁版前置準備)。 |
| [本機版](#本機版前置準備) | 在 Windows 上直接執行，支援建表後重新修改及核對舊檔。 |

## 網頁版前置準備

### 主機管理者

1. **安裝執行環境。** 在 Windows 主機準備 Python 3.10 以上、Node.js 和 Tkinter。若已安裝 Python 與 Node.js 並加入 PATH，可略過版本確認。從 Git 專案中的 `Gemini雲端建表` 資料夾開啟 PowerShell，安裝 `requirements.txt` 內的套件。

   ```powershell
   python --version
   node --version
   python -m tkinter
   python -m pip install -r requirements.txt
   ```

   Tkinter 檢查會開啟一個小視窗，看到後即可關閉。網站雖然在瀏覽器操作，現有後端仍會匯入本機版的共用函式，因此主機也需要 Tkinter。

2. **準備 Gemini 金鑰。** 在同一資料夾建立純文字檔 `.evn`，內容填一行 `GEMINI_API_KEY=你的金鑰`。確認 Windows 沒有另外加上 `.txt` 副檔名。網頁用主機的這把金鑰呼叫 Gemini，費用由金鑰所屬專案負擔。
3. **設定 Google Cloud。** 在用來建立 OAuth 憑證的 Cloud 專案，進入「API 和服務 → 程式庫」，啟用 Apps Script API 與 Google Sheets API。到「Google Auth Platform」完成品牌的基本資料，將「目標對象」設為外部並維持測試模式，再把要登入網站試用的 Google 帳號加入「測試使用者」。[Apps Script API 設定](https://developers.google.com/apps-script/api/how-tos/enable) · [OAuth 測試使用者](https://support.google.com/cloud/answer/15549945)
4. **建立網頁 OAuth 用戶端。** 到「Google Auth Platform → 用戶端 → 建立用戶端」，選擇「網頁應用程式」。在「已授權的重新導向 URI」加入實際會用的網址。主機本機登入填 `https://localhost:5000/auth/callback`。跨裝置測試填 `https://你的-ngrok-網域/auth/callback`，網域可先到 ngrok 控制台的 Domains 查看，或在通道啟動後補登記。下載該網頁用戶端的 JSON，命名為 `oauth-web.json`，放在和 `app.py` 相同的資料夾。[Google OAuth 網頁用戶端設定](https://developers.google.com/identity/protocols/oauth2/web-server)
5. **準備本機 HTTPS 憑證。** 已有可用憑證時，確認它涵蓋 `localhost`，並依程式指定的名稱放入 `.local-https/`。需要新建時，可安裝 [mkcert](https://github.com/FiloSottile/mkcert)，在主機上建立並信任本機開發憑證，再產生網站所需的兩個檔案。

   ```powershell
   mkcert -install
   New-Item -ItemType Directory -Force .local-https
   mkcert -cert-file .local-https/localhost-cert.pem -key-file .local-https/localhost-key.pem localhost 127.0.0.1
   ```

6. **準備跨裝置通道。** 若只在主機上測試，可略過這步。要讓其他裝置連線，主機須安裝 ngrok 並登入 Dashboard，將 Dashboard 提供的 Authtoken 用下列指令寫入本機設定。接著依[啟動測試主機](#啟動測試主機)開啟通道。[ngrok 安裝與設定](https://ngrok.com/docs/start)

   ```powershell
   ngrok config add-authtoken "換成自己的 Authtoken"
   ```

`.evn`、`oauth-web.json`、`.local-https/`、ngrok Authtoken 和使用者的 OAuth 憑證都要留在各自的主機環境。

### 試用者

1. 準備要登入網站的 Google 帳號，請主機管理者先加入 OAuth 測試名單，再使用對方提供的 HTTPS 網址。
2. 若要**親自建表**，先用同一個 Google 帳號到 [Apps Script 使用者設定](https://script.google.com/home/usersettings)，開啟「Google Apps Script API」。網站目前會用你的帳號建立及部署專案，因此每個建表帳號都要完成這項設定。只在 Google 試算表填寫受邀分表時，使用有分享權限的帳號即可。

## 網頁版試用

開啟測試主機提供的 HTTPS 網址，點選「使用 Google 帳號登入並授權」，在 Google 帳號選擇畫面選擇要建表的帳號。主機管理者先在 **Google Auth Platform → 目標對象 → 測試使用者** 加入試用者實際登入的 Google 帳號。

1. 先確認首頁顯示的建表信箱是要用來存放試算表的 Google 帳號。需要更換時，點「變更網站登入帳號」。接著選擇[建表模式](#選模式)，輸入需求並按「開始新任務」。用「送出回覆或提問」補充需求。
2. 分表模式會顯示邀請信用語。可按「修改信件」請 AI 更新共用或個別文案，核對後按「確認信件」。文案異動後需要重新確認。
3. 按「確認方案並產生建表設定」，核對下拉選單、統計的分組與篩選條件、送出方式及信件，勾選確認並核對檔名，再按「確認並開始部署」。
4. 按「前往 Google 完成建表授權」。若 Google 授權頁顯示不同帳號，先切換成網站「第二次 Google 授權」區塊列出的信箱。授權完成後回到原任務查看總表與使用說明。遇到拒絕授權或「需要存取權」時，可展開「遇到帳號問題？」。
5. 建表完成後，仍可用「送出回覆或提問」詢問操作方式。要改表時，輸入修改內容後按「重新修改」，確認後沿用原需求和對話規劃新版；若在提問中明確要求修改，AI 回覆後也會詢問是否規劃新版。新版仍須重新確認方案及信件，確認後才另建表格，原表與已填資料會保留，資料不會自動搬到新版。
6. 重新登入同一帳號可從下拉選單開啟自己的歷史任務，接續提問或重新修改。

### 授權帳號不一致時

- **部署前顯示「Google 授權帳號與網站登入帳號不符」**。重新登入網站，選擇錯誤訊息提示的信箱，再開啟原任務重試。
- **前往第二次授權後，Google 顯示「需要存取權」或拒絕授權**。先核對 Google 頁面是否用了其他帳號。切換到建表信箱後重開原授權連結，或在只登入該帳號的無痕視窗貼上原連結。完成後回原任務查看結果。

### 啟動測試主機

完成前置準備後，從程式資料夾啟動網站。跨裝置測試時，另開一個 PowerShell 視窗啟動 ngrok。

```powershell
# 第一個視窗，在程式資料夾啟動網站
python .\本機HTTPS入口.py
# 第二個視窗，讓其他裝置連到網站
ngrok http https://localhost:5000
```

本機測試開啟 `https://localhost:5000/`。跨裝置測試使用 ngrok 顯示的公開 HTTPS 網址，測試期間保持網站和通道執行。若 Google 顯示 `redirect_uri_mismatch`，核對 OAuth 用戶端中的 HTTPS 網域、連接埠和 `/auth/callback`。若出現「OAuth 狀態驗證失敗」，回到同一個網域的首頁，從同一個瀏覽器重新登入。

OAuth 測試授權自同意起算七天。到期時登出網站，再用原帳號重新登入並授權，仍可開啟該帳號的歷史任務。[Google OAuth 測試模式](https://support.google.com/cloud/answer/15549945)

### 跨帳號驗收

使用者回報已透過公開網址，以原本未開啟 Apps Script API 的測試帳號完成持續同步模式建表。建立成功與定時回寫、邀請及送出鎖定各是不同的驗收項目。

1. 用兩個瀏覽器設定檔或裝置開啟同一個網站，分別登入 A、B 帳號。核對頁面右上角顯示的帳號。
2. 兩邊各建一個名稱不同的虛構任務，重新整理後核對歷史清單各自只顯示自己的任務。
3. 兩邊各自完成建表及 Apps Script 授權，確認總表出現在各自的 Drive。若要測分表，再以受邀帳號核對各自能開啟的分表、可編輯欄位、送出鎖定與總表回寫。持續同步須由承辦人在總表啟用排程。

網站主機會在 `tokens/` 保存 Google OAuth 憑證，在 `outputs/` 按帳號保存任務。需求與補充會送給 Gemini，試用請使用虛構資料。

### 實驗版：共用 Apps Script 建立單表

目前決定三種模式都沿用原本的部署方式，每個建表任務在使用者的 Google Drive 建立並部署自己的 Apps Script 專案。共用專案的單表功能保留為實驗版本，尚未完成網站完整流程測試。一般使用請依前面的啟動與操作步驟進行，並讓 `SHARED_QUICK_WEB_APP_URL` 保持未設定。

主機管理者可另外建立一個獨立 Apps Script 專案，依序把 `功能模組/Engine.gs`、`功能模組/Google.gs`、`功能模組/初始化.gs` 和 `共用單表.gs` 放入同一專案。部署成網頁應用程式，選擇「以存取者的身分執行」，並將存取範圍設為能讓預定的 Google 測試帳號開啟。若手動配置 `appsscript.json` 的 `oauthScopes`，請加入下列完整權限網址，前綴為 `https://www.googleapis.com/auth/`。

- `spreadsheets`、`drive`、`userinfo.email`、`script.external_request`

在 Apps Script 專案設定的「指令碼屬性」加入 `SHARED_QUICK_SITE`，值為網站的公開 HTTPS 網域，結尾不加斜線。加入 `SHARED_QUICK_KEY`，值為主機管理者產生的隨機密鑰。Flask 啟動前在其 PowerShell 設定同一個 `SHARED_QUICK_KEY`，以及 `SHARED_QUICK_WEB_APP_URL`，值為 Google 部署後提供的 `/exec` 網址。密鑰請保留在主機與指令碼屬性。Google 的 Apps Script 需要能從外部連到這個網站網域。

實驗版本啟用後，尚未部署的單表任務在確認檔名後會開啟共用授權頁。請使用登入網站的原帳號，完成後回到網站查看總表和使用說明。先前兩個真實分帳已在獨立測試頁成功建立各自擁有的試算表，網站完整流程仍待測試。

共用專案與試算表是各自獨立的 Drive 檔案。停用這個部署後，已建立單表的內容、下拉選單與統計公式仍可使用。需要由 Apps Script 持續執行的功能則要保留相應專案與部署。

### 已知問題：測試帳號登入成功，但 Google 拒絕部署 (已解決)

跨帳號測試中，一個測試帳號已成功建表，另一個帳號登入並核對方案後，按「確認並開始部署」時遭 Google 拒絕。任務紀錄顯示失敗發生在建立 Apps Script 專案時，未取得專案 ID，因此未進入 Web App 部署、第二次 Google 授權及試算表初始化。現有紀錄無法確認 Google 拒絕的具體原因。

目前網站以建表者的身分為每個任務建立並部署 Apps Script 專案。Google 除了要求團隊在 Cloud 專案中啟用 Apps Script API，也要求每位建表者在自己的帳號允許第三方應用程式管理 Apps Script 專案。這個帳號設定在網站登入授權之外，切換 OAuth 正式發布也不會代為開啟。[Google Apps Script API 存取說明](https://developers.google.com/apps-script/api/how-tos/enable)

若 Google 拒絕部署，錯誤提示會提供「開啟 Apps Script 設定」和「重試建表」。設定會另開分頁，請使用登入網站的同一個帳號，點選「Google Apps Script API」、開啟並儲存。同一帳號只需設定一次。返回原頁按「重試建表」即可沿用先前確認的方案與檔名。若開關原本已開啟，請核對登入帳號，以及網站是否已取得 Apps Script 專案和部署權限。

單表另有 Sheets API 請求產生原型，尚未接入網頁建表。分表目前使用建表者各自的 Apps Script 專案，每個任務會建立一個專案。寄信、送出與同步需要保留對應的雲端專案及部署。共用分表模式尚未實作。

## 本機版前置準備

使用 Windows、Python 3.10 以上和 Node.js。若已安裝 Python 與 Node.js，且兩者皆已加入 PATH，可略過安裝與前兩行的版本確認。若已安裝 requirements.txt 所列套件，也可略過最後一行。需要時，在本資料夾開啟 PowerShell 執行以下指令。

```powershell
python --version
node --version
python -m pip install -r requirements.txt
```

1. **Gemini API**：在本資料夾建立 `.evn`，寫入一行 `GEMINI_API_KEY=你的金鑰`。入口目前使用付費 Gemini API，程式指定的模型為 `gemini-3.8-flash`。費用依金鑰所屬專案計算。
2. **Google Cloud**：在準備使用的 Cloud 專案啟用 Apps Script API 與 Google Sheets API。本機版需在 Google Auth Platform 建立「電腦版應用程式」OAuth 用戶端。若應用仍在測試模式，將負責建表的 Google 帳號加入測試使用者。
3. **Google 授權檔**：下載 OAuth JSON，放到本資料夾並命名為 `oauth-client.local.json`。登入同一個帳號，在 [Apps Script 使用者設定](https://script.google.com/home/usersettings) 開啟 Apps Script API 存取。

團隊測試請使用虛構業務資料、自己控制的測試帳號和各自的憑證。需求與補充會送到 Gemini，對話、模型呼叫紀錄及部署進度會存入本機 `outputs/`。分表連結及使用說明可能含收件人資訊，應按任務的存取權限提供。

## 執行

雙擊 **`開啟建表助手.pyw`**。若 Windows 未關聯此檔案，可在本資料夾執行：

```powershell
python ".\簡易入口.py"
```

### 選模式

| 模式                     | 產出與用途                                                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| 建立單表（`quick`）      | 一份試算表，可加下拉選單、整數範圍與統計。適合報名、盤點或登記。                                                            |
| 分發後收回（`submit`）   | 依填寫者信箱建立各自的分表，可按類別分頁、逐封或批次寄送邀請。正式送出時驗證必填欄位、回寫總表並鎖定分表。 |
| 分發並持續同步（`sync`） | 包含分發後收回的功能。承辦人可啟用每 5、10、15 或 30 分鐘的定時同步，將未送出的分表內容單向回寫總表。正式送出仍依方案操作。 |

筆數、平均及剩餘名額可依一個欄位分組，也可同時套用多個等值條件。分組使用建表時已載入的非空白值。固定總名額可單獨顯示。例如依教授分組，分別計算「已送出」與「未送出」的學生資料筆數。定時同步後，尚未正式送出的資料仍算「未送出」。

全表總筆數以第一欄的非空白筆數為準。要統計特定欄位還沒填寫的資料，請用分組或其他條件限定資料列，避免把未使用的空白列也算進去。

同一信箱的資料會放入同一份分表，可依類別分頁。每個任務最多 12 份分表。請提供每列的分配資料，以及在整份總表能唯一辨識每列的欄位，例如「設備編號＋場域」。每個任務使用一種模式，要換模式請開新任務。

### 從需求到建表

1. 選擇模式，輸入需求並按「開始新任務」。例如「做一份活動報名表，欄位有姓名、班級和參加狀態。狀態只能選參加、候補、取消，另外算參加人數和 30 人還剩幾個名額。」
2. 用「送出回覆或提問」補充資料、問操作方式，或採用 AI 的可選建議。加入收件人、統計或欄位規則前，先核對方案。
3. 分表模式會在建表前擬好邀請信。若要修改，直接輸入「大家的信寫得親切一點」或「只在王教授的信中提醒週五前交」，再按「送出回覆或提問」。若姓名對不到唯一信箱，先補充收件人。核對共用和個別文案後，輸入「確認信件」並送出。文案有變更時要再確認一次。
4. 按「確認方案並開始建表」，核對下拉欄位、統計的分組與篩選條件、送出方式及信件。有個別文案時會列出對應信箱和完整主旨、內文。勾選「我已核對共用與個別信件的主旨及內文」後才能繼續。若有內容要改，取消後輸入修改內容，再按「送出回覆或提問」。確認後可修改預設檔名。
5. 瀏覽器會開啟 Google 授權及建表頁。若 Apps Script 要求第二次授權，選擇第一次授權使用的 Google 帳號。完成後回原本建表頁，等待期間保留本機入口和建表頁。
6. 建表頁會執行初始化並顯示進度。完成後開啟總表核對資料，並查看頁面或本機入口的操作說明。Drive 也會建立 `檔名_使用說明.txt`。

若取消核對、關閉建表頁或中途中斷，可在同一個本機視窗再按「確認方案並開始建表」接續。重開程式後，命令列可用 `main.py --help` 查閱 `--resume` 和部署參數。

### 分發、寄信與送出

- **逐封寄邀請**：承辦人從總表「管理」分頁點選「寄送邀請」，預覽已核准的信，再按「確認並寄出」。這一步才分享分表並寄信。使用說明會記錄實際收件者、主旨、內文及寄送狀態。
- **填寫者自行送出**：啟用後，用受邀帳號開啟分表，到「送出」分頁勾選，等狀態顯示「已送出」。
- **承辦人送出或代送**：啟用後，在總表「管理」找到該填寫者，按「送出並回寫」並確認。程式會檢查填寫結果，完成後鎖定分表並更新總表。
- **定時同步**：持續同步模式要在總表「管理」按「啟用定時同步」。巡檢或評分的暫存進度會依排程回寫，正式送出狀態仍由送出流程更新。

分表模式可分別設定兩種送出權限。預設由承辦人送出。只說「系辦不能代送」會停用承辦人的權限，保留教授原有的設定。如果只允許教授親自確認，可說「只允許教授自行送出，系辦不能代送」。兩項也可同時停用，保留填寫及依模式同步的功能。建表前的方案及實際設定核對會顯示兩項權限。既有表格要採用新設定，可另建新版。

### 退回補正與鎖定

- 啟用填寫者自行送出後，承辦人可在總表「管理」找到已送出的分表，按「退回補正」。選擇整份分表、單一資料分頁，或在同一個分頁輸入多個儲存格（例如 `C2、D4、E6`）。也可留下補正說明。每次正式送出可退回一次，需跨分頁補正可選整份分表。
- 退回時總表保留原有的值，對應資料的送出狀態改回「未送出」。若已開啟定時同步，補正期間的填寫內容仍會按原排程回寫。填寫者用原本連結開啟分表，在「送出」分頁查看說明，補正後再勾選送出。重新送出會再次核對整份分表、回寫並鎖定。退回不會另寄通知。
- 填寫期間可按「調整鎖定」，對整份分表、單一資料分頁或同頁多個可填寫的儲存格加鎖或解鎖。解鎖只解除選定範圍的額外鎖定，像學號等固定欄位和其他範圍的鎖定仍有效。

### 預覽並批次寄送邀請

「分發後收回」和「分發並持續同步」都可以使用批次寄送。

1. 用建表帳號開啟總表，在「管理」分頁找到「全部填寫者」列，點「寄送所有待寄邀請」。
2. 核對每封信的收件者和預覽。所有信件使用建表前確認的文案，並附上各自的分表連結、送出說明，以及方案有設定的負責項目。
3. 核對後按「確認並寄出 N 封邀請」，保留頁面直到顯示逐封結果。這一步會分享各人的分表並寄出郵件。雲端的「使用說明」會留存每封信的收件者、主旨、內文及狀態。

若顯示「未寄出」，請先核對分表分享與寄信設定，再從總表重新開啟批次寄送頁。若顯示「寄送狀態待核對」，先確認寄件紀錄。頁面會略過已寄出及狀態待核對的邀請。若系統提示寄信額度不足，請等額度恢復後再開啟批次頁。

寄送頁會顯示每封信的最終主旨和內文，供承辦人核對並寄出。個別文案只套用到指定信箱，只修改主旨或內文時，其餘沿用共用文案。使用者可以直接請 AI 帶入教授姓名、分表連結或其他資料，由 AI 處理範本語法。

寄送主旨會附上表格名稱，不顯示內部任務識別碼；寄送狀態仍保存在任務紀錄中。

新版寄信格式適用於新建任務。既有 Apps Script 專案須更新程式碼並重新部署才會套用，修改本機檔案不會自動更新既有部署，已寄出的信件也不會改變。

範本可用 `{{收件人信箱}}`、`{{表格名稱}}`，或 `{{欄位:教授姓名}}` 帶入已有的固定欄位。程式只取該收件人的分配資料，重複值會合併，不同的值以「、」分隔。若欄位全空白，請先補齊。

內文可用 `{{分表連結}}` 指定連結位置，預設加在信末。若要調整文案，請在建表助手輸入要改的內容，再按「送出回覆或提問」。

如果每位收件人負責多筆資料，可以在內文加 `{{清單:案件編號｜設備名稱｜申請金額}}`。程式只列出該收件人的資料，每筆一列，照指定順序顯示欄位。空白欄位顯示 `—`。可將欄名換成適用於評分、審查或巡檢的固定資料欄位。

### 建表後修改

本機版與網頁版在建表完成後，都可用「送出回覆或提問」詢問操作方式。提出修改時，入口會先詢問是否沿用原對話規劃新版；網頁版也可輸入修改內容後直接按「重新修改」。新版仍須確認方案及信件，確認後才另建檔案，舊表中後來填寫的資料須自行保留或轉移。

本機版在同意規劃新版時，可以選擇之後清理舊版。新版完成後，可從清單核對舊版總表、分表和使用說明，再確認移到垃圾桶。程式使用檔案 ID 辨識舊檔。網頁版重新修改會保留原版，不會自動清理。若要繼續使用既有表的管理、送出和同步功能，請保留該表依賴的 Apps Script 專案與部署。

舊版的總表 ID、各分表 ID 與使用說明檔 ID 保存在該 Apps Script 專案的指令碼屬性中。清理時會依 ID 讀取檔案，核對建表帳號、擁有者及檔案類型，再比對使用者預覽確認的完整 ID 清單。確認後停止該任務的同步與送出排程，將列出的檔案移到垃圾桶；Apps Script 專案不會刪除。檔案改名不會改變這份清理清單。

## 程式架構

### 整體流程

```mermaid
flowchart TD
    UI["本機 Tkinter 入口"] --> MAIN["Python 任務與多輪對話"]
    WEB["瀏覽器與 Flask"] --> SERVICE["網站任務與 Google OAuth"]
    SERVICE --> MAIN
    MAIN --> AI["Gemini 規劃、提問及產生 JSON"]
    AI --> MAIN
    MAIN --> VALIDATE["Python 規格與 Apps Script Engine 驗證"]
    VALIDATE --> BUILD["以通用模組生成 Code.gs"]
    BUILD --> PUBLISH["Google OAuth 與部署私有 Web App"]
    PUBLISH --> INIT["瀏覽器授權與初始化"]
    INIT --> DRIVE["Google Drive 總表、分表與使用說明"]
    INIT --> UI
    INIT --> SERVICE
    DRIVE --> ACTIONS["總表管理、寄信、送出與排程"]
```

### 網頁版架構

使用者在電腦或手機的瀏覽器操作，網站主機負責呼叫 Gemini、檢查設定，以及使用建表者的 Google 授權建立和部署 Apps Script 專案。目前跨裝置測試由 Windows 開發電腦執行 Flask，透過 ngrok 提供公開 HTTPS 入口。產生的試算表與 Apps Script 專案屬於建表者自己的 Google 帳號。

```mermaid
flowchart TD
    USER["使用者瀏覽器 電腦或手機"]
    TUNNEL["ngrok 公開 HTTPS 通道"]

    subgraph HOST["網站主機 目前為 Windows 開發電腦"]
        WEB["app.py 與 index.html 網頁及 API"]
        AUTH["web_auth.py Google 登入與授權管理"]
        TASK["web_service.py 任務規劃 建表進度 提問與修改"]
        MAIN["main.py 共用提示詞 JSON 驗證與修訂邏輯"]
        CLIENT["gemini.py AI 請求與回覆"]
        BUILD["pipeline.py 與功能模組 驗證並產生 Code.gs"]
        DEPLOY["cloud.py 建立專案與部署"]
        TOKEN["tokens 依 Google 帳號保存 OAuth 憑證"]
        STATE["outputs 依帳號及任務保存對話 設定 進度與結果"]
    end

    subgraph EXTERNAL["Google 雲端服務"]
        GOOGLE_AUTH["Google OAuth 登入與授權頁"]
        GEMINI["Gemini API"]
        SCRIPT_API["Apps Script API"]
        PROJECT["建表者的 Apps Script 專案與 Web App"]
        FILES["建表者 Drive 中的總表 分表及使用說明"]
        MAIL["Google 寄信服務"]
    end

    USER <-->|HTTPS 請求與回應| TUNNEL
    TUNNEL <-->|轉送本機 HTTPS 網站| WEB
    USER <-->|Google 登入與同意權限| GOOGLE_AUTH
    WEB --> AUTH
    AUTH <-->|交換及更新授權憑證| GOOGLE_AUTH
    AUTH <--> TOKEN
    WEB <--> TASK
    TASK -->|取得建表者的 Google 授權| AUTH
    TASK --> MAIN
    TASK -->|需求規劃| CLIENT
    MAIN -->|產生設定及建表後回答| CLIENT
    CLIENT <-->|需求及 JSON 回覆| GEMINI
    TASK <--> STATE
    TASK -->|確認設定後產生程式| BUILD
    BUILD -->|Code.gs| DEPLOY
    TASK -->|確認部署| DEPLOY
    DEPLOY -->|使用建表者授權| SCRIPT_API
    SCRIPT_API -->|建立及部署| PROJECT
    USER <-->|專案授權 初始化與建表結果| PROJECT
    PROJECT -->|建立檔案及設定權限| FILES
    FILES -->|管理操作 填寫送出及排程| PROJECT
    PROJECT -->|寄送邀請| MAIL
```

#### 從登入到建表完成

1. **登入網站。** 瀏覽器經公開 HTTPS 網址連到 Flask，再前往 Google 登入與授權。`web_auth.py` 以 Google 帳號的識別碼區分使用者，將 OAuth 憑證保存到網站主機的 `tokens/{user_id}.json`。
2. **討論需求與確認方案。** 瀏覽器呼叫 `app.py` 的任務 API，由 `web_service.py` 管理對話，並重用 `main.py` 的提示詞與檢查邏輯。Gemini 由網站主機呼叫，需求、設定和呼叫紀錄保存於 `outputs/{user_id}/{run_id}/`。分表任務須先確認邀請信。
3. **驗證與部署。** 使用者確認方案後，Python 與 Node.js 執行設定檢查，通過後組合既有 Apps Script 模組。使用者核對實際設定與檔名後，網站比對 Google OAuth 憑證的帳號識別碼及已驗證信箱與網站登入資料，再以該帳號透過 Apps Script API 建立專案、上傳程式並部署。
4. **授權專案並初始化。** 網站提示應使用的信箱，使用者用同一帳號完成 Apps Script 專案授權，由 Google 端程式建立總表、分表及使用說明。完成後，建表頁會透過使用者的瀏覽器向網站的 `/api/callback/...` 傳送結果，網站核對任務、驗證碼和結果格式後保存，前端輪詢取得完成狀態。
5. **使用表格及規劃新版。** 承辦人從總表管理寄信、代送與同步排程；填寫者在 Google 試算表操作。這些功能由對應的 Apps Script 專案執行。網站仍可回答建表後問題；重新修改會沿用原對話另建任務，重新確認後才建立新版，原表會保留。

#### 資料與執行位置

| 位置 | 保存或執行的內容 |
| --- | --- |
| 使用者瀏覽器 | 網頁介面、登入狀態 Cookie、Google 授權頁，以及初始化完成通知的傳送。 |
| 網站主機 | 團隊的 Gemini API key、各帳號 OAuth 憑證、任務對話、AI 呼叫紀錄、JSON 設定、程式產物與進度。 |
| Gemini 服務 | 接收網站主機傳送的需求與對話，回傳規劃、回答及 JSON 設定。 |
| 建表者的 Google Drive 與 Apps Script | 總表、分表、使用說明、專案程式，以及寄信、鎖定、回寫和排程所需的執行紀錄與設定。 |

目前 Google 建立專案的 API 請求由網站主機以使用者授權發起。需求對話會經過網站主機並傳給 Gemini，OAuth 憑證也保存在網站主機；現行架構尚未將 AI 改為校內模型，或改成由瀏覽器直接呼叫建表 API。

### 檔案與主要函式

| 檔案                                              | 用途                                                                                                                                                             |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `開啟建表助手.pyw`、`launcher.py`                 | Windows 啟動入口，載入本機介面。                                                                                                                                 |
| `簡易入口.py`                                     | 管理按鈕、進度、設定預覽與建表結果。`confirm_plan()` 接續確認流程，`start_callback()` 接收建表完成通知。                                                         |
| `main.py`                                         | `plan_interactively()` 處理需求和方案確認，`validated_response()` 把規格錯誤交回 Gemini 修正，`run_session()` 管理任務進度。`answer_post_build_question()` 和 `revision_state()` 共用於本機及網頁版，處理建表後提問與新版的對話脈絡。 |
| `app.py`、`web_auth.py`                           | Flask 路由、Google 登入與使用者授權；提問及重新修改都使用目前登入帳號的任務。 |
| `web_service.py`、`templates/index.html`          | 網頁任務狀態與介面。`reply_task()` 接續規劃或回答建表後問題，`revise_task()` 保留原任務並建立新版草稿，確認後才部署。 |
| `invitation_review.py`                            | 在對話和建表核對視窗顯示共用文案及各個別收件人的完整文案。 |
| `gemini.py`                                       | `Client.call()` 呼叫 Gemini，保存請求、回覆及耗時。                                                                                                              |
| `cloud.py`、`功能模組/deploy.py`                  | `credentials()` 處理 OAuth，`provision_project()` 建立 Apps Script 專案，`publish()` 上傳、建立版本並部署，底層由 `google_request()` 呼叫 API。                  |
| `功能模組/keywords.py`、`keyword_descriptions.py` | 定義可用參數、必填項、模式限制與提示詞中的規格說明。                                                                                                             |
| `功能模組/pipeline.py`、`Engine.gs`               | `validate_project()` 驗證設定，`build_project()` 組合設定與功能模組。`validateConfig_()`、`statisticsPlan_()` 和 `workflowPlan_()` 負責欄位、統計及分表規則。    |
| `功能模組/初始化.gs`、`Google.gs`                 | `resumeGeneratedJob_()` 以已保存的進度接續建表。`writeTable_()` 寫入資料及格式，`finalizeSubmission_()` 處理送出，`installSyncSchedule()` 安裝排程。             |
| `Web初始化.gs`                                    | `initializeFromWeb()` 啟動建表，`buildUsageGuide_()` 產生使用說明，`manageFromMaster()` 處理管理操作，`trashRevisionFiles()` 在確認後清理已核對的舊檔。          |

功能範圍以程式的通用模組為準。任務與授權依登入帳號分開保存；分表會在承辦人確認寄送邀請時分享給指定填寫者。
