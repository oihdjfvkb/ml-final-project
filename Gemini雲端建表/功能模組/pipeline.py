"""Turn a plain-language request into validated JSON and an Apps Script project."""

import argparse
import hashlib
import json
import subprocess
import tempfile
from pathlib import Path
from urllib.request import ProxyHandler, Request, build_opener

from keywords import KEYWORD_TABLE, SYSTEM, validate_keywords
from keyword_descriptions import describe_keywords
from deploy import ACCESS_LEVELS, deploy_web_app


HERE = Path(__file__).resolve().parent
PROTOTYPE = HERE
ENGINE_CHECK = """
const fs = require('node:fs');
const vm = require('node:vm');
const engine = vm.createContext({});
vm.runInContext(fs.readFileSync(process.argv[1], 'utf8'), engine);
try {
  engine.validateConfig_(JSON.parse(fs.readFileSync(0, 'utf8')));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
"""


def validate_project(config):
    validate_keywords(config)
    if config["mode"] in {"submit", "sync"} and not config["rows"]:
        raise ValueError("$.rows：分表模式需要至少一筆真實分配資料，請補充名單")
    result = subprocess.run(
        ["node", "-e", ENGINE_CHECK, str(PROTOTYPE / "Engine.gs")],
        input=json.dumps(config, ensure_ascii=False).encode("utf-8"),
        capture_output=True, timeout=20,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if result.returncode:
        raise ValueError("Apps Script 設定檢查：" + result.stderr.decode("utf-8", errors="replace").strip())


def generate_config(description, model):
    opener = build_opener(ProxyHandler({}))
    system = SYSTEM + "依使用者實際提供的資料建構資料列，不捏造名單或信箱。"
    messages = [{"role": "system", "content": system}, {"role": "user", "content": description}]
    for attempt in range(1, 4):
        payload = {"model": model, "format": describe_keywords(KEYWORD_TABLE), "messages": messages,
                   "stream": False, "think": False, "options": {"temperature": 0}}
        request = Request("http://127.0.0.1:11434/api/chat", data=json.dumps(payload).encode("utf-8"),
                          headers={"Content-Type": "application/json"})
        with opener.open(request, timeout=180) as reply:
            content = json.load(reply)["message"]["content"]
        try:
            config = json.loads(content)
            validate_project(config)
            return config
        except ValueError as error:
            if attempt == 3 or str(error).startswith("$.rows：分表模式需要"):
                raise
            print(f"第 {attempt} 次設定未通過，請 AI 修正\n{error}", flush=True)
            messages.extend([
                {"role": "assistant", "content": content},
                {"role": "user", "content": f"修正以下驗證錯誤並重新輸出完整 JSON，保留原始需求。\n{error}"},
            ])
    raise RuntimeError("設定未通過驗證")


def build_project(config, output_root=None):
    validate_project(config)
    output_root = HERE / "outputs" if output_root is None else output_root
    output_root.mkdir(exist_ok=True)
    directory = Path(tempfile.mkdtemp(prefix="apps_script_", dir=output_root))
    config_text = json.dumps(config, ensure_ascii=False, indent=2)
    (directory / "config.json").write_text(config_text + "\n", encoding="utf-8")
    # Embed data as a JS string literal. Model output never becomes executable source.
    literal = json.dumps(config_text, ensure_ascii=True)
    key = "generated:init:" + hashlib.sha256(config_text.encode("utf-8")).hexdigest()
    entry = f"""

function createGeneratedSpreadsheet() {{
  return resumeGeneratedJob_({json.dumps(key)}, JSON.parse({literal}));
}}
"""
    source = "\n\n".join((PROTOTYPE / filename).read_text(encoding="utf-8") for filename in ("Engine.gs", "Google.gs", "AutoSort.gs", "Time.gs", "Calculations.gs", "InputBlocks.gs"))
    initialization = (HERE / "初始化.gs").read_text(encoding="utf-8")
    (directory / "Code.gs").write_text(source + "\n\n" + initialization + entry, encoding="utf-8")
    return directory


def main():
    parser = argparse.ArgumentParser(description="口語需求 → Ollama → 驗證 JSON → Apps Script")
    inputs = parser.add_mutually_exclusive_group(required=True)
    inputs.add_argument("--request", type=Path, help="UTF-8 口語需求檔")
    inputs.add_argument("--config", type=Path, help="已有的 JSON，驗證後產生 Apps Script")
    parser.add_argument("--model", default="gemma4:12b-it-qat", help="本機 Ollama 模型名稱")
    parser.add_argument("--deploy", action="store_true", help="將產物部署成 Google Apps Script Web App")
    parser.add_argument("--access", choices=ACCESS_LEVELS, default="MYSELF", help="Web App 存取權限")
    parser.add_argument("--prepared-script-id", help="可覆寫的專用 Apps Script 專案 ID，須事先連結標準 Cloud 專案")
    parser.add_argument("--initialize", action="store_true", help="部署完成後自動初始化試算表")
    args = parser.parse_args()
    if args.initialize and (not args.deploy or not args.prepared_script_id):
        parser.error("--initialize 必須搭配 --deploy 和 --prepared-script-id")
    try:
        if args.config:
            config = json.loads(args.config.read_text(encoding="utf-8-sig"))
        else:
            description = args.request.read_text(encoding="utf-8-sig").strip()
            if not description:
                raise ValueError("請提供需求描述")
            config = generate_config(description, args.model)
        directory = build_project(config)
        print(directory, flush=True)
        if args.deploy:
            print(deploy_web_app(directory, args.access, args.prepared_script_id, args.initialize))
    except (ValueError, OSError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f"產生失敗：{error}\n")


if __name__ == "__main__":
    main()
