"""Publish one approved artifact and resume Apps Script initialization."""

import json
import os
import re
from pathlib import Path
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen

from deploy import GoogleAPIError, google_request, initialize_until_ready


AUTH = "https://www.googleapis.com/auth/"
SCRIPT_SCOPES = [AUTH + name for name in (
    "spreadsheets", "drive", "script.send_mail", "script.scriptapp", "userinfo.email",
)]
MANAGEMENT_SCOPES = [AUTH + name for name in ("script.projects", "script.deployments")]


def project_scopes(config, *, file_scoped=False, sheets_api=False):
    # 依建表方式與選用功能決定 Apps Script 專案需要的權限。
    """Single-sheet jobs have no invitation sending actions."""
    scopes = [scope for scope in SCRIPT_SCOPES
              if config.get("mode") != "quick" or scope != AUTH + "script.send_mail"]
    if file_scoped:
        scopes[scopes.index(AUTH + "drive")] = AUTH + "drive.file"
        scopes.append(AUTH + "script.external_request")
    if sheets_api:
        if not file_scoped:
            raise ValueError("Sheets API 縮權須一併使用 drive.file")
        # Installable spreadsheet edit triggers require a Sheets scope even
        # when the rest of the spreadsheet access uses drive.file.
        if not (config.get("autoSort") or config.get("inputBlocks")):
            scopes.remove(AUTH + "spreadsheets")
    return scopes


def use_file_scoped_drive(source):
    return source.replace("DriveApp.", "FileScopedDrive_.").replace(
        "SpreadsheetApp.create(", "FileScopedDrive_.createSpreadsheet(")


def credentials(client_file, *, creation_only=False):
    management = os.environ.get("APPS_SCRIPT_ACCESS_TOKEN", "").strip()
    execution = os.environ.get("APPS_SCRIPT_RUN_TOKEN", "").strip()
    if client_file:
        try:
            from google_auth_oauthlib.flow import InstalledAppFlow
            from oauthlib.oauth2 import OAuth2Error
        except ImportError as error:
            raise ValueError("使用 --oauth-client 前請安裝 google-auth-oauthlib") from error
        config = json.loads(client_file.read_text(encoding="utf-8-sig"))
        if "installed" not in config:
            raise ValueError("--oauth-client 必須是桌面應用程式的 OAuth JSON")
        scopes = MANAGEMENT_SCOPES[:1] if creation_only else MANAGEMENT_SCOPES + SCRIPT_SCOPES + ["openid"]
        flow = InstalledAppFlow.from_client_config(config, scopes, autogenerate_code_verifier=True)
        try:
            user = flow.run_local_server(port=0, timeout_seconds=180,
                                        authorization_prompt_message="請在瀏覽器登入承辦人帳號並授權；如果沒有自動開啟，請開啟以下網址：\n{url}")
        except (OAuth2Error, AttributeError) as error:
            raise ValueError(f"Google OAuth 未完成（{type(error).__name__}）") from error
        return user.token, user.token
    if creation_only and not management:
        raise ValueError("建立空白專案請用 --oauth-client 授權，或設定 APPS_SCRIPT_ACCESS_TOKEN")
    if not creation_only and (not management or not execution):
        raise ValueError("請用 --oauth-client 授權，或設定 APPS_SCRIPT_ACCESS_TOKEN 與 APPS_SCRIPT_RUN_TOKEN")
    return management, execution


