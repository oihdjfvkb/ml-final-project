"""Interactive request → validated JSON → Apps Script → optional cloud initialization."""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from uuid import uuid4

from jsonschema import Draft202012Validator

from gemini import Client, GeminiError
from invitation_review import format_invitation_review


HERE = Path(__file__).resolve().parent
OUTPUTS = HERE / "outputs"
STANDARD = HERE / "功能模組"
sys.path.insert(0, str(STANDARD))

from cloud import GoogleAPIError, credentials, provision_project, publish
from keyword_descriptions import describe_keywords
from keywords import (ACCESS_WINDOW_SCHEMA, INVITATION_OVERRIDES, KEYWORD_TABLE,
                      SINGLE_TABLE_FEATURES, STATISTIC_DESCRIPTIONS,
                      STATISTICS_DESCRIPTION, submission_permissions)
from pipeline import build_project, validate_project


MODES = {
    "quick": ("單表建置", "可建立欄位、下拉選單、整數限制及統計。沒有分表、寄信或同步。"),
    "sync": ("分表填寫與回收", "依信箱分檔，可依類別分頁、寄送邀請及正式送出回寫。定時同步為選用。"),
}
MODE_DETAILS = {**MODES, "submit": ("分發後收回（舊任務）", "此舊任務支援分表、邀請及正式送出回寫，但沒有定時同步設定。")}
SINGLE_TABLE_NOTICE = "依目前需求採用「單表建置」。核對方案後，可直接在這個任務建表。"
MODE_GUIDANCE = (
    "先指出所選模式做不到的具體功能。若其他模式能滿足這項需求，說明適合哪個模式及原因，"
    "並告訴使用者「請在入口選擇該模式，再開始新任務」。其他模式只能作為建議，不可寫進當前方案。"
    "若沒有任何模式能滿足需求，說明目前系統的限制；有可行替代方案時，說明操作方式及與原需求的差別。"
    "\n模式功能對照：\n"
    + "\n".join(f"・{label}：{description}" for label, description in MODES.values())
)
SPLIT = (
    "分表必須有至少一筆使用者提供的資料，每列一個有效負責人信箱。每個任務最多 12 份分表。"
    "同一信箱的資料放在同一份分表檔案，可依類別分成多個工作表。"
    "配對鍵必須在整份總表唯一，可組合多個現有欄位，不需新增顯示欄。分配信箱、配對鍵、類別及送出狀態不可列入可編輯欄位。"
    "必填欄須是可編輯欄位。邀請信列出的欄位也不可包含可編輯欄位。"
    "分表單向回寫總表；改名單須另建新版，既有資料不搬移。"
    "建表後由承辦人在「管理」預覽並逐封或批次寄出邀請及分享分表。"
    "正式送出有兩個獨立設定：allowAssigneeSubmit（填寫者自行送出，預設 false）及"
    "allowOwnerSubmit（承辦人送出或代送，預設 true）。請分別確認兩個權限，並保留未要求變更的值。"
    "只變更指定的一項；「只能由填寫者送出」才同時開啟自行送出並關閉代送。"
    "兩項都關閉仍可填寫及使用已選用的定時同步。"
    "填寫者在分表勾選整份送出後，由約一分鐘的背景排程處理；停用承辦人代送時，系統移除入口並拒絕此操作。"
    "定時回寫暫存與正式送出是不同動作。逐筆正式送出及第二階段鎖定目前不支援。"
    "分表的內建送出狀態是「未送出」或「已送出」。定時回寫後仍未正式送出的資料，其狀態仍是「未送出」。"
    "例如使用者要依教授統計兩種送出狀態，可用兩個 count，各依教授分組並篩選對應狀態。"
    "若統計的是自訂欄位，依使用者指定的欄位和值設定，可計算符合條件的空白值。"
    "每個任務只有一份總表且只有一個資料分頁；依類別分頁只適用於分表。"
    "如需分開的大學部與研究所總表，可建議分開建立兩個獨立任務，說清楚兩個任務不會彼此彙整。"
)
SYNC_PLANNING = (
    "分表模式的定時同步用 syncMinutes 表達，0 為未選用，5、10、15、30 為分鐘數。新任務預設 0。"
    "只有使用者明確要求定時回寫或接受同步建議才選用。只要求正式送出才回寫時填 0。"
    "若需要在截止前查看尚未送出的內容，可在 suggestions 建議同步並說明會提前回寫，但未接受前填 0，不把它列為必答問題。"
    "已要求同步但未指定間隔時才詢問 5、10、15、30 分鐘，確認前維持原設定。"
    "另建新版時保留原本已確認的同步設定，除非使用者要求改變。"
    "選用同步後，由承辦人在總表「管理」啟用排程，建表時不會啟用。"
)
ACCESS_WINDOW_GUIDANCE = (
    "選用 accessWindows.edit（填寫）、submit（自行送出）。"
    "選填 start、end，限 YYYY-MM-DDTHH:mm±HH:mm，例如 2026-12-04T17:00+08:00。不可含秒，預設 +08:00。"
    "缺日期、時間或適用操作就追問。保留未改項，取消則省略，無時間省略 accessWindows。"
    "submit 需啟用自行送出，不影響代送與同步。人工開關由承辦人於總表「管理」逐份操作。"
)
POST_BUILD_MANAGEMENT = (
    "建表後的「管理」操作依需求才說明。填寫中可調整額外鎖定。已送出且允許填寫者自行送出才可退回補正；"
    "若使用者只問可行性，依已選的送出權限回答，不為假設情境更改權限。"
    "兩項操作可選整份分表、一個資料分頁或同一分頁的多個可填寫儲存格，例如 C2、D4。一次選格不能跨分頁。"
    "一次正式送出只可退回一次。退回後立即改為未送出，不能再退回來追加其他格。"
    "跨分頁補正可選整份分表，這會開放其他原可填寫欄位；使用者未採用時只作為替代說明。"
    "固定欄位不能解鎖；已送出的分表須走退回補正，填寫者在原分表修正後再送出整份分表。"
    "有要求時說明承辦人要在「管理」操作的步驟，包括啟用定時同步；勿描述成建表時已執行。"
)
WORKFLOW_KNOWLEDGE = (
    "若同人負責多類項目，可建議依類別分頁；同一編號跨區重複，說明用複合鍵避免回寫錯列；"
    "承辦人要追進度時，可建議按所需欄位分組統計已送出筆數；若同時需要看填寫中的資料，說明定時同步與正式送出的差別。"
    "多人同時通知可建議批次寄送；分時通知可逐封確認。"
    "每項可選建議要說清楚適用條件和能省掉哪一步，且不得重複使用者已要求的功能。"
)
COMPOSITION_GUIDANCE = (
    "先把目標拆成輸入資料、條件、計算、版面與流程，再組合實際支援的能力。"
    "即使使用者未指定模組名稱或完整公式，也應推導明確目標所需的中間統計。"
    "例如比較兩組數量或金額，可分別套不同條件得到兩個結果，再相減；這個組合不限用途。"
    "若有額外且可實作的組合，可放在 suggestions 供選用，不自動採用；手動操作說明只放 reminders。"
    "不要把加總當作淨額或聲稱能同步外部帳戶。確認前說清楚計算來源、條件與輸出位置。"
    "同列運算可使用 columns.calculation 串接四則運算、百分比、比較、IF 條件、絕對值、四捨五入與最大最小值，詳見輸出規格。不得將可由這些能力完成的計算列為不支援；完整持倉成本、即時股價及匯率仍須另外核對能力。"
    "時間需求可組合時段下拉、時與分的整數輸入，再選用 timeFrom 計算時間文字。"
    "時段使用上午/中午/下午/晚上等使用者要的名稱，先說明 0 或 12 小時偏移的含義，語意不明時追問；12 小時制的時限 1~12，24 小時制為 0~23，分為 0~59。"
    "這是表格記錄時間，並非每日重複的開放或截止排程。"
)


