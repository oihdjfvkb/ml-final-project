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
from unittest.mock import patch

APP_DIR = Path(__file__).resolve().parents[1] / "Gemini雲端建表"
sys.path.insert(0, str(APP_DIR))
local_dependencies = APP_DIR.parent.parent / "Gemini雲端建表_v1" / "部署測試依賴"
if local_dependencies.is_dir():
    sys.path.insert(0, str(local_dependencies))

import main
import web_service as service
from app import app


class WebFollowupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.outputs = Path(self.temp.name)
        self.addCleanup(patch.stopall)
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
