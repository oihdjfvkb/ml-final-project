import os
import secrets
from pathlib import Path
from urllib.parse import urljoin
from flask import Flask, abort, jsonify, redirect, render_template, request, send_from_directory, session, url_for
from werkzeug.middleware.proxy_fix import ProxyFix

from web_auth import (
    GoogleAccountMismatch,
    WebsiteAccessDenied,
    complete_google_login,
    configured_local_callback,
    get_google_login_url,
    is_allowed_email,
)
from web_service import (
    create_task,
    delete_task,
    dismiss_feedback_reminder,
    format_task_response,
    get_task_dir,
    shared_quick_request,
    handle_web_callback,
    list_user_tasks,
    rename_task,
    reply_task,
    revise_task,
    start_async_build,
)
from main import parse_json

app = Flask(__name__)
app.secret_key = os.environ.get("FLASK_SECRET_KEY") or secrets.token_hex(32)
app.config.update(SESSION_COOKIE_SECURE=True, SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax")
# 支援部署到 Render 等反向代理平台時正確辨識 HTTPS 網址
app.wsgi_app = ProxyFix(app.wsgi_app, x_proto=1, x_host=1)


@app.before_request
def require_https():
    if not request.is_secure:
        return "請使用 HTTPS 網址開啟網站。", 403


def current_user():
    user = session.get("user")
    if user and not is_allowed_email(user.get("email")):
        session.pop("user", None)
        return None
    return user


@app.route("/")
def index():
    return render_template("index.html", user=current_user(), verified_user=session.get("verified_user"))


@app.get("/brand/<asset>")
def brand_asset(asset):
    names = {"logo.png": "織格_logo.png", "logo-name.png": "織格_logo_name.png"}
    if asset not in names:
        abort(404)
    return send_from_directory(Path(app.root_path) / "logo_design", names[asset], mimetype="image/png")


@app.route("/login")
def login():
    redirect_uri = url_for("auth_callback", _external=True)
    configured_uri = configured_local_callback(redirect_uri)
    if configured_uri != redirect_uri:
        # Start on the configured host so the callback receives the same session cookie.
        return redirect(urljoin(configured_uri, url_for("login")))
    session.clear()
    return start_google_flow(redirect_uri)


def start_google_flow(redirect_uri, *, verified_user=None):
    auth_url, state, code_verifier = get_google_login_url(redirect_uri, verified_user=verified_user)
    session["oauth_state"] = state
    session["code_verifier"] = code_verifier
    session["oauth_build_authorization"] = verified_user is not None
    return redirect(auth_url)


@app.post("/login/authorize")
def authorize_build():
    verified_user = session.get("verified_user")
    if not verified_user or not is_allowed_email(verified_user["email"]):
        session.pop("verified_user", None)
        return redirect(url_for("index"), code=303)
    return start_google_flow(url_for("auth_callback", _external=True), verified_user=verified_user)


@app.route("/auth/callback")
def auth_callback():
    if not request.args:
        return redirect(url_for("index"))

    state = session.get("oauth_state")
    if not state or request.args.get("state") != state:
        return "OAuth 狀態驗證失敗，請回首頁重新登入。", 400
    session.pop("oauth_state", None)
    code_verifier = session.pop("code_verifier", None)
    build_authorization = session.pop("oauth_build_authorization", None)
    verified_user = session.pop("verified_user", None) if build_authorization else None
    if build_authorization is None or (build_authorization and not verified_user):
        return "登入流程已失效，請回首頁重新登入。", 400
    if not request.args.get("code") or request.args.get("error"):
        return "Google 沒有完成授權，請回首頁重新登入。", 400
    redirect_uri = url_for("auth_callback", _external=True)
    try:
        user_info = complete_google_login(
            redirect_uri, request.url, state, code_verifier, verified_user=verified_user,
        )
    except GoogleAccountMismatch:
        return render_template(
            "index.html", user=None,
            login_error=f"建表授權使用了不同的 Google 帳號。請重新驗證，並更換為 {verified_user['email']} 完成授權。",
        ), 403
    except WebsiteAccessDenied:
        session.pop("user", None)
        return render_template(
            "index.html", user=None,
            login_error="此 Google 帳號尚未開放使用。請更換帳號，或請網站管理者協助。",
        ), 403
    if build_authorization:
        session["user"] = user_info
    else:
        session["verified_user"] = user_info
    return redirect(url_for("index"))


@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("index"))


@app.route("/api/tasks", methods=["GET", "POST"])
def api_tasks():
    user = current_user()
    if not user:
        return jsonify({"error": "請先登入 Google 帳號"}), 401
    if request.method == "GET":
        return jsonify({"tasks": list_user_tasks(user["user_id"])})

    data = request.get_json(force=True)
    try:
        res = create_task(user["user_id"], data.get("mode", "quick"), data.get("request", ""))
        return jsonify(res)
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.route("/api/tasks/<run_id>", methods=["GET"])
def api_task_detail(run_id):
    user = current_user()
    if not user:
        return jsonify({"error": "請先登入"}), 401
    try:
        directory = get_task_dir(user["user_id"], run_id)
        state = parse_json((directory / "session.json").read_text(encoding="utf-8"))
        return jsonify(format_task_response(directory, state))
    except Exception as e:
        return jsonify({"error": str(e)}), 404


