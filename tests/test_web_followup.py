"""Offline regression checks for questions and revisions after a web build."""
import contextlib
import copy
import io
import json
from pathlib import Path
import socket
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

APP_DIR = Path(__file__).resolve().parents[1] / "Gemini雲端建表"
sys.path.insert(0, str(APP_DIR))
local_dependencies = APP_DIR.parent.parent / "Gemini雲端建表_v1" / "部署測試依賴"
if local_dependencies.is_dir():
    sys.path.insert(0, str(local_dependencies))

import main
import web_auth
import web_service as service
from app import app
from oauth_sessions import OAuthSessions


class WebFollowupTests(unittest.TestCase):
    def test_mismatched_second_account_can_retry_even_if_not_allowlisted(self):
        client = app.test_client()
        base = "https://localhost"
        expected = {"user_id": "accountA", "email": "owner@example.invalid"}
        with client.session_transaction(base_url=base) as session:
            session["oauth_browser_id"] = "browser"
            session["verified_user"] = expected
        self.oauth_sessions.save("state", "browser", redirect_uri=base + "/auth/callback",
                                 code_verifier=None, verified_user=expected)
        with patch.object(web_auth, "_build_flow") as flow, \
                patch.object(web_auth, "_google_profile", return_value={
                    "sub": "accountB", "email": "other@example.invalid", "email_verified": True,
                }):
            response = client.get("/auth/callback?state=state&code=test", base_url=base)
        self.assertEqual(response.status_code, 403)
        html = response.get_data(as_text=True)
        self.assertIn("建表授權使用了不同的 Google 帳號", html)
        self.assertIn("owner@example.invalid", html)
        self.assertIn("繼續授權建表", html)
        with client.session_transaction(base_url=base) as session:
            self.assertEqual(session["verified_user"], expected)
            self.assertNotIn("user", session)

    def test_allowlist_removal_blocks_existing_session(self):
        client = app.test_client()
        base = "https://localhost"
        with client.session_transaction(base_url=base) as session:
            session["user"] = {"user_id": "accountA", "email": " OWNER@example.invalid "}
        self.assertEqual(client.get("/api/tasks", base_url=base).status_code, 200)
        self.allowlist.unlink()
        self.assertEqual(client.post("/api/tasks", base_url=base, json={}).status_code, 401)
        with client.session_transaction(base_url=base) as session:
            self.assertNotIn("user", session)

    def test_google_login_requires_matching_identity_before_saving_credentials(self):
        client = app.test_client()
        base = "https://localhost"
        token_dir = self.outputs / "tokens"
        for build, user_id, email, verified, status in (
            (False, "accountA", "other@example.invalid", True, 403),
            (False, "accountA", "owner@example.invalid", False, 403),
            (False, "accountA", "OWNER@example.invalid", True, 302),
            (True, "accountB", "test@example.invalid", True, 403),
            (True, "accountA", "owner@example.invalid", True, 302),
        ):
            with self.subTest(build=build, email=email, verified=verified):
                expected = {"user_id": "accountA", "email": "owner@example.invalid"} if build else None
                with client.session_transaction(base_url=base) as session:
                    session["oauth_browser_id"] = "browser"
                    if build:
                        session["verified_user"] = expected
                self.oauth_sessions.save("test-state", "browser", redirect_uri=base + "/auth/callback",
                                         code_verifier=None, verified_user=expected)
                with patch.object(web_auth, "TOKEN_DIR", token_dir), \
                        patch.object(web_auth, "_build_flow") as build_flow, \
                        patch.object(web_auth, "_google_profile", return_value={
                            "sub": user_id, "email": email, "email_verified": verified,
                        }):
                    build_flow.return_value.credentials.to_json.return_value = "{}"
                    response = client.get("/auth/callback?code=test&state=test-state", base_url=base)
                self.assertEqual(response.status_code, status)
                self.assertEqual(token_dir.exists(), build and status == 302)
                with client.session_transaction(base_url=base) as session:
                    self.assertEqual("user" in session, build and status == 302)
                if not build and status == 302:
                    self.assertEqual(client.get("/api/tasks", base_url=base).status_code, 401)
                    self.assertIn("繼續授權建表", client.get("/", base_url=base).get_data(as_text=True))
        with patch("app.get_google_login_url") as google_url:
            client = app.test_client()
            self.assertEqual(client.post("/login/authorize", base_url=base).status_code, 400)
            google_url.assert_not_called()

            with client.session_transaction(base_url=base) as session:
                session["verified_user"] = {"user_id": "accountA", "email": "removed@example.invalid"}
            response = client.post("/login/authorize", base_url=base)
            self.assertEqual(response.status_code, 403)
            self.assertIn("尚未開放試用", response.get_data(as_text=True))
            google_url.assert_not_called()

    def test_parallel_login_survives_restart_and_rejects_replay(self):
        base = "https://localhost"
        client = app.test_client()
        user = {"user_id": "accountA", "email": "owner@example.invalid"}
        with patch("app.configured_local_callback", side_effect=lambda uri: uri), \
                patch("app.get_google_login_url", side_effect=[
                    ("https://accounts.google.test/", "first", "verifier1"),
                    ("https://accounts.google.test/", "second", "verifier2"),
                ]), patch.dict(app.config, {"SECRET_KEY": self.oauth_sessions.signing_key()}):
            for _ in range(2):
                self.assertEqual(client.get("/login", base_url=base).status_code, 302)
        reopened = OAuthSessions(self.oauth_sessions.path)
        with patch.dict(app.config, {"OAUTH_SESSIONS": reopened, "SECRET_KEY": reopened.signing_key()}), \
                patch("app.complete_google_login", return_value=user) as complete:
            first = "/auth/callback?code=test&state=first"
            self.assertEqual(app.test_client().get(first, base_url=base).status_code, 400)
            self.assertEqual(client.get(first, base_url=base).status_code, 302)
            self.assertEqual(client.get(first, base_url=base).status_code, 400)
            self.assertEqual(client.get("/auth/callback?code=test&state=second", base_url=base).status_code, 302)
            self.assertEqual([call.args[3] for call in complete.call_args_list], ["verifier1", "verifier2"])

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.outputs = Path(self.temp.name)
        self.oauth_sessions = OAuthSessions(self.outputs / "oauth.sqlite3")
        self.allowlist = self.outputs / "allowed-emails.local.txt"
        self.allowlist.write_text("owner@example.invalid\ntest@example.invalid\n", encoding="utf-8")
        self.addCleanup(patch.stopall)
        patch.dict(app.config, {"OAUTH_SESSIONS": self.oauth_sessions}).start()
        patch.object(web_auth, "ALLOWED_EMAILS_FILE", self.allowlist).start()
        patch.object(service, "OUTPUTS", self.outputs).start()
        patch.object(service, "_api_key", return_value="offline-test").start()
        patch.object(socket.socket, "connect", side_effect=AssertionError("Network is forbidden in this test")).start()
        self.calls = []
        self.fail_planning = False
        self.result = {"answer": "請從總表管理分頁啟用排程。", "revisionRequested": False}
        self.invitation = {"subject": "成績填寫邀請", "body": "請開啟分表填寫。"}
        self.plan = {
            "plan": "依信箱分表收集成績", "answer": "請核對方案及信件。", "changes": "",
            "questions": [], "unsupported": [], "suggestions": [], "statistics": [],
            "invitation": self.invitation,
            "submission": {"allowAssigneeSubmit": True, "allowOwnerSubmit": False},
            "syncMinutes": 0,
        }
        test = self

        class OfflineClient:
            def __init__(self, key, calls_dir):
                pass

            def call(self, stage, prompt, messages, schema):
                test.calls.append((stage, json.loads(messages[0][1])))
                if stage == "planning" and test.fail_planning:
                    raise RuntimeError("offline planning failure")
                return json.dumps(test.plan if stage == "planning" else test.result, ensure_ascii=False)

        patch.object(service, "Client", OfflineClient).start()
        self.client_type = OfflineClient
        self.directory = service.get_task_dir("accountA", "original")
        self.directory.mkdir(parents=True)
        self.state = {
            "runId": "original", "mode": "sync", "userTurns": ["請建立虛構成績表"],
            "draft": copy.deepcopy(self.plan), "planHistory": [copy.deepcopy(self.plan)],
            "approvedPlan": self.plan["plan"], "confirmedInvitation": self.invitation,
            "approvedInvitation": self.invitation, "artifact": "original-artifact", "fileTitle": "原版成績表",
            "webCallbackSecret": "do-not-copy", "cloud": {"scriptId": "old-script"},
            "config": {"mode": "sync", "title": "原版成績表", "columns": [{"id": "name", "label": "姓名"}],
                       "rows": [["虛構學生"]], "statistics": []},
        }
        main.write_state(self.directory / "session.json", self.state)
        main.write_state(self.directory / "web-completion.json", {
            "runId": "original", "done": True, "count": 1,
            "masterUrl": "https://docs.google.com/spreadsheets/d/offline-test/edit",
        })
        service._set_progress(self.directory, "completed", "完成")
        self.original_bytes = (self.directory / "session.json").read_bytes()

    def assertOriginalUnchanged(self):
        self.assertEqual(self.original_bytes, (self.directory / "session.json").read_bytes())

    def test_login_prompts_for_account_selection(self):
        flow = Mock()
        flow.authorization_url.return_value = ("https://accounts.google.com/test", "state")
        with patch.object(web_auth, "_build_flow", return_value=flow) as build_flow:
            web_auth.get_google_login_url("https://localhost/auth/callback")
            self.assertEqual(build_flow.call_args.kwargs["scopes"], web_auth.IDENTITY_SCOPES)
            self.assertEqual(flow.authorization_url.call_args.kwargs["prompt"], "select_account")
            web_auth.get_google_login_url(
                "https://localhost/auth/callback", verified_user={"user_id": "accountA"},
            )
            self.assertEqual(build_flow.call_args.kwargs["scopes"], web_auth.WEB_SCOPES)
            self.assertEqual(flow.authorization_url.call_args.kwargs["login_hint"], "accountA")

    def test_home_shows_build_account_before_starting_task(self):
        client = app.test_client()
        with client.session_transaction(base_url="https://localhost") as session:
            session["user"] = {"user_id": "accountA", "email": "owner@example.invalid"}
        html = client.get("/", base_url="https://localhost").get_data(as_text=True)
        self.assertIn('<strong id="buildAccount">owner@example.invalid</strong>', html)
        self.assertIn("變更網站登入帳號", html)
        self.assertNotIn("若瀏覽器中的 Google 帳號不同", html)

    def test_brand_images_are_available_on_login_and_workspace(self):
        client = app.test_client()
        base = "https://localhost"
        login_page = client.get("/", base_url=base).get_data(as_text=True)
        self.assertIn('/brand/logo-name.png', login_page)
        with client.session_transaction(base_url=base) as session:
            session["user"] = {"user_id": "accountA", "email": "owner@example.invalid"}
        workspace = client.get("/", base_url=base).get_data(as_text=True)
        self.assertIn('/brand/logo-name.png', workspace)
        self.assertIn('/brand/logo.png', workspace)
        for asset in ("logo.png", "logo-name.png"):
            response = client.get("/brand/" + asset, base_url=base)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.mimetype, "image/png")
            self.assertTrue(response.data.startswith(b"\x89PNG\r\n\x1a\n"))
            response.close()
        self.assertEqual(client.get("/brand/other.png", base_url=base).status_code, 404)

    def test_feedback_and_bug_forms_are_available_before_and_after_login(self):
        client = app.test_client()
        base = "https://localhost"
        for signed_in in (False, True):
            if signed_in:
                with client.session_transaction(base_url=base) as session:
                    session["user"] = {"user_id": "accountA", "email": "owner@example.invalid"}
            html = client.get("/", base_url=base).get_data(as_text=True)
            self.assertIn('href="https://forms.gle/8nVMoqrnvL5oDpWdA"', html)
            self.assertIn('href="https://forms.gle/ydR1tWtpt4u2y1b96"', html)
            self.assertIn("錯誤回報", html)

    def test_feedback_reminder_counts_successes_and_saves_per_account_preferences(self):
        def complete(account, run_id):
            directory = service.get_task_dir(account, run_id)
            directory.mkdir(parents=True, exist_ok=True)
            receipt = service._save_web_completion(directory, {}, {
                "runId": run_id, "done": True, "guideText": "示範",
            })
            return service.feedback_reminder(directory, receipt)

        legacy_receipt = {"runId": "original", "done": True}
        self.assertIsNone(service.feedback_reminder(self.directory, legacy_receipt))
        service.get_task_dir("accountA", "failed").mkdir()
        for number in range(2, 16):
            reminder = complete("accountA", f"task{number}")
            self.assertEqual(reminder, {"required": False} if number in (3, 5, 10, 15) else None)
            if number == 3:
                self.assertEqual(complete("accountA", "task3"), reminder)

        self.assertEqual(complete("accountB", "first"), {"required": True})
        client = app.test_client()
        base_url = "https://localhost"
        with client.session_transaction(base_url=base_url) as session:
            session["user"] = {"user_id": "accountB", "email": "test@example.invalid"}
        url = "/api/tasks/first/feedback-reminder"
        self.assertEqual(client.post(url, base_url=base_url, json={"opened": False, "disable": False}).status_code, 400)
        self.assertEqual(client.post(url, base_url=base_url, json={"opened": True, "disable": True}).status_code, 400)
        self.assertEqual(client.post(url, base_url=base_url, json={"opened": True, "disable": False}).status_code, 200)
        self.assertIsNone(complete("accountB", "first"))
        service.dismiss_feedback_reminder("accountA", "task15", opened=False, disable=True)
        for number in range(16, 21):
            self.assertIsNone(complete("accountA", f"task{number}"))
        self.assertIsNone(complete("accountB", "second"))
        self.assertEqual(complete("accountB", "third"), {"required": False})

    def test_default_task_title_keeps_first_line_without_truncation(self):
        text = "需要建立一份較長的成績登記表來收集各位教授填寫的學生資料"
        state = {"userTurns": [text + "\n其他細節"]}
        self.assertEqual(service.task_title(state), text)

    def test_delete_task_removes_local_record_and_keeps_completed_count(self):
        client = app.test_client()
        base_url = "https://localhost"
        url = "/api/tasks/original"
        self.assertEqual(client.delete(url, base_url=base_url).status_code, 401)
        with client.session_transaction(base_url=base_url) as session:
            session["user"] = {"user_id": "accountB", "email": "test@example.invalid"}
        self.assertEqual(client.delete(url, base_url=base_url).status_code, 404)
        with client.session_transaction(base_url=base_url) as session:
            session["user"] = {"user_id": "accountA", "email": "owner@example.invalid"}
        service._set_progress(self.directory, "running", "正在建表")
        self.assertEqual(client.delete(url, base_url=base_url).status_code, 400)
        service._set_progress(self.directory, "completed", "完成")
        self.assertEqual(client.delete(url, base_url=base_url).status_code, 200)
        self.assertEqual(service.list_user_tasks("accountA"), [])
        self.assertEqual(client.get(url, base_url=base_url).status_code, 404)
        self.assertFalse(self.directory.exists())
        self.assertEqual(json.loads((self.outputs / "accountA" / "feedback-preferences.json").read_text(encoding="utf-8"))["completedCount"], 1)
        next_task = service.get_task_dir("accountA", "next")
        next_task.mkdir()
        receipt = service._save_web_completion(next_task, {}, {"runId": "next", "done": True, "guideText": "測試"})
        self.assertEqual(receipt["feedbackOrdinal"], 2)

    def test_delete_can_finish_cleanup_of_old_hidden_task(self):
        main.write_state(self.directory / "web-deleted.json", {"deleted": True})
        service.delete_task("accountA", "original")
        self.assertFalse(self.directory.exists())

    def test_rename_task_is_private_and_preserves_spreadsheet_title(self):
        client = app.test_client()
        base_url = "https://localhost"
        url = "/api/tasks/original/rename"
        self.assertEqual(client.post(url, base_url=base_url, json={"title": "新名稱"}).status_code, 401)
        with client.session_transaction(base_url=base_url) as session:
            session["user"] = {"user_id": "accountB", "email": "test@example.invalid"}
        self.assertEqual(client.post(url, base_url=base_url, json={"title": "新名稱"}).status_code, 404)
        self.assertOriginalUnchanged()
        with client.session_transaction(base_url=base_url) as session:
            session["user"] = {"user_id": "accountA", "email": "owner@example.invalid"}
        self.assertEqual(client.post(url, base_url=base_url, json={"title": "  "}).status_code, 400)
        result = client.post(url, base_url=base_url, json={"title": "  期末成績任務  "})
        self.assertEqual(result.get_json(), {"title": "期末成績任務"})
        detail = client.get("/api/tasks/original", base_url=base_url).get_json()
        self.assertEqual(detail["title"], "期末成績任務")
        self.assertEqual(detail["defaultTitle"], "原版成績表")
        self.assertEqual(service.list_user_tasks("accountA")[0]["title"], "期末成績任務")

    def test_deployment_authorization_checks_google_account(self):
        token_dir = self.outputs / "tokens"
        token_dir.mkdir()
        (token_dir / "accountA.json").touch()
        credentials = Mock(token="offline-token", expired=False)
        with (
            patch.object(web_auth, "TOKEN_DIR", token_dir),
            patch.object(web_auth.Credentials, "from_authorized_user_file", return_value=credentials),
            patch.object(web_auth, "_google_profile") as google_profile,
        ):
            google_profile.return_value = {"sub": "accountB", "email": "other@example.invalid", "email_verified": True}
            with self.assertRaisesRegex(ValueError, "授權帳號與網站登入帳號不符"):
                web_auth.get_user_authorization("accountA", expected_email="owner@example.invalid")
            google_profile.return_value = {"sub": "accountA", "email": "Owner@example.invalid", "email_verified": True}
            self.assertEqual(
                web_auth.get_user_authorization("accountA", expected_email="owner@example.invalid"),
                ("offline-token", "offline-token"),
            )

    def test_config_keeps_confirmed_submission_permissions(self):
        state = copy.deepcopy(self.state)
        generated = copy.deepcopy(state["config"])
        generated["workflow"] = {"allowAssigneeSubmit": False, "allowOwnerSubmit": True}
        client = Mock()
        client.call.return_value = json.dumps(generated)
        with patch.object(main, "validate_project") as validate:
            main.generate_build_config(client, state, lambda: None)
        for key, value in self.plan["submission"].items():
            self.assertIs(validate.call_args.args[0]["workflow"][key], value)

    def test_config_applies_only_approved_sync_choice(self):
        for approved, expected in ((0, None), (10, 10), (None, 15)):
            with self.subTest(approved=approved):
                state = copy.deepcopy(self.state)
                if approved is None:
                    del state["draft"]["syncMinutes"]
                else:
                    state["draft"]["syncMinutes"] = approved
                generated = {**state["config"], "workflow": {"minutes": 15}}
                client = Mock()
                client.call.return_value = json.dumps(generated)
                with patch.object(main, "validate_project"):
                    main.generate_build_config(client, state, lambda: None)
                self.assertEqual(state["config"]["workflow"].get("minutes"), expected)

    def test_legacy_submit_task_can_revise_in_unified_mode(self):
        old = {**self.state, "mode": "submit", "config": {**self.state["config"], "mode": "submit"}}
        revision = main.revision_state(self.directory, old, "revision", "想每 10 分鐘同步")
        self.assertEqual(revision["mode"], "sync")
        self.assertEqual(revision["priorSyncMinutes"], 0)
        self.assertEqual(old["mode"], "submit")

    def test_split_entry_builds_single_table_without_invitation(self):
        self.plan = {
            "plan": "建立自行登記的活動報名單表", "answer": "", "changes": "",
            "questions": [], "unsupported": [], "suggestions": [], "statistics": [], "singleTable": True,
        }
        response = service.create_task("accountA", "sync", "我自己在一張表登記報名者")
        self.assertEqual(response["mode"], "quick")
        self.assertEqual(response["requestedMode"], "sync")
        self.assertFalse(response["invitationReview"])
        self.assertEqual(len(self.calls), 1)
        directory = service.get_task_dir("accountA", response["runId"])
        state = main.parse_json((directory / "session.json").read_text(encoding="utf-8"))
        stale = {**state, "draft": {**state["draft"], "invitation": self.invitation},
                 "confirmedInvitation": self.invitation}
        formatted = service.format_task_response(directory, stale)
        self.assertEqual(formatted["invitationReview"], "")
        self.assertFalse(formatted["invitationConfirmed"])
        client = Mock()
        client.call.return_value = json.dumps({
            "mode": "quick", "title": "活動報名", "columns": [{"id": "name", "label": "姓名"}],
            "rows": [["虛構報名者"]],
        }, ensure_ascii=False)
        with patch("builtins.input", return_value="確認"), contextlib.redirect_stdout(io.StringIO()):
            self.assertTrue(main.plan_interactively(client, state, lambda: None))
        main.generate_build_config(client, state, lambda: None)
        self.assertEqual(client.call.call_args.args[0], "config")
        artifact = main.build_project(state["config"], output_root=directory)
        self.assertTrue((artifact / "Code.gs").exists())

        self.plan = {
            **self.plan, "singleTable": False,
            "invitation": self.invitation,
            "submission": {"allowAssigneeSubmit": True, "allowOwnerSubmit": False},
            "syncMinutes": 10,
        }
        changed = service.reply_task("accountA", response["runId"], "改成分給兩位老師填寫並每 10 分鐘同步")
        self.assertEqual(changed["mode"], "sync")
        self.assertIn("成績填寫邀請", changed["invitationReview"])
        self.assertFalse(changed["invitationConfirmed"])
        confirmed = service.reply_task("accountA", response["runId"], "確認信件")
        self.assertTrue(confirmed["invitationConfirmed"])

    def test_access_windows_validate_strict_format_and_transfer_without_ai_rewriting(self):
        windows = {
            "edit": {"start": "2026-12-01T09:00+08:00"},
            "submit": {"end": "2026-12-04T17:00+08:00"},
        }
        self.plan["accessWindows"] = windows
        response = service.create_task("accountA", "sync", "請限制填寫與送出時間")
        draft = response["draft"]
        self.assertEqual(draft["accessWindows"]["edit"]["start"], "2026-12-01T09:00+08:00")
        self.assertIn("填寫時間：2026-12-01", main.access_window_review(draft["accessWindows"])[0])
        for invalid in [
            {"edit": {"start": "2026-12-01T09:00:00+08:00"}},
            {"edit": {"end": "2026-02-30T17:00+08:00"}},
            {"edit": {"start": "2026-12-01T09:00+08:00", "end": "2026-12-01T01:00+00:00"}},
            {"submit": {"end": "2026-12-01T17:00+08:00", "override": "open"}},
        ]:
            with self.assertRaises(ValueError):
                main.checked_plan({**draft, "accessWindows": invalid}, main.planning_schema_for_mode("sync"))
        state = {"mode": "sync", "draft": draft, "userTurns": ["依已核准時間建表"], "approvedPlan": draft["plan"]}
        config = {
            "mode": "sync", "title": "成績表",
            "columns": [{"id": field, "label": field} for field in ("id", "email", "score", "status")],
            "rows": [["A1", "reviewer@example.invalid", None, None]],
            "workflow": {"assigneeColumn": "email", "keys": ["id"], "editColumns": ["score"],
                         "required": ["score"], "statusColumn": "status"},
        }
        client = Mock()
        client.call.return_value = json.dumps(config)
        main.generate_build_config(client, state, lambda: None)
        self.assertEqual(state["config"]["workflow"]["accessWindows"], draft["accessWindows"])
        generation_schema = client.call.call_args.args[-1]
        self.assertNotIn("accessWindows", generation_schema["properties"]["workflow"]["properties"])

    def test_statistics_allow_valid_choices_and_show_them_in_preview(self):
        labels = {"professor": "教授", "status": "送出狀態", "score": "分數", "revised": "補登分數", "level": "年級"}
        config = {
            "mode": "quick", "title": "統計測試",
            "columns": [{"id": key, "label": label} for key, label in labels.items()],
            "rows": [],
            "statistics": [
                {"label": "未送出筆數", "type": "count", "groupBy": "professor", "filters": [
                    {"column": "status", "equals": "未送出"}, {"column": "level", "equals": 3},
                ]},
                {"label": "已送出平均", "type": "average", "groupBy": "professor", "column": "score",
                 "filters": [{"column": "status", "equals": "已送出"}]},
            ],
        }
        approved = [
            {"label": "未送出筆數", "type": "count", "groupBy": "教授", "filters": [
                {"column": "年級", "equals": 3}, {"column": "送出狀態", "equals": "未送出"},
            ]},
            {"label": "已送出平均", "type": "average", "groupBy": "教授", "column": "分數",
             "filters": [{"column": "送出狀態", "equals": "已送出"}]},
        ]
        draft = {**self.plan, "statistics": [{key: stat[key] for key in ("label", "type")} for stat in approved]}
        main.checked_plan(draft, main.planning_schema_for_mode("sync"))
        main.validate_config(config, "quick", approved)
        review = service.deployment_review(config)
        self.assertIn("依「教授」分組", review)
        self.assertIn('「送出狀態」等於 "未送出"', review)
        self.assertIn("平均來源「分數」", review)
        for index, field, value in (
            (0, "groupBy", None),
            (0, "filters", [{"column": "status", "equals": None}, {"column": "level", "equals": 3}]),
            (1, "column", "revised"),
        ):
            with self.subTest(field=field):
                changed = copy.deepcopy(config)
                stat = changed["statistics"][index]
                if value is None:
                    del stat[field]
                else:
                    stat[field] = value
                main.validate_config(changed, "quick", approved)
        del config["statistics"][1]["column"]
        with self.assertRaisesRegex(ValueError, r"statistics\[1\].*column"):
            main.validate_config(config, "quick", approved)

    def test_completed_question_preserves_original_and_is_persisted(self):
        result = service.reply_task("accountA", "original", "如何啟用同步？")
        self.assertTrue(result["canReply"])
        self.assertTrue(result["canCreateRevision"])
        self.assertFalse(result["canRevise"])
        self.assertEqual(result["postBuildChat"][-1]["answer"], self.result["answer"])
        self.assertNotIn("rows", self.calls[-1][1]["建表設定"])
        self.assertOriginalUnchanged()
        restored = service.format_task_response(self.directory, self.state)
        self.assertEqual(restored["postBuildChat"], result["postBuildChat"])

    def test_modification_request_only_offers_revision(self):
        self.result = {"answer": "可規劃新增備註欄。", "revisionRequested": True}
        result = service.reply_task("accountA", "original", "幫我加備註欄")
        self.assertTrue(result["postBuildChat"][-1]["revisionRequested"])
        self.assertEqual(len(service.list_user_tasks("accountA")), 1)
        self.assertOriginalUnchanged()

    def test_all_modes_support_questions_with_a_valid_completion_receipt(self):
        for mode in ("quick", "submit", "sync"):
            with self.subTest(mode=mode):
                state = copy.deepcopy(self.state)
                state["mode"] = state["config"]["mode"] = mode
                if mode == "quick":
                    state["draft"].pop("invitation")
                main.write_state(self.directory / "session.json", state)
                # A valid completion must win even if the status write lags behind it.
                service._set_progress(self.directory, "running", "通知完成中")
                response = service.reply_task("accountA", "original", "如何使用？")
                self.assertTrue(response["canReply"])
                self.assertEqual(response["postBuildChat"][-1]["user"], "如何使用？")

    def test_revision_retains_context_but_requires_fresh_approval(self):
        service.reply_task("accountA", "original", "如何啟用同步？")
        response = service.revise_task("accountA", "original", "新增備註欄")
        self.assertNotEqual(response["runId"], "original")
        new_dir = service.get_task_dir("accountA", response["runId"])
        new_state = main.parse_json((new_dir / "session.json").read_text(encoding="utf-8"))
        self.assertEqual(new_state["revisionOf"], "original")
        self.assertEqual(new_state["mode"], "sync")
        self.assertEqual(new_state["userTurns"], [*self.state["userTurns"], "新增備註欄"])
        self.assertEqual(new_state["priorPostBuildChat"][-1]["user"], "如何啟用同步？")
        for key in ("cloud", "artifact", "config", "webCallbackSecret", "confirmedInvitation", "approvedInvitation", "approvedPlan"):
            self.assertNotIn(key, new_state)
        self.assertFalse(response["invitationConfirmed"])
        self.assertFalse(response["canCreateRevision"])
        self.assertTrue(response["canRevise"])
        self.assertFalse((new_dir / "web-completion.json").exists())
        planning_request = self.calls[-1][1]
        self.assertEqual(planning_request["上次方案（保留未變更設定，避免重複建議）"], self.plan)
        self.assertTrue(planning_request["原版建表後對話（供理解此次修改）"])
        self.assertOriginalUnchanged()

    def test_running_or_awaiting_auth_tasks_remain_blocked(self):
        (self.directory / "web-completion.json").unlink()
        for status in ("running", "awaiting_auth"):
            with self.subTest(status=status):
                service._set_progress(self.directory, status, "等待")
                with self.assertRaises(ValueError):
                    service.reply_task("accountA", "original", "修改欄位")
                with self.assertRaises(ValueError):
                    service.revise_task("accountA", "original", "修改欄位")
        self.assertFalse(self.calls)
        self.assertOriginalUnchanged()

    def test_empty_revision_does_not_create_a_task(self):
        with self.assertRaises(ValueError):
            service.revise_task("accountA", "original", "  ")
        self.assertEqual(len(service.list_user_tasks("accountA")), 1)

    def test_failed_revision_planning_keeps_a_retryable_new_task(self):
        self.fail_planning = True
        response = service.revise_task("accountA", "original", "新增備註欄")
        self.assertNotEqual(response["runId"], "original")
        self.assertEqual(response["progress"]["status"], "error")
        self.assertTrue(response["canReply"])
        self.fail_planning = False
        recovered = service.reply_task("accountA", response["runId"], "請接續規劃")
        self.assertEqual(recovered["progress"]["status"], "draft")
        self.assertEqual(recovered["draft"], self.plan)
        self.assertOriginalUnchanged()

    def test_cli_uses_same_post_build_answer_and_log(self):
        with patch.object(main, "Client", self.client_type), patch.object(main, "read_key", return_value="offline-test"), patch("builtins.input", return_value="如何送出？"):
            with contextlib.redirect_stdout(io.StringIO()) as output:
                main.post_build_chat(self.directory, self.state, object())
        self.assertIn(self.result["answer"], output.getvalue())
        self.assertEqual(main.read_post_build_chat(self.directory)[-1]["user"], "如何送出？")
        self.assertOriginalUnchanged()

    def test_routes_require_login_and_keep_accounts_separate(self):
        client = app.test_client()
        for action in ("reply", "revise"):
            response = client.post(f"/api/tasks/original/{action}", json={"message": "提問"}, base_url="https://localhost")
            self.assertEqual(response.status_code, 401)
        with client.session_transaction(base_url="https://localhost") as session:
            session["user"] = {"user_id": "accountB", "email": "test@example.invalid"}
        for action in ("reply", "revise"):
            response = client.post(f"/api/tasks/original/{action}", json={"message": "提問"}, base_url="https://localhost")
            self.assertEqual(response.status_code, 400)
        self.assertFalse(self.calls)
        with client.session_transaction(base_url="https://localhost") as session:
            session["user"] = {"user_id": "accountA", "email": "test@example.invalid"}
        response = client.post("/api/tasks/original/reply", json={"message": "如何同步？"}, base_url="https://localhost")
        self.assertEqual(response.status_code, 200)
        response = client.post("/api/tasks/original/revise", json={"message": "新增備註欄"}, base_url="https://localhost")
        self.assertEqual(response.status_code, 200)
        self.assertNotEqual(response.json["runId"], "original")


if __name__ == "__main__":
    unittest.main(verbosity=2)
