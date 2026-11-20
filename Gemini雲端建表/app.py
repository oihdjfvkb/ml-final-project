import os
import secrets
from flask import Flask, jsonify, redirect, render_template, request, session, url_for
from werkzeug.middleware.proxy_fix import ProxyFix

from web_auth import complete_google_login, get_google_login_url
from web_service import (
    create_task,
    format_task_response,
    get_task_dir,
    handle_web_callback,
    list_user_tasks,
    reply_task,
    start_async_build,
)
from main import parse_json

# 本機 http://127.0.0.1 測試 OAuth 必須開啟（正式 HTTPS 環境可移除）
if os.environ.get("FLASK_ENV") != "production":
    os.environ["OAUTHLIB_INSECURE_TRANSPORT"] = "1"

app = Flask(__name__)
app.secret_key = os.environ.get("FLASK_SECRET_KEY") or secrets.token_hex(32)
# 支援部署到 Render 等反向代理平台時正確辨識 HTTPS 網址
app.wsgi_app = ProxyFix(app.wsgi_app, x_proto=1, x_host=1)


def current_user():
    return session.get("user")


@app.route("/")
def index():
    return render_template("index.html", user=current_user())


@app.route("/login")
def login():
    redirect_uri = url_for("auth_callback", _external=True)
    auth_url, state, code_verifier = get_google_login_url(redirect_uri)
    session["oauth_state"] = state
    session["code_verifier"] = code_verifier
    return redirect(auth_url)


@app.route("/auth/callback")
def auth_callback():
    state = session.pop("oauth_state", None)
    code_verifier = session.pop("code_verifier", None)
    if not state or request.args.get("state") != state:
        return "OAuth 狀態驗證失敗，請回首頁重新登入。", 400
    redirect_uri = url_for("auth_callback", _external=True)
    user_info = complete_google_login(redirect_uri, request.url, state, code_verifier)
    session["user"] = user_info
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
        start_async_build(user["user_id"], run_id, data.get("fileTitle", ""), callback_template)
        return jsonify({"ok": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 400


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