@app.route("/api/tasks/<run_id>/reply", methods=["POST"])
def api_task_reply(run_id):
    user = current_user()
    if not user:
        return jsonify({"error": "請先登入"}), 401
    data = request.get_json(force=True)
    try:
        res = reply_task(user["user_id"], run_id, data.get("message", ""))
        return jsonify(res)
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.post("/api/tasks/<run_id>/rename")
def api_rename_task(run_id):
    user = current_user()
    if not user:
        return jsonify({"error": "請先登入"}), 401
    data = request.get_json(silent=True)
    try:
        title = rename_task(user["user_id"], run_id, data.get("title") if isinstance(data, dict) else None)
    except FileNotFoundError as error:
        return jsonify({"error": str(error)}), 404
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except OSError:
        return jsonify({"error": "任務正在更新，請稍後再試"}), 409
    return jsonify({"title": title})


@app.delete("/api/tasks/<run_id>")
def api_delete_task(run_id):
    user = current_user()
    if not user:
        return jsonify({"error": "請先登入"}), 401
    try:
        delete_task(user["user_id"], run_id)
    except FileNotFoundError as error:
        return jsonify({"error": str(error)}), 404
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except OSError:
        return jsonify({"error": "任務正在更新，請稍後再試"}), 409
    return jsonify({"ok": True})


@app.post("/api/tasks/<run_id>/feedback-reminder")
def api_dismiss_feedback_reminder(run_id):
    user = current_user()
    if not user:
        return jsonify({"error": "請先登入"}), 401
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or any(type(data.get(field)) is not bool for field in ("opened", "disable")):
        return jsonify({"error": "無法儲存回饋提醒設定"}), 400
    try:
        dismiss_feedback_reminder(user["user_id"], run_id, data["opened"], data["disable"])
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    return jsonify({"ok": True})


@app.post("/api/tasks/<run_id>/revise")
def api_task_revise(run_id):
    user = current_user()
    if not user:
        return jsonify({"error": "請先登入"}), 401
    data = request.get_json(force=True)
    try:
        return jsonify(revise_task(user["user_id"], run_id, data.get("message", "")))
    except Exception as error:
        return jsonify({"error": str(error)}), 400


@app.route("/api/tasks/<run_id>/deploy", methods=["POST"])
def api_task_deploy(run_id):
    user = current_user()
    if not user:
        return jsonify({"error": "請先登入"}), 401
    data = request.get_json(force=True)
    callback_template = url_for(
        "api_web_callback", user_id=user["user_id"], run_id=run_id, secret="__SECRET__", _external=True
    )
    try:
        start_async_build(user["user_id"], run_id, data.get("fileTitle", ""), callback_template,
                          accepted_unsupported=data.get("acceptedUnsupported") is True,
                          reviewed=data.get("reviewed") is True, review_id=data.get("reviewId"),
                          owner_email=user["email"])
        return jsonify({"ok": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.post("/api/shared-quick/<user_id>/<run_id>")
def api_shared_quick(user_id, run_id):
    try:
        result = shared_quick_request(
            user_id, run_id, request.headers.get("X-Shared-Build-Key", ""), request.get_json(),
        )
        return jsonify(result)
    except (PermissionError, FileNotFoundError):
        return jsonify({"error": "無法開啟此建表任務，請確認使用原本的 Google 帳號。"}), 403
    except ValueError as error:
        return jsonify({"error": str(error)}), 400


# 注意：此路由是給 Google Apps Script 網頁端 fetch POST 回傳結果用的，支援跨網域 (CORS)
@app.route("/api/callback/<user_id>/<run_id>/<secret>", methods=["POST", "OPTIONS"])
def api_web_callback(user_id, run_id, secret):
    if request.method == "OPTIONS":
        resp = app.make_response("")
        resp.headers["Access-Control-Allow-Origin"] = "*"
        resp.headers["Access-Control-Allow-Methods"] = "POST, OPTIONS"
        resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
        resp.headers["Access-Control-Allow-Private-Network"] = "true"
        return resp, 204

    try:
        payload = request.get_json(force=True)
        handle_web_callback(user_id, run_id, secret, payload)
        resp = app.make_response("")
        resp.headers["Access-Control-Allow-Origin"] = "*"
        return resp, 204
    except Exception as e:
        resp = jsonify({"error": str(e)})
        resp.headers["Access-Control-Allow-Origin"] = "*"
        return resp, 400


if __name__ == "__main__":
    # host="0.0.0.0" 讓同一個 Wi-Fi 下的手機也能連線進行跨裝置測試
    app.run(host="0.0.0.0", port=5000, debug=True)
