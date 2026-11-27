"""Offline checks for task-specific Apps Script consent."""
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'Gemini雲端建表'))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'Gemini雲端建表' / '功能模組'))
from cloud import AUTH, SCRIPT_SCOPES, project_scopes, provision_project


class ProjectAuthorizationTests(unittest.TestCase):
    def test_quick_omits_mail_but_keeps_other_runtime_permissions(self):
        scopes = project_scopes({'mode': 'quick'})
        self.assertNotIn(AUTH + 'script.send_mail', scopes)
        self.assertIn(AUTH + 'script.scriptapp', scopes)
        self.assertIn(AUTH + 'drive', scopes)

    def test_split_keeps_invitation_permissions(self):
        self.assertEqual(project_scopes({'mode': 'sync'}), SCRIPT_SCOPES)

    def test_new_project_has_brand_prefix(self):
        state = {'runId': 'test', 'fileTitle': '學生成績'}
        with patch('cloud.google_request', return_value={'scriptId': 'test-id'}) as request:
            result = provision_project(state, Mock(), authorization=('offline', 'offline'))
        self.assertEqual(result['title'], '織格 WeaveSheet')
        self.assertEqual(request.call_args.args[3]['title'], result['title'])

    def test_existing_project_keeps_saved_title(self):
        saved = {'scriptId': 'existing', 'title': '原專案', 'status': 'created'}
        self.assertEqual(provision_project({'runId': 'test', 'provisionedProject': saved}, Mock()), saved)
