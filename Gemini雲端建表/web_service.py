import json
import os
import re
import secrets
import shutil
import threading
from datetime import datetime, timedelta, timezone
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

from gemini import Client
from main import ( 
    MODES,
    MODE_DETAILS,
    mode_for_new_task,
    refresh_plan,
    answer_post_build_question,
    build_project,
    completed_receipt,
    generate_build_config,
    google_error_message,
    require_approved_invitation,
    parse_json,
    read_key,
    read_post_build_chat,
    revision_state,
    session_lock,
    write_state,
)
from cloud import GoogleAPIError, provision_project, publish, validate_web_callback
from 簡易入口 import clickable_google_url, deployment_review, local_usage_guide
from invitation_review import format_invitation_review
from web_auth import get_user_authorization

HERE = Path(__file__).resolve().parent
OUTPUTS = HERE / "outputs"
KEY_FILE = HERE / ".evn"


def _api_key() -> str:
    args = SimpleNamespace(free_tier=False, paid_tier=True, key_file=KEY_FILE)
    return read_key(args) 


def get_task_dir(user_id: str, run_id: str, *, include_deleted=False) -> Path:
    if not user_id.isalnum() or not run_id.isalnum():
        raise ValueError("無效的任務識別碼")
    path = (OUTPUTS / user_id / run_id).resolve()
    if path.parent != (OUTPUTS / user_id).resolve():
        raise ValueError("非法路徑存取")
    if not include_deleted and (path / "web-deleted.json").exists():
        raise FileNotFoundError("找不到任務")
    return path


def task_title(state):
    return (state.get("taskTitle") or state.get("fileTitle")
            or (state.get("config") or {}).get("title") or state["userTurns"][0].splitlines()[0])


def rename_task(user_id, run_id, title):
    title = title.strip() if isinstance(title, str) else ""
    if not title or len(title) > 120 or any(ord(char) < 32 for char in title):
        raise ValueError("請輸入 1 至 120 字的任務名稱")
    directory = get_task_dir(user_id, run_id)
    session_file = directory / "session.json"
    if not session_file.is_file():
        raise FileNotFoundError("找不到任務")
    with session_lock(directory):
        state = parse_json(session_file.read_text(encoding="utf-8"))
        state["taskTitle"] = title
        write_state(session_file, state)
    return title


def delete_task(user_id, run_id):
    directory = get_task_dir(user_id, run_id, include_deleted=True)
    with session_lock(directory.parent, blocking=True):
        marker = directory / "web-deleted.json"
        if not directory.is_dir() or (not marker.exists() and not (directory / "session.json").is_file()):
            raise FileNotFoundError("找不到任務")
        if not marker.exists():
            with session_lock(directory):
                progress_file = directory / "web-progress.json"
                progress = parse_json(progress_file.read_text(encoding="utf-8")) if progress_file.is_file() else {}
                if progress.get("status") == "running":
                    raise ValueError("任務正在建表，請等目前流程結束再刪除")
                preferences = feedback_preferences(directory)
                preferences["completedCount"] = completed_task_count(directory.parent, preferences)
                preferences["dismissedRuns"] = [item for item in preferences.get("dismissedRuns", []) if item != run_id]
                write_state(directory.parent / "feedback-preferences.json", preferences)
                write_state(marker, {"deleted": True})
        shutil.rmtree(directory)


