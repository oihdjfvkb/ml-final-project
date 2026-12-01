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

    def test_file_scoped_drive_removes_full_drive_only(self):
        scopes = project_scopes({'mode': 'quick'}, file_scoped=True)
        self.assertNotIn(AUTH + 'drive', scopes)
        self.assertIn(AUTH + 'drive.file', scopes)
        self.assertIn(AUTH + 'spreadsheets', scopes)
        self.assertIn(AUTH + 'script.external_request', scopes)
        self.assertNotIn(AUTH + 'script.send_mail', scopes)

    def test_sheets_api_omits_both_full_file_scopes(self):
        scopes = project_scopes({'mode': 'sync'}, file_scoped=True, sheets_api=True)
        self.assertNotIn(AUTH + 'spreadsheets', scopes)
        self.assertNotIn(AUTH + 'drive', scopes)
        self.assertIn(AUTH + 'drive.file', scopes)

    def test_quick_sheets_api_keeps_mail_and_spreadsheet_scopes_out(self):
        scopes = project_scopes({'mode': 'quick'}, file_scoped=True, sheets_api=True)
        self.assertNotIn(AUTH + 'spreadsheets', scopes)
        self.assertNotIn(AUTH + 'drive', scopes)
        self.assertNotIn(AUTH + 'script.send_mail', scopes)
        self.assertIn(AUTH + 'drive.file', scopes)
        self.assertIn(AUTH + 'script.external_request', scopes)

    def test_edit_trigger_features_require_spreadsheet_scope(self):
        for config in ({'mode': 'quick', 'autoSort': {'column': 'date'}},
                       {'mode': 'quick', 'inputBlocks': [{'label': '新增'}]},
                       {'mode': 'sync', 'autoSort': {'column': 'date'}}):
            with self.subTest(config=config):
                scopes = project_scopes(config, file_scoped=True, sheets_api=True)
                self.assertIn(AUTH + 'spreadsheets', scopes)
                self.assertIn(AUTH + 'drive.file', scopes)
                self.assertNotIn(AUTH + 'drive', scopes)

    def test_empty_edit_trigger_settings_do_not_expand_scope(self):
        scopes = project_scopes({'mode': 'quick', 'inputBlocks': []}, file_scoped=True, sheets_api=True)
        self.assertNotIn(AUTH + 'spreadsheets', scopes)

    def test_default_quick_scope_behavior_is_unchanged(self):
        self.assertEqual(project_scopes({'mode': 'quick'}),
                         [scope for scope in SCRIPT_SCOPES if scope != AUTH + 'script.send_mail'])

    def test_new_project_uses_file_title(self):
        state = {'runId': 'test', 'fileTitle': '學生成績'}
        with patch('cloud.google_request', return_value={'scriptId': 'test-id'}) as request:
            result = provision_project(state, Mock(), authorization=('offline', 'offline'))
        self.assertEqual(result['title'], '學生成績')
        self.assertEqual(request.call_args.args[3]['title'], result['title'])

    def test_existing_project_keeps_saved_title(self):
        saved = {'scriptId': 'existing', 'title': '原專案', 'status': 'created'}
        self.assertEqual(provision_project({'runId': 'test', 'provisionedProject': saved}, Mock()), saved)
