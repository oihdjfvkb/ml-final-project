"""Local graphical wrapper for the existing interactive CLI."""
import os
import json
import queue
import re
import subprocess
import sys
import threading
import time
import webbrowser
import secrets
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import tkinter as tk
from urllib.parse import urlsplit, parse_qs, urlencode
from pathlib import Path
from tkinter import messagebox, scrolledtext, simpledialog, ttk

HERE = Path(__file__).resolve().parent
# Keep the GUI windowless while giving the command-line worker its piped stdin/stdout.
WORKER_PYTHON = sys.executable
if os.name == "nt" and Path(sys.executable).name.lower() == "pythonw.exe":
    WORKER_PYTHON = str(Path(sys.executable).with_name("python.exe"))
LOCAL_OAUTH_FILE = HERE / "oauth-client.local.json"
LINK_HOSTS = {"accounts.google.com", "script.google.com", "docs.google.com"}
AUTH_GUIDE = ("請用建立表格的 Google 帳號，核對應用程式名稱和要求的權限後再授權。"
              "測試版可能顯示「未經 Google 驗證」；認不出應用程式或不同意權限時，請先取消。"
              "授權完成後回到原本的建表頁。")


def deployment_review(config):
    default_scope = "sheet" if config["mode"] == "quick" else "data"
    scopes = {"data": "僅已載入的資料列", "sheet": "整欄，含目前空白列"}
    options = [
        f"・{column['label']}：{'、'.join(column['options'])}（{scopes[column.get('dropdownRows', default_scope)]}）"
        for column in config["columns"] if column.get("options")
    ]
    lines = ["下拉欄位（來自實際建表設定）：", *(options or ["無"])]
    statistics = config.get("statistics", [])
    lines += ["", "建表時會顯示的統計項目："]
    for stat in statistics:
        if stat["type"] == "capacity":
            lines.append(f"・{stat['label']}（固定 {stat['capacity']}）")
        else:
            lines.append("・" + stat["label"])
    if not statistics:
        lines.append("無")
    if config["mode"] != "quick":
        if config.get("workflow", {}).get("submissionActor") == "assignee":
            lines += ["", "正式送出：填寫者可在分表勾選整份送出，由背景程式處理。承辦人也可以代送。"]
        else:
            lines += ["", "正式送出：承辦人從總表「管理」送出並回寫。"]
    return "\n".join(lines)


def local_usage_guide(config):
    lines = ["開啟總表，核對「資料」分頁的欄位和內容。"]
    flow = config.get("workflow")
    if flow:
        lines.append("承辦人：到總表「管理」寄送邀請。填寫者用受邀帳號開啟自己的分表。")
        if flow.get("submissionActor") == "assignee":
            lines.append("填寫者在「送出」分頁勾選送出，等狀態顯示已回寫並鎖定。")
        else:
            lines.append("填完通知承辦人，由承辦人在總表「管理」按「送出並回寫」。")
        if config["mode"] == "sync":
            lines.append("需要定時同步時，到「管理」啟用；同步暫存不等於正式送出。")
    if config.get("statistics"):
        lines.append("統計結果在總表的「統計」分頁。")
    return "\n".join(lines)


def clickable_google_url(raw):
    try:
        url = urlsplit(raw)
        if url.scheme != "https" or url.netloc not in LINK_HOSTS:
            return False
        if url.netloc == "accounts.google.com":
            return (url.path in {"/o/oauth2/auth", "/o/oauth2/v2/auth"}
                    and parse_qs(url.query).get("response_type") == ["code"])
        if url.netloc == "script.google.com":
            return bool(re.fullmatch(r"/macros/s/[\w-]+/exec|/d/[\w-]+/edit", url.path)) and not url.query
        return (bool(re.fullmatch(r"/spreadsheets/d/[\w-]+/edit", url.path))
                and (not url.query or bool(re.fullmatch(r"gid=\d+", url.query))))
    except ValueError:
        return False