def list_user_tasks(user_id: str) -> list[dict]:
    user_dir = OUTPUTS / user_id
    if not user_dir.is_dir():
        return []
    tasks = []
    for folder in sorted(user_dir.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
        session_file = folder / "session.json"
        if folder.is_dir() and session_file.is_file() and not (folder / "web-deleted.json").exists():
            try:
                state = parse_json(session_file.read_text(encoding="utf-8"))
                tasks.append({
                    "runId": state["runId"],
                    "mode": state["mode"],
                    "modeLabel": MODE_DETAILS.get(state["mode"], ("未知",))[0],
                    "title": task_title(state),
                    "completed": (folder / "web-completion.json").is_file(),
                })
            except Exception:
                continue
    return tasks


def create_task(user_id: str, mode: str, request_text: str) -> dict:
    mode = mode_for_new_task(mode)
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
    
    return run_planning_turn(user_id, run_id)


def reply_task(user_id: str, run_id: str, message: str) -> dict:
    message = message.strip()
    if not message:
        raise ValueError("回覆內容不可空白")
    directory = get_task_dir(user_id, run_id)
    state_path = directory / "session.json"
    with session_lock(directory):
        backup_text = state_path.read_text(encoding="utf-8")
        state = parse_json(backup_text)
        if completed_receipt(directory, state):
            client = Client(_api_key(), directory / "calls")
            answer_post_build_question(directory, state, message, client)
            return format_task_response(directory, state)
        progress_path = directory / "web-progress.json"
        if progress_path.is_file() and parse_json(progress_path.read_text(encoding="utf-8")).get("status") == "running":
            raise ValueError("目前正在準備建表，請等候完成後再修改。")
        if any(state.get(key) for key in ("provisionedProject", "cloud", "webCallbackSecret", "sharedQuick")):
            raise ValueError("此任務已確認建表，請先完成目前任務，再提問或重新修改。")
        limits = (state.get("draft") or {}).get("unsupported", [])
        stop_message = re.fullmatch(r"(?:請|先)?(?:結束|停止|暫停|取消)(?:這次|這個|此)?(?:建表|建立表格|建表任務)(?:了|吧|即可)?[。！!\s]*", message)
        if stop_message:
            state["userTurns"].append(message)
            state["projectPaused"] = True
            write_state(state_path, state)
            return format_task_response(directory, state)
        if message in ("接受限制並繼續建表", "暫停此專案建表") and limits:
            state["limitationsAccepted"] = list(limits) if message == "接受限制並繼續建表" else []
            state["projectPaused"] = message == "暫停此專案建表"
            write_state(state_path, state)
            return format_task_response(directory, state)
        state.pop("projectPaused", None)
        if message == "確認信件" and state["mode"] != "quick":
            invitation = (state.get("draft") or {}).get("invitation")
            if not invitation:
                raise ValueError("尚無可確認的邀請信，請先補充需求並產生方案。")
            state["confirmedInvitation"] = invitation
            write_state(state_path, state)
            return format_task_response(directory, state)
        state["userTurns"].append(message)
        write_state(state_path, state)
        try:
            run_planning_turn(user_id, run_id, locked=True)
            state = parse_json(state_path.read_text(encoding="utf-8"))
            for key in ("approvedPlan", "approvedStatistics", "approvedInvitation", "acceptedUnsupported", "config", "artifact"):
                state.pop(key, None)
            write_state(state_path, state)
            _set_progress(directory, "draft", "")
            return format_task_response(directory, state)
        except Exception:
            # 保留呼叫紀錄，將任務還原到本次回覆前，讓使用者重試。
            write_state(state_path, parse_json(backup_text))
            raise


def revise_task(user_id: str, run_id: str, message: str) -> dict:
    """Create a revision in this account, keeping the completed original intact."""
    source_directory = get_task_dir(user_id, run_id)
    with session_lock(source_directory):
        source = parse_json((source_directory / "session.json").read_text(encoding="utf-8"))
        if not completed_receipt(source_directory, source):
            raise ValueError("請先完成建表，再重新修改。")
        new_run_id = uuid4().hex
        state = revision_state(source_directory, source, new_run_id, message)
        directory = get_task_dir(user_id, new_run_id)
        directory.mkdir(parents=True, exist_ok=False)
        write_state(directory / "session.json", state)
    try:
        return run_planning_turn(user_id, new_run_id)
    except Exception as error:
        _set_progress(directory, "error", f"新版方案尚未產生：{error}。可在此任務補充需求後重試。")
        return format_task_response(directory, parse_json((directory / "session.json").read_text(encoding="utf-8")))


def run_planning_turn(user_id: str, run_id: str, *, locked=False) -> dict:
    directory = get_task_dir(user_id, run_id)
    state_path = directory / "session.json"
    with nullcontext() if locked else session_lock(directory):
        state = parse_json(state_path.read_text(encoding="utf-8"))

        def save():
            write_state(state_path, state)

        client = Client(_api_key(), directory / "calls")
        refresh_plan(client, state, save)
        return format_task_response(directory, state)


def format_task_response(directory: Path, state: dict) -> dict:
    progress_file = directory / "web-progress.json"
    progress = parse_json(progress_file.read_text(encoding="utf-8")) if progress_file.is_file() else {}
    progress.pop("secret", None)
    if (progress.get("status") == "error" and state.get("fileTitle") and state.get("artifact")
            and progress.get("message") == google_error_message(GoogleAPIError("POST", "/projects", 403))):
        # Older tasks saved the friendly message without the HTTP status.
        progress.setdefault("recovery", "apps_script_access")
    if (progress.get("status") == "error" and state.get("fileTitle") and state.get("artifact")
            and (state.get("cloud") or state.get("provisionedProject"))):
        progress.setdefault("recovery", "deployment")
    receipt_file = directory / "web-completion.json"
    completion = parse_json(receipt_file.read_text(encoding="utf-8")) if receipt_file.is_file() else None
    stamp = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H%M%S")
    default_title = ((state.get("config") or {}).get("title") or state["userTurns"][0][:20]) + " " + stamp
    completed = completed_receipt(directory, state)
    can_edit = not any(state.get(key) for key in ("cloud", "provisionedProject", "webCallbackSecret", "sharedQuick"))
    invitation = (state.get("draft") or {}).get("invitation") if state["mode"] != "quick" else None

    return {
        "runId": state["runId"],
        "title": task_title(state),
        "mode": state["mode"],
        "requestedMode": state.get("requestedMode", state["mode"]),
        "userTurns": state["userTurns"],
        "draft": state.get("draft"),
        "invitationReview": format_invitation_review(invitation) if invitation else "",
        "invitationConfirmed": bool(invitation) and invitation == state.get("confirmedInvitation"),
        "defaultTitle": state.get("fileTitle") or default_title,
        "progress": progress,
        "completion": completion,
        "feedbackReminder": feedback_reminder(directory, completion),
        "projectPaused": state.get("projectPaused", False),
        "limitationsAccepted": state.get("limitationsAccepted", []),
        "reviewText": deployment_review(state["config"]) if state.get("config") else None,
        "reviewId": state.get("artifact"),
        "canRevise": can_edit,
        "canReply": can_edit or completed,
        "canCreateRevision": completed,
        "postBuildChat": read_post_build_chat(directory) if completed else [],
    }


def feedback_preferences(directory):
    path = directory.parent / "feedback-preferences.json"
    return parse_json(path.read_text(encoding="utf-8")) if path.is_file() else {}


def completed_task_count(user_directory, preferences):
    receipts = list(user_directory.glob("*/web-completion.json"))
    highest = 0
    for path in receipts:
        receipt = parse_json(path.read_text(encoding="utf-8"))
        ordinal = receipt.get("feedbackOrdinal")
        if type(ordinal) is int and ordinal > highest:
            highest = ordinal
    return max(preferences.get("completedCount", 0), len(receipts), highest)


def feedback_reminder(directory, completion):
    ordinal = (completion or {}).get("feedbackOrdinal")
    if type(ordinal) is not int or ordinal <= 0 or (ordinal not in (1, 3) and ordinal % 5 != 0):
        return None
    preferences = feedback_preferences(directory)
    if preferences.get("disabled") or directory.name in preferences.get("dismissedRuns", []):
        return None
    return {"required": ordinal == 1}


def dismiss_feedback_reminder(user_id, run_id, opened, disable):
    directory = get_task_dir(user_id, run_id)
    receipt = directory / "web-completion.json"
    if not receipt.is_file():
        raise ValueError("此任務尚未完成建表")
    with session_lock(directory.parent, blocking=True):
        completion = parse_json(receipt.read_text(encoding="utf-8"))
        reminder = feedback_reminder(directory, completion)
        if reminder is None:
            return
        if reminder["required"] and (not opened or disable):
            raise ValueError("請先開啟回饋表單")
        preferences = feedback_preferences(directory)
        preferences.setdefault("dismissedRuns", []).append(run_id)
        if disable:
            preferences["disabled"] = True
        write_state(directory.parent / "feedback-preferences.json", preferences)


def _set_progress(directory: Path, status: str, message: str, **extra):
    payload = {"status": status, "message": message, **extra}
    write_state(directory / "web-progress.json", payload)


def start_async_build(user_id, run_id, file_title, callback_url_template, *,
                      accepted_unsupported=False, reviewed=False, review_id=None, owner_email=""):
    """Prepare a reviewable build, or deploy the exact artifact the user reviewed."""
    if not shutil.which("node"):
        raise ValueError("伺服器環境缺少 Node.js，無法驗證與生成 Apps Script")

    directory = get_task_dir(user_id, run_id)
    state_path = directory / "session.json"
    with session_lock(directory):
        state = parse_json(state_path.read_text(encoding="utf-8"))
        draft = state.get("draft") or {}
        if state.get("projectPaused"):
            raise ValueError("此專案已暫停，請先調整需求或選擇繼續建表。")
        if draft.get("unsupported") and state.get("limitationsAccepted") != draft["unsupported"]:
            raise ValueError("請先單獨確認是否願意接受限制並繼續建表。")
        if not draft or draft.get("questions"):
            raise ValueError("請先產生方案並回答尚未確認的問題。")
        if state["mode"] != "quick" and (
            not draft.get("invitation") or draft["invitation"] != state.get("confirmedInvitation")
        ):
            raise ValueError("請先核對並確認目前版本的邀請信。")
        progress_path = directory / "web-progress.json"
        progress = parse_json(progress_path.read_text(encoding="utf-8")) if progress_path.is_file() else {}
        if progress.get("status") in ("running", "awaiting_auth", "completed"):
            raise ValueError("此任務已開始建表，請查看目前進度。")

        if reviewed:
            if not review_id or state.get("artifact") != review_id or not state.get("config"):
                raise ValueError("建表設定尚未產生或已有更新，請重新核對。")
            require_approved_invitation(state)
            title = file_title.strip()
            if not title or len(title) > 160 or any(ord(char) < 32 for char in title):
                raise ValueError("檔名須為 1～160 字，不可含控制字元")
            if state.get("fileTitle") and state["fileTitle"] != title:
                raise ValueError("部署已開始，請沿用此任務的檔名。")
            if (state.get("cloud") or {}).get("webAppUrl") and not state.get("webCallbackSecret"):
                raise ValueError("此舊版部署沒有網站完成通知設定，請建立新任務。")
            shared_url = os.environ.get("SHARED_QUICK_WEB_APP_URL", "").strip()
            if state["mode"] == "quick" and shared_url and not (
                state.get("cloud") or state.get("provisionedProject") or state.get("webCallbackSecret")
            ):
                if not re.fullmatch(r"https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec", shared_url):
                    raise ValueError("共用建表網頁網址設定不正確。")
                if not os.environ.get("SHARED_QUICK_KEY") or not owner_email:
                    raise ValueError("共用建表需要網站驗證金鑰及已登入的 Google 信箱。")
                ticket = secrets.token_urlsafe(32)
                state["sharedQuick"] = {"ticket": ticket, "owner": owner_email.strip().casefold()}
                state["fileTitle"] = title
                write_state(state_path, state)
                launch_url = shared_url + "?" + urlencode({"u": user_id, "r": run_id, "ticket": ticket})
                _set_progress(directory, "awaiting_auth", "請前往 Google 授權並建立單表。",
                              launchUrl=launch_url, reviewText=deployment_review(state["config"]))
                return
            callback_secret = state.get("webCallbackSecret") or secrets.token_urlsafe(24)
            callback_url = callback_url_template.replace("__SECRET__", callback_secret)
            validate_web_callback(callback_url)
            authorization = get_user_authorization(user_id, expected_email=owner_email)
            state["webCallbackSecret"] = callback_secret
            state["fileTitle"] = title
        else:
            if draft.get("unsupported") and not accepted_unsupported:
                raise ValueError("請先確認是否接受方案列出的限制。")
            if any(state.get(key) for key in ("webCallbackSecret", "provisionedProject", "cloud", "sharedQuick")):
                raise ValueError("此任務已開始部署，請使用原設定重試。")
        write_state(state_path, state)
        _set_progress(directory, "running", "正在部署 Apps Script…" if reviewed else "正在準備建表設定…")

    def worker():
        try:
            with session_lock(directory):
                st = parse_json(state_path.read_text(encoding="utf-8"))
                def save():
                    write_state(state_path, st)

                if not reviewed:
                    if "config" not in st:
                        st["approvedPlan"] = st["draft"]["plan"]
                        if st["mode"] != "quick":
                            st["approvedInvitation"] = st["confirmedInvitation"]
                        st["approvedStatistics"] = st["draft"]["statistics"]
                        st["acceptedUnsupported"] = list(st["draft"]["unsupported"])
                        save()
                        client = Client(_api_key(), directory / "calls")
                        generate_build_config(client, st, save)
                    require_approved_invitation(st)
                    if "artifact" not in st:
                        artifact = build_project(st["config"], output_root=directory)
                        st["artifact"] = artifact.name
                        save()
                    _set_progress(directory, "review", "請核對實際建表設定，再確認檔名與部署。")
                    return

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
                        browser_init=True, authorization=authorization, web_callback=callback_url
                    )

                launch_url = existing["webAppUrl"] + "?" + urlencode({"localCallback": callback_url})
                _set_progress(
                    directory,
                    "awaiting_auth",
                    "部署完成！請開啟 Google 建表頁，依提示完成授權與初始化。",
                    launchUrl=launch_url,
                    reviewText=deployment_review(st["config"]),
                    secret=callback_secret,
                )
        except GoogleAPIError as err:
            if reviewed and err.code == 403:
                _set_progress(directory, "error", "Google 拒絕這次 Apps Script 部署。",
                              recovery="apps_script_access")
            else:
                _set_progress(directory, "error", google_error_message(err),
                              **({"recovery": "deployment"} if reviewed else {}))
        except Exception as err:
            _set_progress(directory, "error", f"建表失敗：{err}")

    threading.Thread(target=worker, daemon=True).start()


