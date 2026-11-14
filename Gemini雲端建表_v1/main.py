"""Interactive request → validated JSON → Apps Script → optional cloud initialization."""

import argparse
import json
import os
import shutil
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from jsonschema import Draft202012Validator

from gemini import Client, GeminiError


HERE = Path(__file__).resolve().parent
OUTPUTS = HERE / "outputs"
STANDARD = HERE / "功能模組"
sys.path.insert(0, str(STANDARD))

from cloud import GoogleAPIError, credentials, provision_project, publish
from keyword_descriptions import describe_keywords, keyword_guide
from keywords import KEYWORD_TABLE, SYSTEM
from pipeline import build_project, validate_project


MODES = {
    "quick": ("建立單表", "可建立欄位、下拉選單、整數限制及統計。沒有分表、寄信或同步。"),
    "submit": ("分發後收回", "依信箱分檔，可依類別分頁；整份分表確認送出後鎖定並回寫，不支援定時同步。"),
    "sync": ("分發並持續同步", "依信箱分檔，每個檔案內可依類別分工作表；整份分表一次確認送出，"
             "鎖定後立即回寫。可每 5、10、15、30 分鐘單向回寫尚未送出的分表。"),
}
MODE_GUIDANCE = (
    "先指出所選模式做不到的具體功能。若其他模式能滿足這項需求，說明適合哪個模式及原因，"
    "並告訴使用者「請在入口選擇該模式，再開始新任務」。其他模式只能作為建議，不可寫進當前方案。"
    "若沒有任何模式能滿足需求，說明目前系統的限制；有可行替代方案時，說明操作方式及與原需求的差別。"
    "\n模式功能對照：\n"
    + "\n".join(f"・{label}：{description}" for label, description in MODES.values())
)
SPLIT = (
    "分表必須有至少一筆使用者提供的資料，每列一個有效負責人信箱。配對鍵可以是複合鍵，"
    "不需新增一個顯示欄。分配信箱、配對鍵、類別及送出狀態不可列入可編輯欄位。"
    "必填欄須是可編輯欄位。邀請信列出的欄位也不可包含可編輯欄位。"
    "只由分表回寫總表，建表後不支援改派名單。建表時不寄信。承辦人在總表「管理」分頁寄送邀請、"
    "代送及啟用同步。若要求填寫者自行送出，設為 assignee：填寫者在分表勾選整份送出，"
    "背景程式以約一分鐘排程檢查、鎖定及回寫；承辦人仍可代送。未要求自行送出則預設 owner。"
    "定時回寫暫存與正式送出是不同動作。若要求逐筆送出、退回或第二階段鎖定，目前不支援。"
    "每個任務只有一份總表且只有一個資料分頁；依類別分頁只適用於分表。"
    "如需分開的大學部與研究所總表，可建議分開建立兩個獨立任務，說清楚兩個任務不會彼此彙整。"
)
WORKFLOW_KNOWLEDGE = (
    "系辦流程參考（僅需求知識）：填寫者可逐筆或在分頁預覽後批次送出；承辦人另外處理提醒、"
    "退回及最終鎖定。逐筆回寫要先確認來源名單和項目 ID，零分有效，空白未填；重試需保留已完成進度。"
    "這些是理解情境的參考，只有本模式明列的功能才可承諾。"
    "若同人負責多類項目，可建議依類別分頁；同一編號跨區重複，說明用複合鍵避免回寫錯列；"
    "承辦人要追進度時，可建議統計已送出筆數；兩者同時需要時，說明定時同步與正式送出的差別。"
    "每項可選建議要說清楚適用條件和能省掉哪一步，且不得重複使用者已要求的功能。"
)
PLANNER = (
    "你是 Google 試算表需求助手。以繁體中文在 plan 寫出具體方案，包含使用者已提供的欄位、"
    "資料、統計和工作流程。只設定完成明確要求所需的功能，不增加資料、選項或業務規則。"
    "缺少影響資料正確性、權限或流程的資訊才在 questions 問；不要重複已回答的問題。"
    "若必要功能超出目前模式或本系統能力，在 unsupported 列出並說明原因。"
    "若有適合的其他模式或可行替代方案，在 suggestions 提出；替代方案限目前模式支援的功能或人工操作。"
    "使用者接受前不可寫成已採用。不可推薦尚未支援的自動功能，例如條件式格式、資料庫、表單前端。"
    "描述限制時以「目前這套系統不支援」為準，勿斷言 Google 試算表或其他工具無法做到。"
    "使用者最新原話優先，舊方案僅供參考。一般文字欄位維持自由輸入，身分不等於身分證字號。"
    "像『要不要參加』只描述要記錄的資料。如果沒有指定選項及是否要下拉，可推薦一組選項但須在 questions 詢問是否採用，"
    "或明確規劃保留文字輸入；不可把未確認選項寫成已確定的下拉。"
    "下拉選單預設：單表保留空白列供後續填寫；分表模式只套已載入的資料列。只在使用者要求變更時調整。"
    "平台固定為 Google 試算表，不詢問要用何種資料庫；表單前端、滿額拒絕及候補遞補不支援。"
    "統計 count 只能算資料筆數，不支援不重複人數或分表數。統計要寫出實際條件。"
    "把 plan 中每個承諾顯示的統計項逐一列入 statistics，使用相同名稱。"
    "只用名額計算剩餘時填 remaining；若承諾另外顯示總名額，須再列一筆 capacity。"
    "沒有問題或不支援項目時填空陣列。不要宣稱已建表。"
    "資料欄寬與換行由程式自動處理；不用詢問欄寬，也不要承諾能自訂像素。"
    "如果有原方案與新增的修改要求，保留未要求變更的設定；修訂版會另建表格，不會更新舊表。"
    "在 suggestions 最多提出兩項建議，優先說明能解決限制的模式或替代方案。沒有合適建議就留空。"
    "建議不算待確認問題，也不可加入 plan，除非使用者明確採用。"
    "即使沒有待確認問題，也可提出一項有用的新建議；具體交代怎麼做和能省哪一步，沒有就省略。"
    "若使用者有提問，先在 answer 用白話直接回答；回答不能被當作已接受的設定。"
    "若最新訊息與表格無關，沿用原有方案、統計及待確認項目，changes 留空，只在 answer 簡短說明方案未變；不要恭維或重述設定。"
    "plan 仍須保存完整有效方案供建表，不可漏掉未變更的項目。"
    "如果與上一份方案有差異，在 changes 只寫新增、刪除或修改項目；單純回答提問且需求沒變時留空。"
    "不要改寫已說過且未變動的建議；使用者主動要求重述時可在 answer 回答。"
)
PLANNING_SCHEMA = {
    "type": "object",
    "properties": {
        "plan": {"type": "string", "minLength": 1},
        "answer": {"type": "string"},
        "changes": {"type": "string"},
        "questions": {"type": "array", "items": {"type": "string", "minLength": 1}},
        "unsupported": {"type": "array", "items": {"type": "string", "minLength": 1}},
        "suggestions": {"type": "array", "maxItems": 2, "items": {"type": "string", "minLength": 1}},
        "statistics": {
            "type": "array", "maxItems": 30,
            "items": {
                "type": "object",
                "properties": {
                    "label": {"type": "string", "minLength": 1},
                    "type": {"type": "string", "enum": ["count", "average", "remaining", "capacity"]},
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
    "根據使用者原話及已確認方案輸出完整設定，保留使用者的中文欄名與資料；使用英文欄位 ID。"
    "未提供的值填 null；不要新增資料列、選項或功能。若欄位無限制，省略 options 與 integer。"
    "只有使用者明確指定或採用下拉選單的欄位才能用 options；不要從既有資料推斷選單，也不要套用尚未採用的建議。"
    "除非已確認要調整下拉套用範圍，否則省略 dropdownRows。它只能用於有 options 的欄位；data 是已載入列，sheet 是整欄（不含標題）。"
    "average 必須用 column 指定來源。remaining 必須有 capacity；多個統計條件全部成立。"
    "依核准的統計清單逐項保留名稱、類型與名額；顯示固定總名額使用 capacity 類型，filters 為空。"
    "groupBy 應為既有欄位 ID，沒有分組就省略。送出狀態欄為系統文字欄，不設下拉選項。"
    "分表模式請在 workflow.invitation 提供繁體中文主旨與簡短內文草稿，交由承辦人修改、預覽並確認。"
    "草稿不放任務識別、分表連結、送出說明或收件者個資，系統會另行加入適用資訊。"
    "若收到 Python 格式或功能驗證回饋，修正指定位置並重新輸出完整 JSON，保留其餘已確認需求。"
)


def schema_for_mode(mode):
    schema = describe_keywords(KEYWORD_TABLE)
    schema["properties"]["mode"] = {
        "type": "string", "enum": [mode], "description": "使用者已確認的模式",
    }
    properties = schema["properties"]
    if mode == "quick":
        properties.pop("workflow")
    else:
        schema["required"].append("workflow")
        properties["rows"]["minItems"] = 1
        workflow = properties["workflow"]
        if mode == "submit":
            workflow["properties"].pop("minutes")
        else:
            workflow["required"].append("minutes")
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


def validate_config(config, mode, approved_statistics=None):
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
def session_lock(directory):
    # OS releases the lock when the process exits, including after interruption.
    with (directory / ".lock").open("a+b") as handle:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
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


def checked_plan(plan):
    error = next(Draft202012Validator(PLANNING_SCHEMA).iter_errors(plan), None)
    if error:
        raise ValueError(f"{error.json_path}：{error.message}")
    if not plan["plan"].strip():
        raise ValueError("$.plan 必須說明目前規劃")
    statistics_signature(plan["statistics"])


def planning_prompt(draft, gui):
    if gui:
        if draft["questions"]:
            return "請回答上面的問題，再按「送出回覆或提問」。"
        if draft["unsupported"]:
            return "可以繼續提問或調整方案；準備好後，點「確認方案並開始建表」核對限制。"
        return "可以繼續提問或調整方案；準備好後，點「確認方案並開始建表」。"
    if draft["questions"]:
        return "請回答上面的問題，或輸入「暫停」稍後接續。"
    confirm = "若同意方案及所列限制，請輸入「確認」" if draft["unsupported"] else "若同意方案，請輸入「確認」"
    return confirm + "；也可繼續提問，或輸入「暫停」。"


def plan_interactively(client, state, save, capability, *, resuming=False, gui=False):
    shown_turn = None
    while "approvedPlan" not in state:
        if state.get("planTurn") != len(state["userTurns"]) or "statistics" not in (state.get("draft") or {}):
            messages = [("user", json.dumps({
                "mode": state["mode"], "使用者原話（依時間順序）": state["userTurns"],
                "上次方案（保留未變更設定，避免重複建議）": state.get("draft") or (
                    (state.get("priorPlanHistory") or [state.get("priorApprovedPlan")])[-1]),
            }, ensure_ascii=False))]
            state["draft"] = validated_response(
                client, "planning", "\n".join((PLANNER, capability, MODE_GUIDANCE, SPLIT, WORKFLOW_KNOWLEDGE)), messages,
                PLANNING_SCHEMA, checked_plan, state, save,
            )
            state["planTurn"] = len(state["userTurns"])
            state.setdefault("planHistory", []).append(state["draft"])
            save()
        draft = state["draft"]
        if state["planTurn"] != shown_turn:
            history = state.get("planHistory", [])
            previous = (history[-2] if len(history) > 1 else
                        (state.get("priorPlanHistory") or [None])[-1])
            print_plan(draft, previous if shown_turn is not None or (
                state.get("revisionOf") and len(history) == 1 and not resuming
            ) else None)
            shown_turn = state["planTurn"]
        answer = input("\n" + planning_prompt(draft, gui) + "\n> ").strip()
        if answer == "暫停":
            return False
        if answer == "確認":
            if draft["questions"]:
                print("請先回答尚未確認的問題，再確認方案。")
                continue
            state["approvedPlan"] = draft["plan"]
            state["approvedStatistics"] = draft["statistics"]
            state["acceptedUnsupported"] = list(draft["unsupported"])
            save()
        elif answer:
            state["userTurns"].append(answer)
            save()
    return True


def print_plan(draft, previous):
    if draft.get("answer", "").strip():
        print("\n提問回復\n" + draft["answer"].strip())
    if previous is None:
        print("\n目前規劃\n" + draft["plan"])
    elif draft["plan"] != previous.get("plan") and draft.get("changes", "").strip():
        print("\n方案更新\n" + draft["changes"].strip())
    elif draft["plan"] != previous.get("plan") and "changes" not in draft:
        print("\n目前規劃\n" + draft["plan"])
    for field, label in (("unsupported", "目前無法支援"), ("suggestions", "可選改善（預設不套用）"),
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
            if not source.get("approvedPlan") or not source.get("config") or not source.get("artifact"):
                raise ValueError("請選擇已確認方案並產生 Apps Script 的任務")
            if args.mode and args.mode != source["mode"]:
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
            mode = choices.get(input("選擇模式 1、2 或 3\n> ").strip())
            if mode is None:
                raise ValueError("請選擇 1、2 或 3")
        else:
            mode = args.mode
        run_id = uuid4().hex
        directory = OUTPUTS / run_id
        directory.mkdir(parents=True)
        state = {"runId": run_id, "mode": mode, "userTurns": [request]}
        if source:
            state.update(revisionOf=source["runId"], priorApprovedPlan=source["approvedPlan"],
                         userTurns=[*source["userTurns"], request],
                         priorPlanHistory=[*source.get("priorPlanHistory", []), *source.get("planHistory", [])])
            if not source.get("planHistory") and source.get("draft"):
                state["priorPlanHistory"].append(source["draft"])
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


def post_build_chat(directory, state, args):
    if not state.get("config") or not completed_receipt(directory, state):
        raise ValueError("此任務尚未完成建表")
    question = input("請輸入回覆或提問\n> ").strip()
    if not question:
        raise ValueError("請輸入要送出的內容")
    history_path = directory / "post-build-chat.jsonl"
    history = [parse_json(line) for line in history_path.read_text(encoding="utf-8").splitlines()
               if line.strip()] if history_path.is_file() else []
    config = {key: value for key, value in state["config"].items() if key != "rows"}
    schema = {"type": "object", "properties": {"answer": {"type": "string", "minLength": 1}},
              "required": ["answer"], "additionalProperties": False}
    prompt = ("你是這份已建試算表的使用助手。用繁體中文直接回答，不重述未變動的設定。"
              "只依已核准方案和設定說明操作，不聲稱讀取過即時試算表或已執行任何修改。"
              "若使用者要求在同一模式改表，可先提出可行做法，並說明要套用時請按「重新修改」另建新版。"
              "離題時簡短回到表格主題。\n"
              f"目前模式：{MODES[state['mode']][0]}。\n{MODE_GUIDANCE}\n{SPLIT}")
    request = json.dumps({"已核准方案": state.get("approvedPlan", ""),
                          "建表設定": config, "最近的建表後對話": history[-12:],
                          "使用者最新訊息": question}, ensure_ascii=False)

    def validate(value):
        if not Draft202012Validator(schema).is_valid(value) or not value["answer"].strip():
            raise ValueError("請提供有效的 answer 文字")

    client = Client(read_key(args), directory / "calls")
    answer = validated_response(client, "post-build-chat", prompt, [("user", request)],
                                schema, validate, {}, lambda: None)["answer"].strip()
    with history_path.open("a", encoding="utf-8") as history_file:
        history_file.write(json.dumps({"user": question, "answer": answer}, ensure_ascii=False) + "\n")
    print("\n提問回復\n" + answer, flush=True)


def run_session(directory, args):
    state_path = directory / "session.json"
    state = parse_json(state_path.read_text(encoding="utf-8"))
    mode = state["mode"]
    if args.mode and args.mode != mode:
        raise ValueError("續跑時須保留原本選擇的模式")
    if args.post_build_chat:
        return post_build_chat(directory, state, args)

    def save():
        write_state(state_path, state)

    if "config" not in state:
        client = Client(read_key(args), directory / "calls")
        label, description = MODES[mode]
        capability = f"已選定 {mode}（{label}）。{description}"
        if not plan_interactively(client, state, save, capability, resuming=bool(args.resume), gui=args.gui):
            return
        schema = schema_for_mode(mode)
        generation_capability = capability + ("\n" + SPLIT if mode != "quick" else "")
        prompt = SYSTEM + "\n" + GENERATOR + "\n" + generation_capability + "\n欄位用途\n" + keyword_guide(schema)
        messages = [("user", json.dumps({
            "mode": mode, "使用者原話": state["userTurns"], "已確認方案": state["approvedPlan"],
            "使用者已接受不實作的限制": state.get("acceptedUnsupported", []),
            **({"核准的統計清單": state["approvedStatistics"]} if "approvedStatistics" in state else {}),
            **({"原核准方案（僅供比對）": state["priorApprovedPlan"]} if "priorApprovedPlan" in state else {}),
        }, ensure_ascii=False))]
        state["config"] = validated_response(
            client, "config", prompt, messages, schema,
            lambda value: validate_config(value, mode, state.get("approvedStatistics")), state, save,
        )
        save()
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
        if state["config"].get("workflow", {}).get("submissionActor") == "assignee":
            raise ValueError("填寫者自行送出請使用 --deploy-web")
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
    parser.add_argument("--mode", choices=MODES, help="省略時由使用者選擇")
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