class Window:
    def __init__(self, root):
        self.root = root
        self.process = None
        self.waiting = False
        self.output_tail = ""
        self.initial_request = None
        self.run_folder = None
        self.line_buffer = ""
        self.auto_continue = False
        self.after_worker_exit = None
        self.completed_task = False
        self.chat_worker = False
        self.busy_since = None
        self.busy_text = ""
        self.link_count = 0
        self.events = queue.Queue()
        self.callback_server = None
        root.title("AI 試算表助手：本機測試")
        root.geometry("900x720")
        frame = ttk.Frame(root, padding=12)
        frame.pack(fill="both", expand=True)
        ttk.Label(frame, text="AI 試算表助手（本機測試）", font=("Microsoft JhengHei", 16, "bold")).pack(anchor="w")
        ttk.Label(frame, text="使用付費 Gemini API；請使用虛構資料。確認方案後會開啟 Google 授權與建表頁面。", wraplength=840).pack(anchor="w", pady=5)
        ttk.Label(frame, text="選擇模式").pack(anchor="w")
        self.mode = ttk.Combobox(frame, state="readonly", values=["建立單表", "分發後收回", "分發並持續同步"])
        self.mode.current(0)
        self.mode.pack(fill="x", pady=3)
        ttk.Label(frame, text="描述需求、回答 AI，或提出問題").pack(anchor="w")
        self.entry = scrolledtext.ScrolledText(frame, height=5, wrap="word", font=("Microsoft JhengHei", 11))
        self.entry.pack(fill="x", pady=4)
        buttons = ttk.Frame(frame)
        buttons.pack(fill="x", pady=4)
        ttk.Button(buttons, text="開始新任務", command=self.start).pack(side="left", padx=(0, 5))
        ttk.Button(buttons, text="送出回覆或提問", command=self.send).pack(side="left", padx=5)
        ttk.Button(buttons, text="確認方案並開始建表", command=self.confirm_plan).pack(side="left", padx=5)
        cloud = ttk.Frame(frame)
        cloud.pack(fill="x", pady=4)
        self.cloud_buttons = cloud
        self.revise_button = ttk.Button(cloud, text="重新修改", command=lambda: self.start(revise=True))
        self.edit_draft_button = ttk.Button(cloud, text="修改需求", command=lambda: self.start(revise=True, draft_only=True))
        self.selection = ttk.Label(frame, wraplength=840)
        self.selection.pack(anchor="w")
        self.update_selection()
        self.status = ttk.Label(frame, text="等待輸入需求。", wraplength=840)
        self.status.pack(anchor="w", pady=(4, 0))
        self.progress = ttk.Progressbar(frame, mode="indeterminate")
        self.progress.pack(fill="x", pady=(2, 6))
        ttk.Label(frame, text="執行與回覆紀錄").pack(anchor="w")
        self.log = scrolledtext.ScrolledText(frame, wrap="word", state="disabled", font=("Microsoft JhengHei", 10))
        self.log.pack(fill="both", expand=True)
        self.append("請輸入需求，選擇模式，然後按「開始新任務」。\n")
        root.protocol("WM_DELETE_WINDOW", self.close)
        root.after(100, self.poll)

    def set_busy(self, message):
        if self.busy_since is None:
            self.progress.start(75)
        self.busy_since = time.monotonic()
        self.busy_text = message
        self.refresh_progress()

    def ready(self, message):
        self.busy_since = None
        self.progress.stop()
        self.progress.configure(value=0)
        self.status.configure(text=message)

    def refresh_progress(self):
        if self.busy_since is not None:
            seconds = int(time.monotonic() - self.busy_since)
            self.status.configure(text=f"{self.busy_text}｜已等待 {seconds} 秒。請勿關閉此視窗。")

    def append(self, text):
        self.log.configure(state="normal")
        start = self.log.index("end-1c")
        self.log.insert("end", text)
        if "\n" in text:
            first = self.log.index(f"{start} linestart")
            last = self.log.index("end-1c linestart")
            cursor = first
            while self.log.compare(cursor, "<", last):
                line = self.log.get(cursor, f"{cursor} lineend")
                match = re.fullmatch(r"(?:(?:建表頁面|初始化網頁|總表|Web App|編輯器)[:：]?\s+)?(https://\S+)", line)
                if match and clickable_google_url(match[1]):
                    self.tag_link(f"{cursor}+{match.start(1)}c", f"{cursor}+{match.end(1)}c", match[1])
                cursor = self.log.index(f"{cursor}+1l linestart")
        self.log.see("end")
        self.log.configure(state="disabled")

    def append_link(self, url):
        self.append(url + "\n")

    def tag_link(self, start, end, url):
        self.link_count += 1
        tag = f"url{self.link_count}"
        self.log.tag_add(tag, start, end)
        self.log.tag_configure(tag, foreground="#1864b3", underline=True)
        self.log.tag_bind(tag, "<Button-1>", lambda event: webbrowser.open(url))
        self.log.tag_bind(tag, "<Enter>", lambda event: self.log.configure(cursor="hand2"))
        self.log.tag_bind(tag, "<Leave>", lambda event: self.log.configure(cursor=""))

    def start(self, revise=False, draft_only=False):
        if not revise and self.process is not None and self.waiting and self.process.poll() is None:
            if not self.entry.get("1.0", "end").strip():
                messagebox.showwarning("請輸入需求", "請先描述你想建立的表格。")
                return
            self.switch_task(self.start)
            return
        if self.process is not None:
            messagebox.showinfo("任務進行中", "請等待目前操作完成。")
            return
        request = self.entry.get("1.0", "end").strip()
        if not request:
            messagebox.showwarning("請輸入需求", "請先描述想修改的地方。" if revise else "請先描述你想建立的表格。")
            return
        if revise and not self.run_folder:
            messagebox.showinfo("尚無任務", "請先建立要修改的表格。")
            return
        if revise:
            try:
                original = json.loads((self.run_folder / "session.json").read_text(encoding="utf-8"))
                if not original.get("config") or not original.get("artifact"):
                    raise ValueError("請選擇已產生 Apps Script 的任務。")
            except (OSError, ValueError) as exc:
                messagebox.showerror("無法重新修改", str(exc))
                return
        key_file = HERE / ".evn"
        if not key_file.is_file():
            messagebox.showerror("找不到設定檔", "找不到專案資料夾中的 .evn。請由使用者自行設定 Gemini API key。")
            return
        mode = ("quick", "submit", "sync")[self.mode.current()]
        action = ["--revise", str(self.run_folder)] if revise else ["--mode", mode]
        if revise and not draft_only:
            cloud = original.get("cloud") or {}
            if cloud.get("revisionCleanup") and cloud.get("webAppUrl"):
                cleanup = messagebox.askyesnocancel(
                    "如何處理舊版？",
                    "新版建好後，要清理上一版的總表、分表和使用說明嗎？\n\n"
                    "是：新版完成後，先逐一核對舊檔，再確認移到垃圾桶。\n"
                    "否：保留舊版。\n取消：返回目前任務。",
                    parent=self.root,
                )
                if cleanup is None:
                    return
                if cleanup:
                    action.append("--offer-cleanup")
        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        env["PYTHONPATH"] = str(HERE / "部署測試依賴") + os.pathsep + env.get("PYTHONPATH", "")
        try:
            self.process = subprocess.Popen(
                [WORKER_PYTHON, "-u", str(HERE / "main.py"), "--gui", "--paid-tier", "--key-file", str(key_file), *action],
                cwd=HERE, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace", bufsize=1,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError as exc:
            messagebox.showerror("無法啟動", str(exc))
            return
        self.append("\n--- 依原任務規劃新版，原檔保留 ---\n" if revise else "\n--- 開始新任務 ---\n")
        self.auto_continue = False
        self.run_folder = None
        self.completed_task = False
        self.revise_button.pack_forget()
        self.edit_draft_button.pack_forget()
        self.stop_callback()
        self.line_buffer = ""
        self.update_selection()
        self.waiting = False
        self.output_tail = ""
        self.initial_request = request
        self.set_busy("正在啟動任務")
        threading.Thread(target=self.read_output, args=(self.process,), daemon=True).start()
        self.entry.delete("1.0", "end")

    def read_output(self, process):
        while True:
            char = process.stdout.read(1)
            if not char:
                break
            self.events.put(("output", char))
        self.events.put(("exit", process.wait()))

    def poll(self):
        chunks = []
        exit_code = None
        while True:
            try:
                kind, value = self.events.get_nowait()
            except queue.Empty:
                break
            if kind == "output":
                chunks.append(value)
            elif kind == "completed":
                run_folder, server, result = value
                if self.run_folder == run_folder and self.callback_server is server:
                    self.stop_callback()
                    self.show_completed(result)
                    try:
                        receipt = run_folder / "web-completion.json"
                        temp = receipt.with_suffix(".tmp")
                        temp.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
                        temp.replace(receipt)
                    except OSError:
                        self.append("本機未能保存完成紀錄。可再按「確認方案並開始建表」取得結果。\n")
            else:
                exit_code = value
        if chunks:
            output = "".join(chunks)
            self.line_buffer += output
            lines = self.line_buffer.split("\n")
            self.line_buffer = lines.pop()
            for line in lines:
                if "任務資料夾 " in line:
                    self.run_folder = Path(line.split("任務資料夾 ", 1)[1].strip())
                    self.update_selection()
                if line.startswith("進度："):
                    self.set_busy(line.removeprefix("進度："))
            self.output_tail = (self.output_tail + output)[-256:]
            if self.output_tail.endswith("> ") and not self.waiting:
                self.waiting = True
                self.ready("請依下方提示操作。")
            self.append(output)
            if self.waiting and self.initial_request is not None:
                request, self.initial_request = self.initial_request, None
                self.write(request)
        if exit_code is not None:
            self.process = None
            self.waiting = False
            if self.chat_worker:
                self.chat_worker = False
                self.ready("可繼續提問，或按「重新修改」另建新版。" if exit_code == 0
                           else "回覆未完成，請查看下方紀錄後再試。")
            else:
                self.ready("本機步驟已結束。" if exit_code == 0 else "這次操作未完成。下方有原因和接續方式。")
            if self.after_worker_exit is not None:
                action, self.after_worker_exit = self.after_worker_exit, None
                self.auto_continue = False
                self.root.after_idle(action)
            elif self.auto_continue:
                if exit_code == 0:
                    self.root.after_idle(self.next_stage)
                else:
                    self.auto_continue = False
        self.refresh_progress()
        self.root.after(100, self.poll)

    def show_completed(self, result):
        self.completed_task = True
        self.edit_draft_button.pack_forget()
        self.revise_button.pack(side="left", padx=5)
        self.ready("建表完成。可送出回覆或提問；需要改表時，按「重新修改」。")
        self.append("\n建表完成，請先核對總表。\n")
        if result.get("masterUrl"):
            self.append_link(result["masterUrl"])
        if result.get("guideText"):
            self.append("\n使用說明\n" + result["guideText"] + "\n")

    def confirm_plan(self):
        if self.process is None:
            if self.run_folder:
                self.continue_auto()
            else:
                messagebox.showinfo("尚無任務", "請先開始新任務。")
            return
        if not self.waiting or self.process.poll() is not None:
            messagebox.showinfo("請稍候", "請先等 AI 回覆方案並進入確認步驟。")
            return
        try:
            state = json.loads((self.run_folder / "session.json").read_text(encoding="utf-8"))
            draft = state.get("draft") or {}
        except (OSError, ValueError, TypeError, AttributeError) as exc:
            messagebox.showerror("無法確認方案", f"讀取目前方案失敗：{exc}")
            return
        if draft.get("questions"):
            messagebox.showinfo("請先回答問題", "請先回答方案中列出的問題，再確認建表。")
            return
        if draft.get("unsupported") and not messagebox.askokcancel(
            "確認目前限制", "以下功能目前無法實作，確認接受後會依目前規劃繼續建表：\n\n"
            + "\n".join("・" + item for item in draft["unsupported"])):
            return
        self.auto_continue = True
        self.write("確認")

    def stop_callback(self):
        server, self.callback_server = self.callback_server, None
        if server:
            def close_server():
                server.shutdown()
                server.server_close()
            threading.Thread(target=close_server, daemon=True).start()

    def start_callback(self, state):
        self.stop_callback()
        secret = secrets.token_urlsafe(32)
        run_folder, run_id = self.run_folder, state["runId"]
        config = state["config"]
        fallback_guide = local_usage_guide(config)
        if config["mode"] == "quick":
            expected = 0
        else:
            index = next(i for i, col in enumerate(config["columns"])
                         if col["id"] == config["workflow"]["assigneeColumn"])
            expected = len({row[index].strip().lower() for row in config["rows"]})
        events = self.events

        class Handler(BaseHTTPRequestHandler):
            def do_OPTIONS(self):
                if self.path != "/" + secret:
                    self.send_error(404)
                    return
                self.send_response(204)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
                self.send_header("Access-Control-Allow-Private-Network", "true")
                self.end_headers()

            def do_POST(self):
                if self.path != "/" + secret:
                    self.send_error(404)
                    return
                try:
                    size = int(self.headers.get("Content-Length", "0"))
                    if not 0 < size <= 16384:
                        raise ValueError("invalid size")
                    result = json.loads(self.rfile.read(size))
                    url = result.get("masterUrl", "")
                    if (result.get("runId") != run_id or result.get("done") is not True
                            or type(result.get("count")) is not int or result["count"] != expected
                            or not isinstance(url, str) or not clickable_google_url(url)
                            or urlsplit(url).netloc != "docs.google.com"
                            or not isinstance(result.get("guideText", ""), str)):
                        raise ValueError("invalid result")
                except (ValueError, TypeError, AttributeError):
                    self.send_error(400)
                    return
                if not result.get("guideText"):
                    result["guideText"] = fallback_guide
                events.put(("completed", (run_folder, self.server, result)))
                self.send_response(204)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()

            def log_message(self, format, *args):
                pass

        self.callback_server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server = self.callback_server
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{server.server_port}/{secret}"

    def continue_auto(self):
        if self.process is not None:
            messagebox.showinfo("任務進行中", "請先等目前程序完成。")
            return
        if self.run_folder:
            try:
                state = json.loads((self.run_folder / "session.json").read_text(encoding="utf-8"))
            except (OSError, ValueError) as exc:
                messagebox.showerror("無法讀取任務", str(exc))
                return
            if not state.get("config") or not state.get("artifact"):
                self.resume_planning(build=bool(state.get("approvedPlan")))
                return
            self.next_stage()

    def resume_planning(self, *, build=False):
        key_file = HERE / ".evn"
        if not key_file.is_file():
            messagebox.showerror("找不到設定檔", "找不到專案資料夾中的 .evn。")
            return
        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        env["PYTHONPATH"] = str(HERE / "部署測試依賴") + os.pathsep + env.get("PYTHONPATH", "")
        try:
            self.process = subprocess.Popen(
                [WORKER_PYTHON, "-u", str(HERE / "main.py"), "--gui", "--paid-tier", "--key-file", str(key_file),
                 "--resume", str(self.run_folder)],
                cwd=HERE, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace", bufsize=1,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError as exc:
            messagebox.showerror("無法繼續任務", str(exc))
            return
        self.waiting = False
        self.output_tail = ""
        self.line_buffer = ""
        self.initial_request = None
        self.auto_continue = build
        self.set_busy("正在載入原任務")
        threading.Thread(target=self.read_output, args=(self.process,), daemon=True).start()

    def next_stage(self):
        self.auto_continue = False
        if not self.run_folder:
            self.append("請先選擇任務資料夾。\n")
            return
        try:
            state = json.loads((self.run_folder / "session.json").read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError) as exc:
            self.auto_continue = False
            messagebox.showerror("無法讀取任務", f"請重新選擇任務資料夾。\n{exc}")
            return
        if not state.get("artifact") or not state.get("config"):
            self.auto_continue = False
            self.append("尚未完成方案確認或 Script 產生，請先完成該階段。\n")
            return
        cloud = state.get("cloud") or {}
        receipt = self.run_folder / "web-completion.json"
        if receipt.is_file():
            try:
                result = json.loads(receipt.read_text(encoding="utf-8"))
                if result["runId"] == state["runId"] and result["done"] is True:
                    self.show_completed(result)
                    return
            except (OSError, ValueError, KeyError, TypeError):
                pass
        if cloud.get("initialization"):
            self.show_completed(cloud["initialization"])
            return
        if cloud.get("browserInit") and cloud.get("webAppUrl"):
            if cloud.get("access") != "MYSELF":
                self.append("此任務使用舊版分帳入口。請開新任務以使用總表管理流程。\n")
                return
            url = cloud["webAppUrl"]
            self.ready("正在等待網頁完成建表。若頁面關閉，可再按「確認方案並開始建表」。")
            if not clickable_google_url(url) or urlsplit(url).netloc != "script.google.com":
                self.append("建表頁網址格式不正確，請核對任務紀錄。\n")
                return
            try:
                callback = self.start_callback(state)
            except (OSError, KeyError, ValueError, TypeError) as exc:
                self.append(f"無法開啟本機完成通知：{exc}\n")
                return
            self.append(
                AUTH_GUIDE + "若畫面仍停在授權提示，請重新整理一次。"
                "完成時會顯示分表數和總表連結。\n"
            )
            launch_url = url + "?" + urlencode({"localCallback": callback})
            if not webbrowser.open(launch_url):
                self.append("瀏覽器未自動開啟，請再按「確認方案並開始建表」重試。\n")
            return
        if cloud and not cloud.get("browserInit"):
            self.append("這個任務已有舊版部署。請開新任務使用新版建表流程。\n")
            return
        review = deployment_review(state["config"])
        self.edit_draft_button.pack(side="left", padx=5)
        if not messagebox.askokcancel("核對建表設定", review + "\n\n若設定不符，取消後輸入需求並按「修改需求」。"):
            self.ready("已取消這次建表。可再按「確認方案並開始建表」，或按「修改需求」。")
            return
        title = state.get("fileTitle")
        if not title:
            stamp = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H%M%S")
            title = simpledialog.askstring(
                "確認檔名", "可沿用預設檔名，或輸入你想用的名稱：",
                initialvalue=state["config"]["title"][:140] + " " + stamp, parent=self.root,
            )
            if title is None:
                self.ready("已取消這次建表。可再按「確認方案並開始建表」重選檔名。")
                return
            title = title.strip()
            if not title or len(title) > 160 or any(ord(c) < 32 for c in title):
                messagebox.showwarning("檔名不合規格", "請再按「確認方案並開始建表」，輸入 1～160 字的檔名。")
                return
        self.auto_continue = True
        self.deploy_web(title)

    def switch_task(self, action):
        if not messagebox.askyesno("切換任務", "目前對話已保存。要離開這個任務嗎？", parent=self.root):
            return
        if self.write("暫停", internal=True):
            self.after_worker_exit = action

    def update_selection(self):
        run = self.run_folder.name if self.run_folder else "尚未選擇"
        oauth = "已找到本機設定" if LOCAL_OAUTH_FILE.is_file() else "缺少 oauth-client.local.json"
        self.selection.configure(text=f"任務：{run}；OAuth JSON：{oauth}")

    def deploy_web(self, title):
        if self.process is not None:
            messagebox.showinfo("任務進行中", "請先等目前程序完成。")
            return
        if not self.run_folder:
            self.auto_continue = False
            messagebox.showinfo("請先選擇任務", "請先選擇任務資料夾。")
            return
        self.update_selection()
        if not LOCAL_OAUTH_FILE.is_file():
            self.auto_continue = False
            self.ready("部署暫停：找不到 OAuth 設定檔。")
            self.append("請將電腦版 OAuth JSON 放在程式資料夾，命名為 oauth-client.local.json，再按「確認方案並開始建表」。\n")
            return
        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        env["PYTHONPATH"] = str(HERE / "部署測試依賴") + os.pathsep + env.get("PYTHONPATH", "")
        try:
            self.process = subprocess.Popen(
                [WORKER_PYTHON, "-u", str(HERE / "main.py"), "--gui", "--resume", str(self.run_folder),
                 "--deploy-web", "--oauth-client", str(LOCAL_OAUTH_FILE), "--file-title=" + title],
                cwd=HERE, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                text=True, encoding="utf-8", errors="replace", bufsize=1,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError as exc:
            messagebox.showerror("無法啟動", str(exc))
            return
        self.waiting = False
        self.output_tail = ""
        self.initial_request = None
        self.line_buffer = ""
        self.set_busy("正在準備 Google 授權與部署")
        self.append("\n正在準備部署，Google 授權頁會在瀏覽器開啟。"
                    + AUTH_GUIDE + "若沒有自動開啟，請點下方的授權網址。\n")
        threading.Thread(target=self.read_output, args=(self.process,), daemon=True).start()

    def write(self, text, *, internal=False):
        if not self.process or self.process.poll() is not None:
            messagebox.showinfo("尚無進行中的任務", "請先開始新任務。")
            return
        if not self.waiting:
            messagebox.showinfo("請稍候", "程式正在處理，請等回覆與輸入提示出現後再操作。")
            return
        # The existing CLI reads one line per turn.
        text = " ".join(text.splitlines()).strip()
        if not text:
            return
        try:
            self.process.stdin.write(text + "\n")
            self.process.stdin.flush()
            self.waiting = False
            self.output_tail = ""
            stage = "正在產生設定與 Apps Script" if text == "確認" else (
                "正在切換任務" if internal else "AI 正在整理需求")
            self.set_busy(stage)
            if not internal:
                self.append(f"\n你：{text}\n")
            return True
        except (BrokenPipeError, OSError):
            messagebox.showerror("無法送出", "程式已停止，請查看執行紀錄。")

    def send(self):
        text = self.entry.get("1.0", "end").strip()
        if not text:
            return
        if self.completed_task and self.process is None:
            if self.start_post_build_chat(text):
                self.entry.delete("1.0", "end")
        elif self.write(text):
            self.entry.delete("1.0", "end")

    def start_post_build_chat(self, text):
        key_file = HERE / ".evn"
        if not key_file.is_file():
            messagebox.showerror("找不到設定檔", "找不到專案資料夾中的 .evn。")
            return False
        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        env["PYTHONPATH"] = str(HERE / "部署測試依賴") + os.pathsep + env.get("PYTHONPATH", "")
        try:
            self.process = subprocess.Popen(
                [WORKER_PYTHON, "-u", str(HERE / "main.py"), "--gui", "--paid-tier", "--key-file", str(key_file),
                 "--resume", str(self.run_folder), "--post-build-chat"],
                cwd=HERE, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                text=True, encoding="utf-8", errors="replace", bufsize=1,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError as exc:
            messagebox.showerror("無法送出", str(exc))
            return False
        self.chat_worker = True
        self.auto_continue = False
        self.waiting = False
        self.output_tail = self.line_buffer = ""
        self.initial_request = text
        self.set_busy("正在送出提問")
        threading.Thread(target=self.read_output, args=(self.process,), daemon=True).start()
        return True

    def close(self):
        if self.process and self.process.poll() is None:
            if not messagebox.askokcancel("關閉視窗", "任務仍在執行，關閉會中斷目前程序。確定關閉？"):
                return
            self.process.terminate()
        self.stop_callback()
        self.root.destroy()


if __name__ == "__main__":
    window = tk.Tk()
    Window(window)
    window.mainloop()
