import json
import secrets
import shutil
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

from jsonschema import Draft202012Validator

from gemini import Client
from main import ( 
    GENERATOR,
    MODE_GUIDANCE,
    MODES,
    PLANNER,
    PLANNING_SCHEMA,
    SPLIT,
    SYSTEM,
    WORKFLOW_KNOWLEDGE,
    build_project,
    checked_plan,
    google_error_message,
    keyword_guide,
    parse_json,
    read_key,
    schema_for_mode,
    session_lock,
    validate_config,
    validated_response,
    write_state,
)
from cloud import GoogleAPIError, provision_project, publish 
from 簡易入口 import clickable_google_url, deployment_review, local_usage_guide
from web_auth import get_user_authorization

HERE = Path(__file__).resolve().parent
OUTPUTS = HERE / "outputs"
KEY_FILE = HERE / ".evn"


def _api_key() -> str:
    args = SimpleNamespace(free_tier=False, paid_tier=True, key_file=KEY_FILE)
    return read_key(args) 


def get_task_dir(user_id: str, run_id: str) -> Path:
    if not user_id.isalnum() or not run_id.isalnum():
        raise ValueError("無效的任務識別碼")
    path = (OUTPUTS / user_id / run_id).resolve()
    if path.parent != (OUTPUTS / user_id).resolve():
        raise ValueError("非法路徑存取")
    return path