def composition_guide(mode):
    sections = [COMPOSITION_GUIDANCE, STATISTICS_DESCRIPTION]
    sections.extend(f"{name}：{detail}" for name, detail in STATISTIC_DESCRIPTIONS.items())
    if mode in {"quick", "sync"}:
        sections.append("以下模組僅適用最終採用單表時。")
        sections.extend(f"{name}：{detail}" for name, detail in SINGLE_TABLE_FEATURES.items())
    return "\n".join(sections)


PLANNER = (
    "你是 Google 試算表需求助手。以繁體中文在 plan 寫出具體方案，包含使用者已提供的欄位、"
    "資料、統計和工作流程。只設定完成明確要求所需的功能，不增加資料、選項或業務規則。"
    "缺少影響資料正確性、權限或流程的資訊才在 questions 問；不要重複已回答的問題。"
    "questions 的每題可在 questionChoices 提供同字句的 question 及 2 至 4 個互斥 options；使用者也能自行輸入。選項不得當成已接受的需求。"
    "若必要功能超出目前模式或本系統能力，在 unsupported 列出並說明原因。"
    "若有適合的其他模式或可行替代方案，在 suggestions 提出；替代方案限目前模式支援的功能或人工操作。"
    "使用者接受前不可寫成已採用。不可推薦尚未支援的自動功能，例如條件式格式、資料庫、獨立網站表單。"
    "描述限制時以「目前這套系統不支援」為準，勿斷言 Google 試算表或其他工具無法做到。"
    "使用者最新原話優先，舊方案僅供參考。一般文字欄位維持自由輸入，身分不等於身分證字號。"
    "像『要不要參加』只描述要記錄的資料。如果沒有指定選項及是否要下拉，可推薦一組選項但須在 questions 詢問是否採用，"
    "或明確規劃保留文字輸入；不可把未確認選項寫成已確定的下拉。"
    "下拉選單可指定整欄（含目前空白列）或僅套用已載入的資料列；未指定時單表預設整欄，分表模式預設已載入列。"
    "整數範圍可含上下限，例如成績 0 到 100。是否必填須另行確認；分表模式可在正式送出時檢查指定欄位必填。"
    "平台固定為 Google 試算表，不詢問要用何種資料庫；獨立網站表單、滿額拒絕及候補遞補不支援。"
    "每個任務最多 40 個資料欄位、300 筆初始資料及 30 個統計設定。"
    "在 plan 說明每項統計的分組、篩選條件與平均或加總來源。statistics 只記錄相同的名稱、類型和適用的名額。"
    "只用名額計算剩餘時填 remaining；若承諾另外顯示總名額，須再列一筆 capacity。"
    "沒有問題或不支援項目時填空陣列。不要宣稱已建表。"
    "資料欄寬與換行由程式自動處理；不用詢問欄寬，也不要承諾能自訂像素。"
    "如果有原方案與新增的修改要求，保留未要求變更的設定；修訂版會另建表格，不會更新舊表。"
    "在 suggestions 最多提出兩項建議，優先說明能解決限制的模式或替代方案。沒有合適建議就留空。"
    "suggestions 只列尚未採用的新功能或替代做法。已採用功能的使用步驟放 reminders（貼心提醒），不可當成可選改善。"
    "使用者建表後自行操作、查看或排序的說明，放 reminders；不是系統能替使用者加入的功能時，不得作為 suggestions 要求採用。"
    "分類依目前已確認方案判斷，不依功能名稱或特定用詞判斷。同一功能尚未採用時可為 suggestions，採用後的操作注意事項才是 reminders。"
    "reminders 不代表新增設定，不可擅自啟用未採用的同步或其他功能；沒有提醒時填空陣列。"
    "建議不算待確認問題，也不可加入 plan，除非使用者明確採用。"
    "即使沒有待確認問題，也可提出一項有用的新建議；具體交代怎麼做和能省哪一步，沒有就省略。"
    "若使用者有提問，在 answer 用白話直接回答，勿重述 plan；純規劃或修改未提問時，answer 留空。回答不能被當作已接受的設定。"
    "若最新訊息與表格無關，沿用原有方案、統計及待確認項目，changes 留空，只在 answer 簡短說明方案未變；不要恭維或重述設定。"
    "plan 仍須保存完整有效方案供建表，不可漏掉未變更的項目。"
    "changes 只寫相對上一份方案的新增、刪除或修改。沒有上一份方案或需求沒變時留空。"
    "不要改寫已說過且未變動的建議；使用者主動要求重述時可在 answer 回答。"
)
PLANNING_SCHEMA = {
    "type": "object",
    "properties": {
        "plan": {"type": "string", "minLength": 1},
        "answer": {"type": "string"},
        "changes": {"type": "string"},
        "questions": {"type": "array", "items": {"type": "string", "minLength": 1}},
        "questionChoices": {"type": "array", "items": {"type": "object", "properties": {
            "question": {"type": "string"}, "options": {"type": "array", "minItems": 2, "maxItems": 4, "items": {"type": "string"}}},
            "required": ["question", "options"], "additionalProperties": False}},
        "unsupported": {"type": "array", "items": {"type": "string", "minLength": 1}},
        "suggestions": {"type": "array", "maxItems": 2, "items": {"type": "string", "minLength": 1}},
        "reminders": {"type": "array", "items": {"type": "string", "minLength": 1}},
        "useInputBlocks": {"type": "boolean", "description": "單表已要求或確認在資料頁上方填寫並送出成一筆明細時填 true；未採用時省略或填 false。"},
        "statisticsPlacement": {"type": "string", "enum": ["top"],
                                "description": "單表已要求將統計和明細放同頁時填 top；其他情況省略。"},
        "statistics": {
            "type": "array", "maxItems": 30,
            "items": {
                "type": "object",
                "properties": {
                    "label": {"type": "string", "minLength": 1},
                    "type": {"type": "string", "enum": list(STATISTIC_DESCRIPTIONS)},
                    "capacity": {"type": "integer", "minimum": 0},
                },
                "required": ["label", "type"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["plan", "answer", "changes", "questions", "unsupported", "suggestions", "statistics"],
    "additionalProperties": False,
}
GENERATOR = (
    "依使用者原話及已確認方案輸出完整 JSON。保留欄名、資料及已約定的欄位順序；欄位 ID 用英文。"
    "沒有提供資料列時，rows 留空；資料列內未提供的值填 null。勿補造資料、選項或採用未確認的建議。"
    "自由輸入欄省略 options 和 integer。僅在選單和選項明確確認後設定 options，不從初始資料推斷。"
    "只有已確認變更下拉範圍時才填 dropdownRows。若單表已確認使用獨立輸入區，設定 inputBlocks，沿用欄位順序、必填與新增動作。未明確要求必填時 required 留空。"
    "沿用核准統計的名稱、類型、分組、篩選、平均或加總來源及名額。在 column、groupBy 和 filters[].column 引用對應的欄位 ID，保留篩選原值。"
    "無條件的全表筆數使用第一欄的非空白值；未約定欄位順序時，優先把每筆都有值的欄放第一欄。"
    "收到驗證回饋時修正指定問題，重新輸出完整 JSON，保留其餘確認內容。"
)
SPLIT_GENERATOR = (
    "同一信箱的資料歸同一分表，配對鍵在總表中須唯一，可用現有欄位組合。"
    "分配信箱、配對鍵、類別及送出狀態不可編輯；送出狀態使用「未送出」及「已送出」文字，不設下拉選單。"
    "兩個送出權限沿用核准值。舊方案未記錄時依需求設定，預設填寫者關閉、承辦人開啟。"
    "邀請信沿用已核准的主旨、內文、換行、變數與個別文案。共用文案勿寫死個人的資料。"
    "啟用同步、逐封或批次寄信、退回補正及調整鎖定均由承辦人操作，勿新增額外設定鍵。"
)

INVITATION_VARIABLES = (
    "邀請信主旨與內文可用 {{收件人信箱}}、{{表格名稱}} 和 {{欄位:欄名}}。"
    "欄名須與現有的固定資料欄位完全相同，例如 {{欄位:教授姓名}} 教授您好。"
    "只代入該收件人的分配資料，多個不同值以「、」分隔；同一收件人沒有可用值時先請使用者補充。"
    "內文還可用 {{分表連結}} 指定連結位置，未指定會加在信末。"
    "要在內文依資料列列出多筆分配項目，使用 {{清單:欄名｜欄名}}，例如 {{清單:案件編號｜設備名稱｜申請金額}}。"
    "欄名順序由使用者指定，程式會把同一筆資料放在一起。沒有要求時無須加清單。"
)

INVITATION_EDITING = (
    "使用者可以直接用自然語言改寫信件、指定稱呼或調整語氣，不須輸入範本語法。"
    "改全體文案時更新共用信；只修改一位或幾位收件人時，在 recipientOverrides 記錄已指定的收件人信箱和修改後的完整 subject 或 body。"
    "只改主旨便省略 body，只改內文便省略 subject，省略的部分由共用文案提供。保留先前已指定且未要求更動的個別文案。"
    "只能選用使用者已提供的分表收件人。姓名無法唯一對到信箱時，保留草稿並在 questions 問清楚；不要猜測。"
    "只有同一份文案要自動取用各人的資料時才選用變數。直接指定單封文案時以自然文字為主，可搭配變數。"
)

INVITATION_PLANNING = (
    "分表模式須在 invitation 提供共用邀請信主旨及內文。先依當前任務擬一封簡短的繁體中文預設信，"
    "即使使用者尚未指定信件內容，也要主動提供主旨及內文，讓使用者決定要不要修改。"
    "若使用者指定文案，照其原文；若只修改某一部分，保留其他句子。"
    "寄送主旨由程式加上表格名稱，不需在預設主旨中重複加入；不顯示內部任務識別碼。"
    "送出說明及已要求列出的負責項目由程式加入。沒有個人化需求就沿用共用文案。"
    "預設邀請信只引導填寫，正式送出的操作由程式依各項權限補上。兩項都停用時，文案不得要求正式送出。"
    + INVITATION_EDITING + INVITATION_VARIABLES +
    "使用者明確要求帶入各自的信箱、教授姓名等資料時，使用對應變數，勿寫死個資、捏造姓名或改成「Gmail 專用」。"
    "若不確定使用者要加入固定字樣還是帶入資料，先在 questions 釐清。"
    "建表後的管理頁會預覽及確認寄送，修改主旨或內文請在建表前提出。"
    "程式會請使用者回覆「確認信件」核准目前文案，無須在 questions 重複詢問。"
)


def planning_schema_for_mode(mode):
    if mode == "quick":
        return PLANNING_SCHEMA
    schema = {
        **PLANNING_SCHEMA,
        "properties": {**PLANNING_SCHEMA["properties"], "accessWindows": ACCESS_WINDOW_SCHEMA, "submission": {
            "type": "object",
            "description": "分別列出方案採用的填寫者自行送出與承辦人送出權限。",
            "properties": {
                "allowAssigneeSubmit": {"type": "boolean"},
                "allowOwnerSubmit": {"type": "boolean"},
            },
            "required": ["allowAssigneeSubmit", "allowOwnerSubmit"],
            "additionalProperties": False,
        }, "invitation": {
            "type": "object",
            "properties": {
                "subject": {"type": "string", "minLength": 1, "maxLength": 120},
                "body": {"type": "string", "minLength": 1, "maxLength": 3500},
                "recipientOverrides": INVITATION_OVERRIDES,
            },
            "required": ["subject", "body"],
            "additionalProperties": False,
        }},
        "required": [*PLANNING_SCHEMA["required"], "invitation", "submission"],
    }
    if mode == "sync":
        schema["properties"]["syncMinutes"] = {"type": "integer", "enum": [0, 5, 10, 15, 30]}
        schema["properties"]["singleTable"] = {"type": "boolean"}
        schema["required"] = PLANNING_SCHEMA["required"]
        schema["allOf"] = [{
            "if": {"required": ["singleTable"], "properties": {"singleTable": {"const": True}}},
            "else": {"required": ["invitation", "submission", "syncMinutes"]},
        }]
    return schema


def planning_instructions(mode, capability):
    sections = [PLANNER, capability, MODE_GUIDANCE, composition_guide(mode)]
    if mode != "quick":
        sections.extend((SPLIT, POST_BUILD_MANAGEMENT, WORKFLOW_KNOWLEDGE, INVITATION_PLANNING, ACCESS_WINDOW_GUIDANCE))
    if mode == "sync":
        sections.append(SYNC_PLANNING)
        sections.append(
            "分表入口也可在原任務建立單表。若使用者明確要自行登記、只建一張表或不分發，且沒有要求讓人各自填寫分表，"
            "填 singleTable=true 並直接規劃單表；聯絡信箱資料不可當成分表收件人。"
            "單表可規劃欄位、資料、統計及輸入區塊，省略分表設定。"
            "單表可完成時不列 unsupported、不要求換入口。"
            "需要分派、分表、回寫、鎖定或寄填寫邀請時採分表，即使前一輪是單表。"
        )
    return "\n".join(sections)


def mode_for_new_task(mode):
    return "sync" if mode == "submit" else mode


def schema_for_mode(mode):
    schema = describe_keywords(KEYWORD_TABLE)
    schema["properties"]["mode"] = {
        "type": "string", "enum": [mode], "description": "使用者已確認的模式",
    }
    properties = schema["properties"]
    if mode == "quick":
        properties.pop("workflow")
    else:
        for key in ("autoSort", "statisticsPlacement", "inputBlocks"):
            properties.pop(key)
        properties["columns"]["items"]["properties"].pop("date")
        schema["required"].append("workflow")
        properties["rows"]["minItems"] = 1
        workflow = properties["workflow"]
        workflow["properties"].pop("submissionActor")
        workflow["required"].extend(["allowAssigneeSubmit", "allowOwnerSubmit"])
        if mode == "submit":
            workflow["properties"].pop("minutes")
    return schema


def statistics_signature(statistics):
    result = {}
    for stat in statistics:
        label = stat["label"].strip()
        if not label or label in result:
            raise ValueError("統計項目名稱不可空白或重複")
        limit = stat.get("capacity")
        if stat["type"] in {"capacity", "remaining"} and limit is None:
            raise ValueError(f"統計項目「{label}」缺少總名額")
        result[label] = (stat["type"], limit)
    return result


def validate_config(config, mode, approved_statistics=None, approved_invitation=None):
    if approved_invitation is not None and isinstance(config, dict):
        workflow = config.get("workflow")
        if isinstance(workflow, dict):
            invitation = workflow.setdefault("invitation", {})
            if isinstance(invitation, dict):
                invitation.pop("recipientOverrides", None)
                invitation.update(approved_invitation)
    validate_project(config)
    if config["mode"] != mode:
        raise ValueError(f"$.mode 必須是使用者選擇的 {mode}")
    if approved_statistics is not None:
        expected = statistics_signature(approved_statistics)
        actual = statistics_signature(config.get("statistics", []))
        mismatches = [
            label for label in dict.fromkeys([*expected, *actual])
            if expected.get(label) != actual.get(label)
        ]
        if mismatches:
            raise ValueError("$.statistics 與核准方案不一致，請核對項目名稱、類型與名額：" + "、".join(mismatches))


def write_state(path, state):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(state, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    temp.replace(path)


@contextmanager
def session_lock(directory, *, blocking=False):
    # OS releases the lock when the process exits, including after interruption.
    with (directory / ".lock").open("a+b") as handle:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK if blocking else msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX if blocking else fcntl.LOCK_EX | fcntl.LOCK_NB)
        if (directory / "web-deleted.json").exists():
            raise FileNotFoundError("找不到任務")
        yield


def parse_json(text):
    def invalid_constant(value):
        raise ValueError(f"JSON 不允許 {value}")
    return json.loads(text, parse_constant=invalid_constant)


def validated_response(client, stage, prompt, messages, schema, validate, state, save):
    conversation = list(messages)
    for attempt in range(3):
        text = client.call(stage, prompt, conversation, schema)
        try:
            value = parse_json(text)
            validate(value)
            return value
        except ValueError as error:
            feedback = f"修正以下驗證錯誤並重新輸出完整 JSON，保留原始需求。\n{error}"
            state.setdefault("feedback", []).append({"stage": stage, "feedback": feedback})
            save()
            conversation.extend([("model", text), ("user", feedback)])
            if attempt == 2:
                raise ValueError(f"設定三次未通過檢查，具體錯誤已存入任務紀錄。\n{error}") from error


def checked_invitation_copy(draft, path):
    for field, limit in (("subject", 120), ("body", 3500)):
        if field not in draft:
            continue
        value = draft[field].strip()
        if not value:
            raise ValueError(f"{path}.{field} 不可空白")
        if field == "subject" and any(ord(char) < 32 or ord(char) == 127 for char in value):
            raise ValueError(f"{path}.subject 不可換行或包含控制字元")
        if len(value.encode("utf-16-le", errors="surrogatepass")) > 2 * limit:
            raise ValueError(f"{path}.{field} 過長，請縮短信件")
        draft[field] = value


def checked_plan(plan, schema=PLANNING_SCHEMA):
    error = next(Draft202012Validator(schema).iter_errors(plan), None)
    if error:
        raise ValueError(f"{error.json_path}：{error.message}")
    if not plan["plan"].strip():
        raise ValueError("$.plan 必須說明目前規劃")
    statistics_signature(plan["statistics"])
    if plan.get("singleTable"):
        return
    windows = plan.get("accessWindows", {})
    for action, window in tuple(windows.items()):
        if not window:
            del windows[action]
            continue
        try:
            dates = {edge: datetime.fromisoformat(value) for edge, value in window.items()}
        except ValueError as error:
            raise ValueError(f"$.accessWindows.{action}：日期、時間或時區無效") from error
        if "start" in dates and "end" in dates and dates["start"] >= dates["end"]:
            raise ValueError(f"$.accessWindows.{action}：開始時間必須早於截止時間")
    if "submit" in windows and not plan["submission"]["allowAssigneeSubmit"]:
        raise ValueError("$.accessWindows.submit：須啟用填寫者自行送出")
    if not windows:
        plan.pop("accessWindows", None)
    invitation = plan.get("invitation")
    if invitation is not None:
        checked_invitation_copy(invitation, "$.invitation")
        recipients = set()
        for index, override in enumerate(invitation.get("recipientOverrides", [])):
            path = f"$.invitation.recipientOverrides[{index}]"
            recipient = override["recipient"].strip().lower()
            if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", recipient) or recipient in recipients:
                raise ValueError(f"{path}.recipient 須為有效且不重複的分表收件人信箱")
            override["recipient"] = recipient
            recipients.add(recipient)
            checked_invitation_copy(override, path)
        if not invitation.get("recipientOverrides"):
            invitation.pop("recipientOverrides", None)


def planning_prompt(draft, gui, *, invitation_confirmed=False):
    if draft.get("invitation") and not invitation_confirmed:
        hint = "請先核對共用與個別邀請信。接受這版文案後，請回覆「確認信件」。"
        return hint + ("輸入後按「送出回覆或提問」。" if gui else "也可輸入「暫停」稍後接續。")
    if gui:
        if draft["questions"]:
            return "請回答上面的問題，再按「送出回覆或提問」。"
        if draft["unsupported"]:
            return "可以繼續提問或調整方案；準備好後，點「確認方案並開始建表」核對限制。"
        return "同意目前方案後，點「確認方案並開始建表」。"
    if draft["questions"]:
        return "請回答上面的問題，或輸入「暫停」稍後接續。"
    confirm = "若同意方案及所列限制，請輸入「確認」" if draft["unsupported"] else "若同意方案，請輸入「確認」"
    return confirm + "；也可繼續提問，或輸入「暫停」。"


def refresh_plan(client, state, save):
    mode = state.get("requestedMode", state["mode"])
    label, description = MODE_DETAILS[mode]
    capability = f"入口選擇 {mode}（{label}）。{description}"
    schema = planning_schema_for_mode(mode)
    messages = [("user", json.dumps({
        "mode": mode,
        "使用者原話（依時間順序）": state["userTurns"],
        "上次方案（保留未變更設定，避免重複建議）": state.get("draft") or (
            (state.get("priorPlanHistory") or [state.get("priorApprovedPlan")])[-1]),
        **({"原版定時同步間隔（0 表示未選用）": state["priorSyncMinutes"]} if "priorSyncMinutes" in state else {}),
        **({"原版建表後對話（供理解此次修改）": state["priorPostBuildChat"]}
           if state.get("priorPostBuildChat") else {}),
    }, ensure_ascii=False))]
    draft = validated_response(client, "planning", planning_instructions(mode, capability), messages,
                               schema, lambda value: checked_plan(value, schema), state, save)
    if draft.pop("singleTable", False):
        state["requestedMode"] = mode
        state["mode"] = "quick"
        for key in ("invitation", "submission", "syncMinutes", "accessWindows"):
            draft.pop(key, None)
    else:
        state["mode"] = mode
        state.pop("requestedMode", None)
        if mode != "quick":
            draft.pop("statisticsPlacement", None)
            draft.pop("useInputBlocks", None)
    if draft.get("invitation") != state.get("confirmedInvitation"):
        state.pop("confirmedInvitation", None)
    state["draft"] = draft
    state["planTurn"] = len(state["userTurns"])
    state.setdefault("planHistory", []).append(draft)
    save()


def plan_interactively(client, state, save, *, resuming=False, gui=False):
    split = state["mode"] != "quick"
    if split:
        if "approvedPlan" in state and (
            not state.get("confirmedInvitation") or state["confirmedInvitation"] != state.get("approvedInvitation")
        ):
            state.pop("approvedPlan")
    shown_turn = None
    while "approvedPlan" not in state:
        cached_draft = state.get("draft") or {}
        if (state.get("planTurn") != len(state["userTurns"]) or "statistics" not in cached_draft
                or (split and "invitation" not in cached_draft)):
            refresh_plan(client, state, save)
            split = state["mode"] != "quick"
        draft = state["draft"]
        if state["planTurn"] != shown_turn:
            if state.get("requestedMode") and not split:
                print("\n" + SINGLE_TABLE_NOTICE)
            history = state.get("planHistory", [])
            previous = (history[-2] if len(history) > 1 else
                        (state.get("priorPlanHistory") or [None])[-1])
            print_plan(draft, previous if shown_turn is not None or (
                state.get("revisionOf") and len(history) == 1 and not resuming
            ) else None, show_invitation=shown_turn is None)
            shown_turn = state["planTurn"]
        invitation = draft.get("invitation")
        invitation_confirmed = bool(invitation) and invitation == state.get("confirmedInvitation")
        answer = input("\n" + planning_prompt(draft, gui, invitation_confirmed=invitation_confirmed) + "\n> ").strip()
        if answer == "暫停":
            return False
        if answer == "確認信件" and split:
            state["confirmedInvitation"] = dict(invitation)
            save()
            print("已確認這版邀請信。")
            continue
        if answer == "確認":
            if split and not invitation_confirmed:
                print("請先回覆「確認信件」，再確認建表。")
                continue
            if draft["questions"]:
                print("請先回答尚未確認的問題，再確認方案。")
                continue
            state["approvedPlan"] = draft["plan"]
            state["approvedStatistics"] = draft["statistics"]
            state["acceptedUnsupported"] = list(draft["unsupported"])
            if split:
                state["approvedInvitation"] = dict(draft["invitation"])
            save()
        elif answer:
            state["userTurns"].append(answer)
            save()
    return True


def print_plan(draft, previous, *, show_invitation=False):
    if draft.get("answer", "").strip():
        print("\n提問回復\n" + draft["answer"].strip())
    if previous is None:
        print("\n目前規劃\n" + draft["plan"])
    elif draft["plan"] != previous.get("plan") and draft.get("changes", "").strip():
        print("\n方案更新\n" + draft["changes"].strip())
    elif draft["plan"] != previous.get("plan") and "changes" not in draft:
        print("\n目前規劃\n" + draft["plan"])
    if draft.get("submission") and draft["submission"] != (previous or {}).get("submission"):
        assignee, owner = submission_permissions(draft["submission"])
        print("\n送出權限\n填寫者自行送出：" + ("允許" if assignee else "停用")
              + "\n承辦人送出或代送：" + ("允許" if owner else "停用"))
    if "syncMinutes" in draft and draft["syncMinutes"] != (previous or {}).get("syncMinutes"):
        minutes = draft["syncMinutes"]
        print("\n定時同步：" + (f"每 {minutes} 分鐘，由承辦人從「管理」啟用。" if minutes else "未選用。"))
    if draft.get("accessWindows") != (previous or {}).get("accessWindows"):
        print("\n" + "\n".join(access_window_review(draft.get("accessWindows", {}))))
    invitation = draft.get("invitation")
    if invitation is not None and (show_invitation or invitation != (previous or {}).get("invitation")):
        print("\n建表前核對邀請信\n" + format_invitation_review(invitation))
        print("\n可以直接描述要修改的文案和適用對象，或回覆「確認信件」。")
    for field, label in (("unsupported", "目前無法支援"), ("suggestions", "可選改善（預設不套用）"),
                         ("reminders", "貼心提醒"),
                         ("questions", "想請你確認的問題")):
        old = {" ".join(item.split()) for item in (previous or {}).get(field, [])}
        new = [item for item in draft.get(field, []) if " ".join(item.split()) not in old]
        if new:
            print("\n" + label + "\n" + "\n".join("- " + item for item in new))


def read_key(args):
    if not (args.free_tier or args.paid_tier):
        raise ValueError("請依金鑰所屬專案選擇 --free-tier 或 --paid-tier")
    key = ""
    if args.key_file:
        for line in args.key_file.read_text(encoding="utf-8-sig").splitlines():
            name, sep, value = line.removeprefix("export ").partition("=")
            if sep and name.strip() in {"GEMINI_API_KEY", "GOOGLE_API_KEY"}:
                key = value.strip().strip("\"'")
                if key:
                    break
    else:
        key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not key:
        raise ValueError("找不到 API 金鑰，請確認指定檔案或 GEMINI_API_KEY 環境變數")
    return key


def run(args):
    if not shutil.which("node"):
        raise ValueError("找不到 Node.js，請先確認 node 可以執行")
    if args.resume:
        directory = args.resume.resolve()
        if directory.parent != OUTPUTS.resolve() or not (directory / "session.json").is_file():
            raise ValueError("--resume 必須指向這個程式 outputs 內的既有任務資料夾")
    else:
        source = None
        if args.revise:
            source_directory = args.revise.resolve()
            if source_directory.parent != OUTPUTS.resolve():
                raise ValueError("--revise 必須指向這個程式 outputs 內的既有任務資料夾")
            source = parse_json((source_directory / "session.json").read_text(encoding="utf-8"))
            if not source.get("approvedPlan"):
                raise ValueError("請選擇已確認方案的任務")
            if args.mode and mode_for_new_task(args.mode) != mode_for_new_task(source["mode"]):
                raise ValueError("另建修訂版須保留原任務模式")
        prompt = "請描述你想修改的地方" if source else "請描述要建立的 Google 試算表"
        request = (args.request.read_text(encoding="utf-8-sig") if args.request
                   else input(prompt + "\n> ")).strip()
        if not request:
            raise ValueError("需求描述不可空白")
        if source:
            mode = source["mode"]
        elif args.mode is None:
            for index, (name, (label, detail)) in enumerate(MODES.items(), 1):
                print(f"{index}. {label}。{detail}")
            choices = {str(index): name for index, name in enumerate(MODES, 1)}
            mode = choices.get(input("選擇模式 1 或 2\n> ").strip())
            if mode is None:
                raise ValueError("請選擇 1 或 2")
        else:
            mode = mode_for_new_task(args.mode)
        run_id = uuid4().hex
        directory = OUTPUTS / run_id
        directory.mkdir(parents=True)
        state = {"runId": run_id, "mode": mode, "userTurns": [request]}
        if source:
            state = revision_state(source_directory, source, run_id, request)
            source_cloud = source.get("cloud") or {}
            if (args.offer_cleanup and source_cloud.get("browserInit") and source_cloud.get("revisionCleanup")
                    and source_cloud.get("webAppUrl")):
                state["priorWebAppUrl"] = source_cloud["webAppUrl"]
            elif not source_cloud.get("webAppUrl") and source.get("priorWebAppUrl"):
                state["priorWebAppUrl"] = source["priorWebAppUrl"]
        write_state(directory / "session.json", state)
    print(f"任務資料夾 {directory}", flush=True)
    with session_lock(directory):
        return run_session(directory, args)


def completed_receipt(directory, state):
    cloud = state.get("cloud") or {}
    if (cloud.get("initialization") or {}).get("done") is True:
        return True
    path = directory / "web-completion.json"
    if not path.is_file():
        return False
    receipt = parse_json(path.read_text(encoding="utf-8"))
    return receipt.get("runId") == state["runId"] and receipt.get("done") is True


def read_post_build_chat(directory):
    history_path = directory / "post-build-chat.jsonl"
    return [parse_json(line) for line in history_path.read_text(encoding="utf-8").splitlines()
            if line.strip()] if history_path.is_file() else []


def revision_state(source_directory, source, run_id, request):
    """Carry planning context into a new task without carrying deployment state."""
    request = request.strip()
    if not source.get("approvedPlan"):
        raise ValueError("請選擇已確認方案的任務")
    if not request:
        raise ValueError("請描述想修改的內容")
    state = {
        "runId": run_id, "mode": mode_for_new_task(source["mode"]),
        "revisionOf": source["runId"], "priorApprovedPlan": source["approvedPlan"],
        "userTurns": [*source["userTurns"], request],
        "priorPlanHistory": [*source.get("priorPlanHistory", []), *source.get("planHistory", [])],
    }
    if state["mode"] == "sync" and source.get("config"):
        state["priorSyncMinutes"] = (source["config"].get("workflow") or {}).get("minutes", 0)
    if not source.get("planHistory") and source.get("draft"):
        state["priorPlanHistory"].append(source["draft"])
    history = source.get("priorPostBuildChat", []) + read_post_build_chat(source_directory)
    if history:
        state["priorPostBuildChat"] = history[-12:]
    return state


def answer_post_build_question(directory, state, question, client):
    """Answer against the approved configuration; never mutate the built task."""
    if not state.get("config") or not completed_receipt(directory, state):
        raise ValueError("此任務尚未完成建表")
    question = question.strip()
    if not question:
        raise ValueError("請輸入要送出的內容")
    history_path = directory / "post-build-chat.jsonl"
    history = read_post_build_chat(directory)
    config = {key: value for key, value in state["config"].items() if key != "rows"}
    schema = {"type": "object", "properties": {
        "answer": {"type": "string", "minLength": 1}, "revisionRequested": {"type": "boolean"},
    }, "required": ["answer", "revisionRequested"], "additionalProperties": False}
    prompt = ("你是這份已建試算表的使用助手。用繁體中文直接回答，不重述未變動的設定。"
              "只依已核准方案和設定說明操作，不聲稱讀取過即時試算表或已執行任何修改。"
              "使用者明確要求修改且可以用現在的模式規劃時，revisionRequested 填 true，簡要回應要調整的地方。"
              "使用方法、詢問可行性、需求不明或無法實作時填 false，直接回答或先釐清。"
              "即使判定要改表，也要等使用者在入口同意另建新版。"
              "新版不會修改既有試算表，也不會自動搬移舊表中後來填寫的資料。"
              "離題時簡短回到表格主題。\n"
              f"目前模式：{MODE_DETAILS[state['mode']][0]}。\n{MODE_GUIDANCE}\n{composition_guide(state['mode'])}")
    if state["mode"] != "quick":
        prompt += "\n".join(("", SPLIT, POST_BUILD_MANAGEMENT, ACCESS_WINDOW_GUIDANCE, INVITATION_EDITING + INVITATION_VARIABLES))
        prompt += "\n只有設定含 workflow.minutes 的分表有啟用同步的管理入口。若要補加此功能，須另建新版。"
    request = json.dumps({"已核准方案": state.get("approvedPlan", ""),
                          "建表設定": config, "最近的建表後對話": history[-12:],
                          "使用者最新訊息": question}, ensure_ascii=False)

    def validate(value):
        if not Draft202012Validator(schema).is_valid(value) or not value["answer"].strip():
            raise ValueError("請提供有效的 answer 文字與 revisionRequested 布林值")

    result = validated_response(client, "post-build-chat", prompt, [("user", request)],
                                schema, validate, {}, lambda: None)
    with history_path.open("a", encoding="utf-8") as history_file:
        history_file.write(json.dumps({"user": question, **result}, ensure_ascii=False) + "\n")
    return result


def post_build_chat(directory, state, args):
    if not state.get("config") or not completed_receipt(directory, state):
        raise ValueError("此任務尚未完成建表")
    question = input("請輸入回覆或提問\n> ").strip()
    client = Client(read_key(args), directory / "calls")
    result = answer_post_build_question(directory, state, question, client)
    print("\n提問回復\n" + result["answer"].strip(), flush=True)


def access_window_review(windows):
    return [
        f"{label}：{windows[action].get('start', '不限開始')} 至 {windows[action].get('end', '不限截止')}"
        if action in windows else f"{label}：未設定時間限制"
        for action, label in (("edit", "填寫時間"), ("submit", "自行送出時間"))
    ]


def generate_build_config(client, state, save):
    mode = state["mode"]
    schema = schema_for_mode(mode)
    if mode != "quick":
        schema["properties"]["workflow"]["properties"].pop("accessWindows")
    draft = state.get("draft") or {}
    approved_submission = draft.get("submission")
    approved_sync = draft.get("syncMinutes") if mode == "sync" else None
    prompt = GENERATOR if mode == "quick" else "\n".join((GENERATOR, SPLIT_GENERATOR))
    messages = [("user", json.dumps({
        "mode": mode, "使用者原話": state["userTurns"], "已確認方案": state["approvedPlan"],
        **({"核准使用輸入區塊": draft["useInputBlocks"]} if "useInputBlocks" in draft else {}),
        **({"核准的統計位置": draft["statisticsPlacement"]} if "statisticsPlacement" in draft else {}),
        "使用者已接受不實作的限制": state.get("acceptedUnsupported", []),
        **({"核准的統計清單": state["approvedStatistics"]} if "approvedStatistics" in state else {}),
        **({"已核准的邀請信": state["approvedInvitation"]} if "approvedInvitation" in state else {}),
        **({"已核准的送出權限": approved_submission} if approved_submission is not None else {}),
        **({"已核准的定時同步間隔（0 表示未選用）": approved_sync} if approved_sync is not None else {}),
        **({"原核准方案（僅供比對）": state["priorApprovedPlan"]} if "priorApprovedPlan" in state else {}),
    }, ensure_ascii=False))]
    def validate(value):
        if mode != "quick" and isinstance(value, dict) and isinstance(value.get("workflow"), dict):
            workflow = value["workflow"]
            workflow.pop("accessWindows", None)
            if draft.get("accessWindows"):
                workflow["accessWindows"] = draft["accessWindows"]
            if approved_submission is not None:
                workflow.update(approved_submission)
            if approved_sync == 0:
                workflow.pop("minutes", None)
            elif approved_sync is not None:
                workflow["minutes"] = approved_sync
            if "submissionActor" in workflow:
                raise ValueError("$.workflow：新設定請使用兩個送出權限欄位，移除 submissionActor")
            if any(type(workflow.get(key)) is not bool for key in ("allowAssigneeSubmit", "allowOwnerSubmit")):
                raise ValueError("$.workflow：須分別指定填寫者自行送出與承辦人代送的布林值")
        validate_config(value, mode, state.get("approvedStatistics"), state.get("approvedInvitation"))
        if "useInputBlocks" in draft and draft["useInputBlocks"] != bool(value.get("inputBlocks")):
            raise ValueError("inputBlocks 須符合是否已核准使用輸入區塊")
        if draft.get("statisticsPlacement") == "top" and value.get("statisticsPlacement") != "top":
            raise ValueError("核准方案要求同頁上方統計，請設定 statisticsPlacement 為 top")

    state["config"] = validated_response(
        client, "config", prompt, messages, schema,
        validate, state, save,
    )
    save()


def require_approved_invitation(state):
    if state["mode"] != "quick":
        approved = state.get("approvedInvitation")
        configured = state["config"]["workflow"].get("invitation", {})
        if (not approved or approved != state.get("confirmedInvitation")
                or configured.get("recipientOverrides", []) != approved.get("recipientOverrides", [])
                or any(configured.get(key) != value for key, value in approved.items())):
            raise ValueError("信件內容尚未確認。請輸入要調整或核對信件的需求，按「送出回覆或提問」接續原方案。")


def run_session(directory, args):
    state_path = directory / "session.json"
    state = parse_json(state_path.read_text(encoding="utf-8"))
    mode = state["mode"]
    if args.mode and mode_for_new_task(args.mode) != mode_for_new_task(state.get("requestedMode", mode)):
        raise ValueError("續跑時須保留原本選擇的模式")
    if args.post_build_chat:
        return post_build_chat(directory, state, args)

    def save():
        write_state(state_path, state)

    if "config" not in state:
        client = Client(read_key(args), directory / "calls")
        if not plan_interactively(client, state, save, resuming=bool(args.resume), gui=args.gui):
            return
        generate_build_config(client, state, save)
    cloud_action = args.deploy_web or args.create_script_project or args.deploy
    if "artifact" not in state or cloud_action:
        require_approved_invitation(state)
    if "artifact" not in state:
        artifact = build_project(state["config"], output_root=directory)
        state["artifact"] = artifact.name
        save()
    artifact = directory / state["artifact"]
    print(f"標準設定檔 {artifact / 'config.json'}\nApps Script {artifact / 'Code.gs'}")
    if args.deploy_web:
        existing = state.get("cloud") or {}
        if existing and not existing.get("browserInit"):
            raise ValueError("此任務已有舊版部署，請用原流程續跑，或開啟新任務使用瀏覽器初始化")
        if not existing.get("webAppUrl"):
            if args.file_title is not None:
                title = args.file_title.strip()
                if not title or len(title) > 160 or any(ord(c) < 32 for c in title):
                    raise ValueError("檔名須為 1～160 字，不可含控制字元")
                if state.get("fileTitle") and state["fileTitle"] != title:
                    raise ValueError("部署已開始，請沿用此任務的檔名")
                state["fileTitle"] = title
                save()
            print("進度：等待 Google 授權，請查看瀏覽器", flush=True)
            authorization = credentials(args.oauth_client)
            script_id = existing.get("scriptId") or state.get("provisionedProject", {}).get("scriptId")
            if not script_id:
                print("進度：正在建立 Apps Script 專案", flush=True)
                script_id = provision_project(state, save, authorization=authorization)["scriptId"]
            print("進度：正在上傳程式並部署 Web App", flush=True)
            existing = publish(artifact, state, save, script_id, "MYSELF", browser_init=True,
                               authorization=authorization)
        print(f"初始化網頁 {existing['webAppUrl']}", flush=True)
    if args.create_script_project:
        project = provision_project(state, save, args.oauth_client, args.script_id)
        print(f"空白 Apps Script 專案 {project['title']}\n"
              f"編輯器 https://script.google.com/d/{project['scriptId']}/edit\n"
              "請在專案設定連結 OAuth 用戶端所在的標準 Cloud 專案，並設定 PROTOTYPE_ADMIN_EMAIL。"
              "完成後用同一個任務資料夾加上 --deploy 續跑。")
    if args.deploy:
        flow = state["config"].get("workflow", {})
        if submission_permissions(flow)[0] or flow.get("accessWindows"):
            raise ValueError("填寫者自行送出或分表時間限制請使用 --deploy-web")
        previous = state.get("cloud", {})
        script_id = (args.script_id or previous.get("scriptId")
                     or state.get("provisionedProject", {}).get("scriptId"))
        if not script_id:
            raise ValueError("請先用 --create-script-project 建立空白專案，或提供 --script-id")
        access = args.access or previous.get("access", "MYSELF")
        cloud = publish(artifact, state, save, script_id, access, args.oauth_client)
        progress = cloud["initialization"]
        print(f"Web App {cloud['webAppUrl']}\n總表 {progress['masterUrl']}\n已建立 {progress['count']} 份分表")


def google_error_message(error):
    retry = "再按「確認方案並開始建表」接續。"
    if error.code == 404:
        if "/deployments/" in error.path:
            return "Google 暫時無法找到建表網頁。請稍等一下，" + retry
        return "Google 找不到此任務的 Apps Script 專案。請確認授權時使用原本的 Google 帳號，並檢查專案是否仍存在。確認後，" + retry
    if error.code in {401, 403}:
        return "Google 未允許這次建表操作。請確認你使用正確帳號、已開啟 Apps Script API 並同意所需權限。確認後，" + retry
    if error.code == 429 or error.code >= 500:
        return "Google 目前忙碌，未能完成建表操作。請稍等一下，" + retry
    return "Google 未能完成這次 Apps Script 操作。請確認帳號和 Apps Script 設定，" + retry


def main():
    parser = argparse.ArgumentParser(description="Gemini 3.8 Flash 雲端建表")
    start = parser.add_mutually_exclusive_group()
    start.add_argument("--request", type=Path, help="UTF-8 需求文字檔")
    start.add_argument("--resume", type=Path, help="同一任務的輸出資料夾")
    start.add_argument("--revise", type=Path, help="保留原任務，依補充需求建立新版")
    parser.add_argument("--offer-cleanup", action="store_true", help="新版建成後提供舊版清理確認")
    parser.add_argument("--file-title", help="首次部署使用的 Drive 檔名")
    parser.add_argument("--gui", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--post-build-chat", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--mode", choices=MODE_DETAILS, metavar="{quick,sync}", help="省略時由使用者選擇")
    tier = parser.add_mutually_exclusive_group()
    tier.add_argument("--free-tier", action="store_true", help="使用 Free tier 專案的 Gemini API key")
    tier.add_argument("--paid-tier", action="store_true", help="使用付費專案的 Gemini API key，呼叫將計費")
    parser.add_argument("--key-file", type=Path, help="選用，讀取既有 .env 或 .evn")
    cloud_action = parser.add_mutually_exclusive_group()
    cloud_action.add_argument("--create-script-project", action="store_true", help="自動建立空白 Apps Script 專案並保存 ID")
    cloud_action.add_argument("--deploy", action="store_true", help="部署並自動執行初始化直到完成")
    cloud_action.add_argument("--deploy-web", action="store_true", help="部署私有 Web App，使用瀏覽器授權初始化")
    parser.add_argument("--script-id", help="手動指定部署專案，或接回建立結果未確認的專案")
    parser.add_argument("--oauth-client", type=Path, help="標準 Cloud 專案的桌面 OAuth 用戶端 JSON")
    parser.add_argument("--access", choices=("MYSELF", "DOMAIN"), help="Web App 存取權限，首次預設 MYSELF")
    args = parser.parse_args()
    if args.post_build_chat and (not args.resume or args.create_script_project or args.deploy or args.deploy_web):
        parser.error("--post-build-chat 須搭配 --resume，且不能同時部署")
    if args.offer_cleanup and not args.revise:
        parser.error("--offer-cleanup 須搭配 --revise")
    if args.script_id and not (args.deploy or args.create_script_project):
        parser.error("--script-id 必須搭配 --deploy 或 --create-script-project")
    if args.deploy and not (args.resume or args.script_id):
        parser.error("新任務直接部署須提供 --script-id，或先用 --create-script-project")
    try:
        run(args)
    except (EOFError, KeyboardInterrupt):
        parser.exit(1, "\n已停止，可從同一任務資料夾續跑。\n")
    except GoogleAPIError as error:
        message = google_error_message(error) if args.gui else str(error)
        parser.exit(1, f"流程停止：{message}\n")
    except (ValueError, GeminiError, OSError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f"流程停止：{error}\n")


if __name__ == "__main__":
    main()
