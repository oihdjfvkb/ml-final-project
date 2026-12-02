"""WSL parsing and the production configuration-generation boundary."""
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

APP = Path(__file__).resolve().parents[1] / 'Gemini雲端建表'
sys.path.insert(0, str(APP))
import main
import wsl
from gemini import Client


class WslIntegrationTests(unittest.TestCase):
    def test_roundtrip_separators_and_literals(self):
        config = {'mode':'quick', 'title':'測試', 'columns':[
            {'id':'name','label':'項目|名稱','options':['甲;乙','丙|丁']},
            {'id':'result','label':'結果','calculation':{'op':'if','args':[
                {'column':'name'}, {'value':'甲|乙\n下一行'}, {'value':'否'}]}}],
            'rows':[['甲;乙', None]]}
        self.assertEqual(wsl.loads(wsl.dumps(config)), config)

    def test_malformed_input_produces_validation_error(self):
        for text in ('mode quick\ncol only', 'mode quick\ncol x|x|=if("未完成)',
                     'mode sync\nwf assigneeSubmit=maybe'):
            with self.subTest(text=text), self.assertRaises(ValueError):
                wsl.loads(text)

    def test_legacy_config_and_json_model_response_are_rejected(self):
        old = {'mode':'sync', 'title':'舊資料', 'columns':[], 'rows':[],
               'workflow':{'submissionActor':'assignee'}}
        with self.assertRaisesRegex(ValueError, '不支援舊版'):
            wsl.dumps(old)
        with self.assertRaises(ValueError):
            main.validate_config(old, 'sync')
        with self.assertRaises(ValueError):
            wsl.loads('{"mode":"quick","title":"舊回覆"}')

    def test_invalid_wsl_retries_and_retains_json_validator(self):
        class Fake:
            def __init__(self): self.calls = []
            def call(self, stage, prompt, messages, schema, **kw):
                self.calls.append((list(messages), kw))
                return 'mode quick\ncol broken' if len(self.calls) == 1 else 'mode quick\ntitle 測試\ncol name|姓名\nrow 小安'
        client = Fake()
        state = {'mode':'quick', 'userTurns':['需求'], 'approvedPlan':'已確認'}
        main.generate_build_config(client, state, lambda: None)
        self.assertEqual(state['config']['rows'], [['小安']])
        self.assertEqual(client.calls[0][1], {'thinking':'low', 'output_format':'wsl'})
        self.assertEqual(client.calls[1][1], {'output_format':'wsl'})
        self.assertIn('完整 WSL', state['feedback'][0]['feedback'])

    def test_client_sends_text_for_wsl_and_json_for_planning(self):
        class Response:
            def __enter__(self): return self
            def __exit__(self, *_): pass
            def read(self): return b'{"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"ok"}]}}]}'
        import tempfile
        with tempfile.TemporaryDirectory() as directory, patch('gemini.urlopen', return_value=Response()) as send:
            client = Client('test-key', Path(directory))
            client.call('config','WSL instructions',[('user','需求')],{'type':'object'},output_format='wsl')
            payload=json.loads(send.call_args.args[0].data)
            self.assertEqual(payload['generationConfig']['responseMimeType'],'text/plain')
            self.assertNotIn('responseJsonSchema',payload['generationConfig'])
            self.assertEqual(payload['systemInstruction']['parts'][0]['text'],'WSL instructions')
            client.call('planning','plan',[('user','需求')],{'type':'object'})
            payload=json.loads(send.call_args.args[0].data)
            self.assertEqual(payload['generationConfig']['responseMimeType'],'application/json')
            self.assertIn('responseJsonSchema',payload['generationConfig'])

if __name__ == '__main__':
    unittest.main()
