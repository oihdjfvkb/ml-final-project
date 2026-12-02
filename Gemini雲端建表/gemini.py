"""Gemini 3.8 Flash REST client for Google AI Studio projects."""

import json
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


MODEL = "gemini-3.8-flash"
ENDPOINT = f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent"


class GeminiError(RuntimeError):
    pass


def api_schema(schema):
    """Keep the Gemini subset; the full schema remains the local source of truth."""
    supported = {
        "type", "description", "enum", "required", "additionalProperties", "minimum",
        "maximum", "minItems", "maxItems", "format",
    }
    result = {key: value for key, value in schema.items() if key in supported}
    if "properties" in schema:
        result["properties"] = {
            key: api_schema(value) for key, value in schema["properties"].items()
        }
    if "items" in schema:
        result["items"] = api_schema(schema["items"])
    return result


class Client:
    def __init__(self, key, calls_dir):
        self.key = key
        self.calls_dir = calls_dir
        self.calls_dir.mkdir(exist_ok=True)

    def call(self, stage, system, messages, schema, thinking=None, output_format=None):
        contents = []
        for role, value in messages:
            part = {"text": value}
            if contents and contents[-1]["role"] == role:
                contents[-1]["parts"].append(part)
            else:
                contents.append({"role": role, "parts": [part]})
        generation_config = {"responseMimeType": "text/plain" if output_format == "wsl" else "application/json"}
        if stage == "config":
            if output_format != "wsl":
                raise ValueError("設定生成僅支援 WSL 格式")
        else:
            generation_config["responseJsonSchema"] = api_schema(schema)
        if thinking:
            generation_config["thinkingConfig"] = {"thinkingLevel": thinking}
        payload = {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": contents,
            "generationConfig": generation_config,
        }
        for attempt in range(3):
            record = {"stage": stage, "model": MODEL, "request": payload}
            started = time.monotonic()
            retry = False
            try:
                request = Request(
                    ENDPOINT, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                    headers={"Content-Type": "application/json", "x-goog-api-key": self.key},
                )
                with urlopen(request, timeout=120) as response:
                    raw = json.load(response)
                candidate = (raw.get("candidates") or [{}])[0]
                parts = candidate.get("content", {}).get("parts", [])
                content = "".join(part.get("text", "") for part in parts if not part.get("thought"))
                record.update(response=content, finishReason=candidate.get("finishReason"),
                              usage=raw.get("usageMetadata"), modelVersion=raw.get("modelVersion"))
                if not content or candidate.get("finishReason") != "STOP":
                    raise GeminiError(f"Gemini 回覆未完成（{candidate.get('finishReason') or raw.get('promptFeedback', {}).get('blockReason') or '無候選回覆'}）")
                return content
            except HTTPError as error:
                record["error"] = f"Gemini HTTP {error.code}"
                with error:
                    try:
                        detail = json.load(error).get("error", {}).get("message", "")
                    except (ValueError, OSError):
                        detail = ""
                if detail:
                    record["error"] += "：" + str(detail).replace(self.key, "[redacted]")[:1000]
                retry = error.code in {500, 502, 503, 504}
            except (URLError, TimeoutError) as error:
                record["error"] = f"Gemini 連線失敗（{type(error).__name__}）"
                retry = True
            except GeminiError as error:
                record["error"] = str(error)
            finally:
                record["seconds"] = round(time.monotonic() - started, 3)
                path = self.calls_dir / f"{time.time_ns()}_{stage}.json"
                with path.open("x", encoding="utf-8") as handle:
                    json.dump(record, handle, ensure_ascii=False, indent=2)
            if not retry or attempt == 2:
                raise GeminiError(record["error"] + "。本機任務可用 --resume 續跑。")
            time.sleep(2 ** attempt)