def provision_project(state, save, client_file=None, recover_script_id=None, *, authorization=None):
    # 建立或接續 Apps Script 專案，並記錄部署進度。
    """Create a standalone project and persist its ID before any deployment."""
    if state.get("cloud", {}).get("scriptId"):
        raise ValueError("此任務已綁定部署專案，請用 --deploy 續跑")

    saved = state.get("provisionedProject", {})
    # Existing pending tasks keep their original unique title for safe recovery.
    legacy_title = "Gemini 建表 " + state["runId"]
    title = saved.get("title") or (legacy_title if saved.get("status") == "pending" else
                                  state.get("fileTitle") or (state.get("config") or {}).get("title") or "織格 WeaveSheet")
    if saved.get("scriptId"):
        if recover_script_id and recover_script_id != saved["scriptId"]:
            raise ValueError("此任務已記住另一個專案 ID")
        return saved

    if recover_script_id:
        if saved.get("status") != "pending" or not re.fullmatch(r"[A-Za-z0-9_-]+", recover_script_id):
            raise ValueError("只有建立結果未確認時，才能用 --script-id 提供已建立的專案")
        if title != legacy_title:
            raise ValueError("建立結果未確認，因專案名稱可能重複，無法安全辨識要接回的專案。請聯絡管理者處理。")
        token, _ = authorization or credentials(client_file, creation_only=True)
        project = google_request(token, "GET", "/projects/" + recover_script_id)
        if project.get("title") != title or project.get("parentId"):
            raise ValueError("專案名稱與本次任務不符，或該專案已綁定其他檔案")
    else:
        if saved.get("status") == "pending":
            if title != legacy_title:
                raise ValueError(f"上次建立結果未確認。專案「{title}」可能有同名檔案，請聯絡管理者處理。")
            raise ValueError(
                f"上次建立結果未確認。請先在 Drive 查找「{title}」，找到後用 "
                "--create-script-project --script-id 接回原任務"
            )
        token, _ = authorization or credentials(client_file, creation_only=True)
        state["provisionedProject"] = {"title": title, "status": "pending"}
        save()
        try:
            project = google_request(token, "POST", "/projects", {"title": title})
        except GoogleAPIError as error:
            if error.code in {400, 401, 403, 404, 429}:
                state["provisionedProject"]["status"] = "rejected"
                save()
                raise
            raise ValueError(f"{error}。請先在 Drive 核對是否已建立「{title}」。") from error
        except (OSError, ValueError) as error:
            raise ValueError(f"建立專案的回應中斷，請先在 Drive 查找「{title}」。") from error

    script_id = project.get("scriptId")
    if not isinstance(script_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", script_id):
        raise ValueError(f"Google 未回傳有效專案 ID，請先在 Drive 核對「{title}」。")
    if recover_script_id and script_id != recover_script_id:
        raise ValueError("Google 回傳的專案 ID 不符")
    saved = {"title": title, "status": "created", "scriptId": script_id}
    state["provisionedProject"] = saved
    save()
    return saved


def validate_web_callback(url):
    # Web deployments can only embed a callback to the server's specific task route.
    origin = r"https://[A-Za-z0-9.-]+"
    endpoint = r"/api/callback/[A-Za-z0-9]+/[A-Za-z0-9]+/[A-Za-z0-9_-]{32,100}"
    if re.fullmatch(origin + r"(?::[1-9][0-9]{0,4})?" + endpoint, url):
        try:
            urlsplit(url).port
        except ValueError:
            pass
        else:
            return
    raise ValueError("網站完成通知網址格式不正確，請使用 HTTPS 網址。")


def publish(directory, state, save, script_id, access, client_file=None, *, browser_init=False, authorization=None, web_callback=""):
    if browser_init and access != "MYSELF":
        raise ValueError("瀏覽器部署的存取設定不支援")
    if browser_init and web_callback:
        validate_web_callback(web_callback)
    provisioned_id = state.get("provisionedProject", {}).get("scriptId")
    if provisioned_id and provisioned_id != script_id:
        raise ValueError("此任務已建立空白專案，請使用已保存的專案 ID")
    if not script_id or not re.fullmatch(r"[A-Za-z0-9_-]+", script_id):
        raise ValueError("請提供已連結標準 Google Cloud 專案的專用 Apps Script ID")
    cloud = state.setdefault("cloud", {})
    if cloud and (cloud["scriptId"], cloud["access"]) != (script_id, access):
        raise ValueError("同一任務只能續跑原專案與原 Web App 存取設定")
    if cloud and bool(cloud.get("browserInit")) != browser_init:
        raise ValueError("此任務已有不同方式的部署，請沿用原部署方式或建立新任務")
    if browser_init and cloud.get("webAppUrl"):
        return cloud
    config = state["config"]
    if config["mode"] == "quick":
        expected_groups = 0
    else:
        assignee = config["workflow"]["assigneeColumn"]
        index = next(index for index, column in enumerate(config["columns"]) if column["id"] == assignee)
        expected_groups = len({row[index].strip().lower() for row in config["rows"]})

    def verify_initialization():
        if cloud["initialization"]["count"] != expected_groups:
            raise ValueError(f"初始化回報分表數與核准設定不符，預期 {expected_groups} 份，請核對任務紀錄")
        return cloud

    if "initialization" in cloud:
        return verify_initialization()
    token, run_token = authorization or credentials(client_file)

    tag = "Gemini spreadsheet " + state["runId"]
    source = (directory / "Code.gs").read_text(encoding="utf-8")
    file_scoped = browser_init and cloud.get(
        "fileScopedDrive", not cloud and os.environ.get("WEAVESHEET_FILE_SCOPED_DRIVE", "1") == "1",
    )
    sheets_api = file_scoped and cloud.get(
        "fileScopedSheets", not cloud and os.environ.get("WEAVESHEET_FILE_SCOPED_SHEETS", "1") == "1",
    )
    if browser_init:
        if ("function doGet(event, runsAsAssignee) {" not in source or
                "function masterInvitationSheetUrl_(" not in source):
            raise ValueError("此任務使用舊版建表程式，請開新任務以使用總表管理流程")
        request = Request("https://openidconnect.googleapis.com/v1/userinfo",
                          headers={"Authorization": f"Bearer {token}"})
        with urlopen(request, timeout=30) as response:
            identity = json.load(response)
        owner = identity.get("email")
        if identity.get("email_verified") is not True or not isinstance(owner, str) or not owner:
            raise ValueError("Google 未回傳已驗證的部署帳號信箱")
        source = source.replace("function doGet(event, runsAsAssignee) {",
                                "function showSubmission_(event, runsAsAssignee) {", 1)
        source += "\nconst EXPECTED_WEB_OWNER = " + json.dumps(owner.strip().lower()) + ";\n"
        source += "\nconst EXPECTED_WEB_CALLBACK = " + json.dumps(web_callback) + ";\n"
        previous = state.get("priorWebAppUrl", "")
        if not re.fullmatch(r"https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec", previous):
            previous = ""
        source += "\nconst BUILD_REVISION = " + json.dumps({
            "runId": state["runId"], "parentId": state.get("revisionOf", ""), "parentUrl": previous,
            "fileTitle": state.get("fileTitle", ""),
        }) + ";\n"
        web_source = Path(__file__).with_name("Web初始化.gs").read_text(encoding="utf-8")
        if file_scoped:
            implementation, marker, entry = source.partition("\nfunction createGeneratedSpreadsheet() {")
            if not marker:
                raise ValueError("找不到建表程式入口，請重新產生建表設定")
            source = use_file_scoped_drive(implementation) + marker + entry
            web_source = use_file_scoped_drive(web_source)
            web_source += "\n" + Path(__file__).with_name("FileScopedDrive.gs").read_text(encoding="utf-8")
            web_source += "\n" + Path(__file__).with_name("SheetsTransport.gs").read_text(encoding="utf-8")
            if sheets_api:
                implementation, marker, entry = source.partition("\nfunction createGeneratedSpreadsheet() {")
                source = implementation.replace("SpreadsheetApp.", "FileScopedSheets_.") + marker + entry
                web_source = web_source.replace("SpreadsheetApp.", "FileScopedSheets_.")
                source = source.replace(".forSpreadsheet(book)", ".forSpreadsheet(book.getId())")
                web_source += "\n" + Path(__file__).with_name("FileScopedSheets.gs").read_text(encoding="utf-8")
        source += "\n" + web_source
    source = "// " + tag + "\n" + source
    path = "/projects/" + script_id

    def read_all(endpoint, field):
        items = []
        next_token = None
        while True:
            query = "?" + urlencode({"pageToken": next_token}) if next_token else ""
            result = google_request(token, "GET", path + endpoint + query)
            items.extend(result.get(field, []))
            next_token = result.get("nextPageToken")
            if not next_token:
                return items

    if "versionNumber" not in cloud:
        # Never replace source in an existing user project. On resume, accept
        # only the original blank project or the exact content of this job.
        files = google_request(token, "GET", path + "/content").get("files", [])
        manifest = {
            "timeZone": "Asia/Taipei", "runtimeVersion": "V8",
            "webapp": {"access": access, "executeAs": "USER_DEPLOYING"},
            "executionApi": {"access": "MYSELF"},
            "oauthScopes": project_scopes(config, file_scoped=file_scoped, sheets_api=sheets_api),
        }
        if file_scoped:
            manifest["dependencies"] = {"enabledAdvancedServices": [
                {"userSymbol": "Drive", "version": "v3", "serviceId": "drive"},
                {"userSymbol": "Sheets", "version": "v4", "serviceId": "sheets"},
            ]}
        if browser_init:
            manifest["webapp"]["executeAs"] = "USER_ACCESSING"
            del manifest["executionApi"]
        old_manifest = next((json.loads(file["source"]) for file in files
                             if file["name"] == "appsscript" and file["type"] == "JSON"), {})
        code = [file for file in files if file["name"] != "appsscript"]
        blank = all(
            file["type"] == "SERVER_JS" and re.fullmatch(
                r"\s*(?:function\s+myFunction\s*\(\s*\)\s*\{\s*\})?\s*", file["source"])
            for file in code
        ) and not (old_manifest.keys() - {"timeZone", "runtimeVersion", "dependencies", "exceptionLogging"}) \
            and not old_manifest.get("dependencies")
        already_written = (len(code) == 1 and code[0]["name"] == "Code"
                           and code[0]["source"].rstrip() == source.rstrip() and old_manifest == manifest)
        versions = read_all("/versions", "versions")
        if not already_written:
            if not blank or versions:
                raise ValueError("專案已有程式或版本，請改用新建的空白專用 Apps Script 專案")
            cloud.update(scriptId=script_id, access=access, browserInit=browser_init)
            if file_scoped:
                cloud["fileScopedDrive"] = True
            if sheets_api:
                cloud["fileScopedSheets"] = True
            save()
            google_request(token, "PUT", path + "/content", {"files": [
                {"name": "Code", "type": "SERVER_JS", "source": source},
                {"name": "appsscript", "type": "JSON", "source": json.dumps(manifest)},
            ]})
        cloud.update(scriptId=script_id, access=access, browserInit=browser_init)
        version = next((item for item in versions if item.get("description") == tag), None)
        if version is None:
            version = google_request(token, "POST", path + "/versions", {"description": tag})
        cloud["versionNumber"] = version["versionNumber"]
        save()
    if "deploymentId" not in cloud:
        deployment = next((item for item in read_all("/deployments", "deployments")
                           if item.get("deploymentConfig", {}).get("description") == tag
                           and item["deploymentConfig"].get("versionNumber") == cloud["versionNumber"]), None)
        if deployment is None:
            deployment = google_request(token, "POST", path + "/deployments", {
                "versionNumber": cloud["versionNumber"], "manifestFileName": "appsscript",
                "description": tag,
            })
        cloud["deploymentId"] = deployment["deploymentId"]
        save()
    if "webAppUrl" not in cloud:
        deployment_id = cloud["deploymentId"]
        try:
            deployment = google_request(token, "GET", path + "/deployments/" + deployment_id)
        except GoogleAPIError as error:
            if not browser_init or error.code != 404:
                raise
            deployments = read_all("/deployments", "deployments")
            deployment = next((item for item in deployments if item["deploymentId"] == deployment_id), None)
            if deployment is None:
                del cloud["deploymentId"]
                save()
                raise ValueError(
                    "Google 的部署清單找不到先前保存的建表網頁。建表設定已保留，再按「確認方案並開始建表」即可接續。"
                ) from error
        entries = {point["entryPointType"]: point for point in deployment.get("entryPoints", [])}
        url = entries.get("WEB_APP", {}).get("webApp", {}).get("url")
        if not url or (not browser_init and "EXECUTION_API" not in entries):
            if browser_init:
                raise ValueError("Google 尚未提供建表網頁的連結。請稍等一下，再按「確認方案並開始建表」重查。")
            raise ValueError("Google 尚未確認所需的部署入口；部署 ID 已保留")
        cloud["webAppUrl"] = url
        save()
    if browser_init:
        cloud["revisionCleanup"] = True
        save()
        return cloud
    try:
        initialize_until_ready(run_token, cloud, save)
    except GoogleAPIError as error:
        if error.code == 403:
            raise ValueError(
                "初始化遭 Google 拒絕（HTTP 403）。請核對 Apps Script 與 OAuth 用戶端是否使用"
                "同一個標準 Cloud 專案，以及執行者權限。部署已保存，可用 --deploy 續跑。"
            ) from error
        raise
    return verify_initialization()