def shared_quick_request(user_id, run_id, key, data):
    expected_key = os.environ.get("SHARED_QUICK_KEY", "")
    if not expected_key or not secrets.compare_digest(key.encode(), expected_key.encode()):
        raise PermissionError("無效的共用建表驗證")
    if not isinstance(data, dict):
        raise ValueError("建表要求格式不符")
    directory = get_task_dir(user_id, run_id)
    state_path = directory / "session.json"
    if not state_path.is_file():
        raise FileNotFoundError()
    with session_lock(directory):
        state = parse_json(state_path.read_text(encoding="utf-8"))
        handoff = state.get("sharedQuick") or {}
        ticket, actor = data.get("ticket"), data.get("email")
        if (
            state.get("mode") != "quick" or not handoff or not isinstance(ticket, str)
            or not secrets.compare_digest(ticket.encode(), handoff["ticket"].encode())
            or not isinstance(actor, str) or actor.strip().casefold() != handoff["owner"]
        ):
            raise PermissionError("無法開啟此建表任務")
        receipt = directory / "web-completion.json"
        if receipt.is_file():
            result = parse_json(receipt.read_text(encoding="utf-8"))
            _set_progress(directory, "completed", "試算表已建立完成！", completion=result)
            return {"completion": result}
        config = {**state["config"], "title": state["fileTitle"]}
        if data.get("action") == "load":
            return {"config": config, "guideText": local_usage_guide(config)}
        sheet_id = data.get("sheetId")
        if data.get("action") != "complete" or not isinstance(sheet_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", sheet_id):
            raise ValueError("回傳的建表結果格式不符")
        result = {
            "runId": run_id, "done": True, "count": 0,
            "masterUrl": f"https://docs.google.com/spreadsheets/d/{sheet_id}/edit",
        }
        return {"completion": _save_web_completion(directory, config, result)}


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
    guide_url = result.get("guideUrl")
    if guide_url is not None:
        if not isinstance(guide_url, str):
            raise ValueError("使用說明連結格式不符")
        guide_parts = urlsplit(guide_url)
        if (guide_parts.scheme != "https" or guide_parts.netloc != "drive.google.com"
                or not re.fullmatch(r"/file/d/[A-Za-z0-9_-]+/view", guide_parts.path)):
            raise ValueError("使用說明連結格式不符")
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

    _save_web_completion(directory, config, result)


def _save_web_completion(directory, config, result):
    receipt = directory / "web-completion.json"
    with session_lock(directory.parent, blocking=True):
        if receipt.is_file():
            result = parse_json(receipt.read_text(encoding="utf-8"))
        else:
            if not result.get("guideText"):
                result["guideText"] = local_usage_guide(config)
            preferences = feedback_preferences(directory)
            result["feedbackOrdinal"] = completed_task_count(directory.parent, preferences) + 1
            write_state(receipt, result)
            preferences["completedCount"] = result["feedbackOrdinal"]
            write_state(directory.parent / "feedback-preferences.json", preferences)
        _set_progress(directory, "completed", "試算表已建立完成！", completion=result)
    return result
