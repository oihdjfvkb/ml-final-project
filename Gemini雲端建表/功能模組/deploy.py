"""Deploy a generated project to Google Apps Script using a user OAuth token."""

import argparse
import json
import os
import re
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from keywords import submission_permissions


API = "https://script.googleapis.com/v1"
ACCESS_LEVELS = ("MYSELF", "DOMAIN", "ANYONE")


class GoogleAPIError(ValueError):
    def __init__(self, method, path, code):
        super().__init__(f"Google Apps Script API {method} {path} 回傳 HTTP {code}")
        self.code = code
        self.path = path


def google_request(token, method, path, payload=None, timeout=60):
    request = Request(API + path, method=method,
                      headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                      data=json.dumps(payload).encode("utf-8") if payload is not None else None)
    try:
        with urlopen(request, timeout=timeout) as response:
            return json.load(response)
    except HTTPError as error:
        raise GoogleAPIError(method, path, error.code) from error


def initialize_until_ready(token, state, save):
    deadline = time.monotonic() + 900
    path = "/scripts/" + state["deploymentId"] + ":run"
    while (remaining := deadline - time.monotonic()) > 0:
        try:
            operation = google_request(token, "POST", path, {
                "function": "createGeneratedSpreadsheet", "devMode": False,
            }, timeout=min(60, remaining))
        except (GoogleAPIError, OSError) as error:
            if isinstance(error, GoogleAPIError) and error.code not in {408, 429, 500, 502, 503, 504}:
                raise
            print("初始化回應中斷，將以同一部署讀取 checkpoint", flush=True)
        else:
            error = operation.get("error")
            if error:
                detail = next((value["errorMessage"] for value in error.get("details", [])
                               if "errorMessage" in value), error.get("message", "初始化失敗"))
                if error.get("code") != 4 and not any(word in detail.lower() for word in (
                    "execution time", "timed out", "timeout", "逾時", "執行時間", "無法取得鎖定",
                )):
                    raise ValueError(f"Web App 已部署，初始化失敗：{detail}")
                print(f"初始化暫停：{detail}，將讀取 checkpoint", flush=True)
            else:
                progress = operation.get("response", {}).get("result")
                if operation.get("done") and isinstance(progress, dict) and progress.get("jobId"):
                    previous = state.get("initializationProgress", {})
                    if previous.get("jobId", progress["jobId"]) != progress["jobId"]:
                        raise ValueError("Google 回傳的初始化工作 ID 不一致")
                    state["initializationProgress"] = progress
                    count = progress.get("count")
                    if (progress.get("done") is True and progress.get("masterUrl")
                            and type(count) is int and count == progress.get("nextGroup")):
                        state["initialization"] = progress
                        save()
                        return
                    save()
                    print(f"初始化已完成 {progress.get('nextGroup', 0)} 份分表，繼續處理", flush=True)
        time.sleep(max(0, min(3, deadline - time.monotonic())))
    raise ValueError("本次等待已達 15 分鐘，初始化尚未確認完成。用同一輸出資料夾重新執行部署指令可續接。")


def deploy_web_app(directory, access="MYSELF", prepared_script_id=None, initialize=False):
    config = json.loads((directory / "config.json").read_text(encoding="utf-8"))
    flow = config.get("workflow", {})
    if submission_permissions(flow)[0] or flow.get("accessWindows"):
        raise ValueError("填寫者自行送出或分表時間限制請使用 Gemini 建表入口的 --deploy-web")
    token = os.environ.get("APPS_SCRIPT_ACCESS_TOKEN", "").strip()
    if not token:
        raise ValueError("請設定具備 script.projects、script.deployments 權限的使用者 OAuth access token")
    run_token = os.environ.get("APPS_SCRIPT_RUN_TOKEN", "").strip()
    if initialize and (not prepared_script_id or not run_token):
        raise ValueError("自動初始化需要 --prepared-script-id 和 APPS_SCRIPT_RUN_TOKEN")
    if prepared_script_id and not re.fullmatch(r"[A-Za-z0-9_-]+", prepared_script_id):
        raise ValueError("Apps Script 專案 ID 格式錯誤")
    source = (directory / "Code.gs").read_text(encoding="utf-8")
    title = config["title"]
    manifest = {"timeZone": "Asia/Taipei", "runtimeVersion": "V8",
                "webapp": {"access": access, "executeAs": "USER_DEPLOYING"}}
    if prepared_script_id:
        manifest["executionApi"] = {"access": "MYSELF"}
    state_path = directory / "deployment.json"
    state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.exists() else {"access": access}
    if state["access"] != access:
        raise ValueError(f"這份產物的部署權限已指定為 {state['access']}")
    if state.get("preparedScriptId") != prepared_script_id and state_path.exists():
        raise ValueError("這份產物已綁定其他部署設定")

    def save():
        temporary = state_path.with_suffix(".tmp")
        temporary.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        temporary.replace(state_path)

    if "scriptId" not in state:
        if prepared_script_id:
            state["preparedScriptId"] = prepared_script_id
            state["scriptId"] = prepared_script_id
        else:
            project = google_request(token, "POST", "/projects", {"title": title})
            state["scriptId"] = project["scriptId"]
        save()
    path = "/projects/" + state["scriptId"]
    if "versionNumber" not in state:
        google_request(token, "PUT", path + "/content", {"files": [
            {"name": "Code", "type": "SERVER_JS", "source": source},
            {"name": "appsscript", "type": "JSON", "source": json.dumps(manifest)},
        ]})
        version = google_request(token, "POST", path + "/versions", {"description": "Python generated"})
        state["versionNumber"] = version["versionNumber"]
        save()
    if "deploymentId" not in state:
        deployment = google_request(token, "POST", path + "/deployments", {
            "versionNumber": state["versionNumber"], "manifestFileName": "appsscript",
            "description": "Python generated Web App",
        })
        state["deploymentId"] = deployment["deploymentId"]
        save()
    if "url" not in state:
        deployment = google_request(token, "GET", path + "/deployments/" + state["deploymentId"])
        url = next((point["webApp"]["url"] for point in deployment.get("entryPoints", [])
                    if point.get("entryPointType") == "WEB_APP" and point.get("webApp", {}).get("url")), None)
        if not url:
            raise ValueError(f"Google 尚未回傳 Web App 網址，部署 ID 已存於 {state_path}")
        state["url"] = url
        save()
    if initialize and "initialization" not in state:
        initialize_until_ready(run_token, state, save)
    if initialize:
        progress = state["initialization"]
        print(f"初始化完成，工作 {progress['jobId']}，分表 {progress['count']} 份", flush=True)
        print(f"總表 {progress['masterUrl']}", flush=True)
    return state["url"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="部署已產生的 Apps Script Web App")
    parser.add_argument("directory", type=Path)
    parser.add_argument("--access", choices=ACCESS_LEVELS, default="MYSELF")
    parser.add_argument("--prepared-script-id", help="可覆寫的專用 Apps Script 專案 ID，須事先連結 OAuth 用的標準 Cloud 專案")
    parser.add_argument("--initialize", action="store_true", help="部署後呼叫初始化函式建立試算表")
    args = parser.parse_args()
    try:
        print(deploy_web_app(args.directory, args.access, args.prepared_script_id, args.initialize))
    except (OSError, ValueError) as error:
        parser.exit(1, f"部署失敗：{error}\n")