def list_user_tasks(user_id: str) -> list[dict]:
    user_dir = OUTPUTS / user_id
    if not user_dir.is_dir():
        return []
    tasks = []
    for folder in sorted(user_dir.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
        session_file = folder / "session.json"
        if folder.is_dir() and session_file.is_file():
            try:
                state = parse_json(session_file.read_text(encoding="utf-8"))
                title = state.get("fileTitle") or (state.get("config") or {}).get("title") or state["userTurns"][0][:20]
                tasks.append({
                    "runId": state["runId"],
                    "mode": state["mode"],
                    "modeLabel": MODES.get(state["mode"], ("未知",))[0], 
                    "title": title,
                    "completed": (folder / "web-completion.json").is_file(),
                })
            except Exception:
                continue
    return tasks


def create_task(user_id: str, mode: str, request_text: str) -> dict:
    if mode not in MODES:
        raise ValueError("不支援的模式")
    request_text = request_text.strip()
    if not request_text:
        raise ValueError("需求描述不可空白")

    run_id = uuid4().hex
    directory = get_task_dir(user_id, run_id)
    directory.mkdir(parents=True, exist_ok=True)
    state = {"runId": run_id, "mode": mode, "userTurns": [request_text]}
    write_state(directory / "session.json", state)
    #return run_planning_turn(user_id, run_id)
    
    try:
        return run_planning_turn(user_id, run_id)
    except Exception:
        # API 額度用盡或失敗時，直接清除剛建立的半成品資料夾，不保留殘缺資料
        shutil.rmtree(directory, ignore_errors=True)
        raise


def reply_task(user_id: str, run_id: str, message: str) -> dict:
    message = message.strip()
    if not message:
        raise ValueError("回覆內容不可空白")
    directory = get_task_dir(user_id, run_id)
    state_path = directory / "session.json"
    with session_lock(directory):  
        state = parse_json(state_path.read_text(encoding="utf-8"))
        state["userTurns"].append(message)
        write_state(state_path, state)
    #return run_planning_turn(user_id, run_id)
    
    try:
        return run_planning_turn(user_id, run_id)
    except Exception:
        # 若追問時 API 額度到達上限，還原回上一次成功的狀態，不儲存本次失敗對話
        state_path.write_text(backup_text, encoding="utf-8")
        raise


def run_planning_turn(user_id: str, run_id: str) -> dict:
    directory = get_task_dir(user_id, run_id)
    state_path = directory / "session.json"
    with session_lock(directory):
        state = parse_json(state_path.read_text(encoding="utf-8"))
        mode = state["mode"]
        label, description = MODES[mode] 
        capability = f"已選定 {mode}（{label}）。{description}"

        def save():
            write_state(state_path, state)

        client = Client(_api_key(), directory / "calls") 
        messages = [("user", json.dumps({
            "mode": mode,
            "使用者原話（依時間順序）": state["userTurns"],
            "上次方案（保留未變更設定，避免重複建議）": state.get("draft"),
        }, ensure_ascii=False))]

        state["draft"] = validated_response( 
            client,
            "planning",
            "\n".join((PLANNER, capability, MODE_GUIDANCE, SPLIT, WORKFLOW_KNOWLEDGE)), 
            messages,
            PLANNING_SCHEMA, 
            checked_plan,  
            state,
            save,
        )
        state["planTurn"] = len(state["userTurns"])
        state.setdefault("planHistory", []).append(state["draft"])
        save()
        return format_task_response(directory, state)


def format_task_response(directory: Path, state: dict) -> dict:
    progress_file = directory / "web-progress.json"
    progress = parse_json(progress_file.read_text(encoding="utf-8")) if progress_file.is_file() else {}
    receipt_file = directory / "web-completion.json"
    completion = parse_json(receipt_file.read_text(encoding="utf-8")) if receipt_file.is_file() else None
    stamp = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H%M%S")
    default_title = ((state.get("config") or {}).get("title") or state["userTurns"][0][:20]) + " " + stamp

    return {
        "runId": state["runId"],
        "mode": state["mode"],
        "userTurns": state["userTurns"],
        "draft": state.get("draft"),
        "defaultTitle": state.get("fileTitle") or default_title,
        "progress": progress,
        "completion": completion,
        "reviewText": deployment_review(state["config"]) if state.get("config") else None, 
    }


def _set_progress(directory: Path, status: str, message: str, **extra):
    payload = {"status": status, "message": message, **extra}
    write_state(directory / "web-progress.json", payload)


def start_async_build(user_id: str, run_id: str, file_title: str, callback_url_template: str):
    """背景執行：確認方案 -> 產生 Code.gs -> 建立 Apps Script -> 部署 Web App"""
    if not shutil.which("node"): 
        raise ValueError("伺服器環境缺少 Node.js，無法驗證與生成 Apps Script")

    directory = get_task_dir(user_id, run_id)
    state_path = directory / "session.json"
    state = parse_json(state_path.read_text(encoding="utf-8"))
    draft = state.get("draft") or {}
    if not draft:
        raise ValueError("此任務尚未成功產生 AI 規劃方案（可能先前因連線或額度中斷），請先送出需求產生方案，或建立新任務。")
    if draft.get("questions"):
        raise ValueError("請先回答方案中列出的問題，再確認建表")

    title = file_title.strip()
    if not title or len(title) > 160 or any(ord(c) < 32 for c in title):
        raise ValueError("檔名須為 1～160 字，不可含控制字元")

    # 先取得並刷新使用者 Token，避免進背景執行緒後才發現過期
    authorization = get_user_authorization(user_id)
    callback_secret = secrets.token_urlsafe(24)
    _set_progress(directory, "running", "正在確認方案並生成程式碼...", secret=callback_secret)

    def worker():
        try:
            with session_lock(directory):
                st = parse_json(state_path.read_text(encoding="utf-8"))
                def save():
                    write_state(state_path, st)

                st["fileTitle"] = title
                if "approvedPlan" not in st:
                    st["approvedPlan"] = st["draft"]["plan"]
                    st["approvedStatistics"] = st["draft"]["statistics"]
                    st["acceptedUnsupported"] = list(st["draft"]["unsupported"])
                    save()

                if "config" not in st:
                    _set_progress(directory, "running", "AI 正在轉換正式建表規格...", secret=callback_secret)
                    client = Client(_api_key(), directory / "calls")
                    mode = st["mode"]
                    label, description = MODES[mode]
                    capability = f"已選定 {mode}（{label}）。{description}"
                    schema = schema_for_mode(mode) 
                    gen_cap = capability + ("\n" + SPLIT if mode != "quick" else "")
                    prompt = SYSTEM + "\n" + GENERATOR + "\n" + gen_cap + "\n欄位用途\n" + keyword_guide(schema)  
                    messages = [("user", json.dumps({
                        "mode": mode,
                        "使用者原話": st["userTurns"],
                        "已確認方案": st["approvedPlan"],
                        "使用者已接受不實作的限制": st.get("acceptedUnsupported", []),
                        "核准的統計清單": st["approvedStatistics"],
                    }, ensure_ascii=False))]
                    st["config"] = validated_response(
                        client, "config", prompt, messages, schema,
                        lambda v: validate_config(v, mode, st.get("approvedStatistics")), st, save 
                    )
                    save()

                if "artifact" not in st:
                    _set_progress(directory, "running", "正在打包 Apps Script 專案...", secret=callback_secret)
                    artifact = build_project(st["config"], output_root=directory)
                    st["artifact"] = artifact.name
                    save()

                artifact = directory / st["artifact"]
                existing = st.get("cloud") or {}
                if not existing.get("webAppUrl"):
                    script_id = existing.get("scriptId") or st.get("provisionedProject", {}).get("scriptId")
                    if not script_id:
                        _set_progress(directory, "running", "正在您的 Google 雲端建立 Apps Script 專案...", secret=callback_secret)
                        script_id = provision_project(st, save, authorization=authorization)["scriptId"] 
                    _set_progress(directory, "running", "正在上傳程式並部署 Web App...", secret=callback_secret)
                    existing = publish( 
                        artifact, st, save, script_id, "MYSELF",
                        browser_init=True, authorization=authorization
                    )

                callback_url = callback_url_template.replace("__SECRET__", callback_secret)
                launch_url = existing["webAppUrl"] + "?" + urlencode({"localCallback": callback_url}) 
                _set_progress(
                    directory,
                    "awaiting_auth",
                    "部署完成！請點擊下方按鈕開啟 Google 建表頁完成二次授權與初始化。",
                    launchUrl=launch_url,
                    reviewText=deployment_review(st["config"]),
                    secret=callback_secret,
                )
        except GoogleAPIError as err:
            _set_progress(directory, "error", google_error_message(err)) 
        except Exception as err:
            _set_progress(directory, "error", f"建表失敗：{err}")

    threading.Thread(target=worker, daemon=True).start()


def handle_web_callback(user_id: str, run_id: str, secret: str, result: dict):
    """接收瀏覽器端 Web初始化.gs 完成建表後 POST 回來的總表連結"""
    directory = get_task_dir(user_id, run_id)
    progress = parse_json((directory / "web-progress.json").read_text(encoding="utf-8"))
    if progress.get("secret") != secret:
        raise PermissionError("無效的回傳驗證碼")

    state = parse_json((directory / "session.json").read_text(encoding="utf-8"))
    config = state["config"]
    if config["mode"] == "quick":
        expected = 0
    else:
        idx = next(i for i, col in enumerate(config["columns"]) if col["id"] == config["workflow"]["assigneeColumn"])
        expected = len({row[idx].strip().lower() for row in config["rows"]})

    url = result.get("masterUrl", "")
    if (
        result.get("runId") != state["runId"]
        or result.get("done") is not True
        or type(result.get("count")) is not int
        or result["count"] != expected
        or not isinstance(url, str)
        or not clickable_google_url(url) 
        or urlsplit(url).netloc != "docs.google.com"
    ):
        raise ValueError("回傳的建表結果格式不符")

    if not result.get("guideText"):
        result["guideText"] = local_usage_guide(config) 

    write_state(directory / "web-completion.json", result)
    _set_progress(directory, "completed", "試算表已建立完成！", completion=result)