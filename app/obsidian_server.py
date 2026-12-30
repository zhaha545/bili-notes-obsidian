#!/usr/bin/env python3
"""Local web app for 发送 B 站链接 → 本地逐字稿 → 本地知识笔记 → Obsidian."""
from __future__ import annotations

import copy
import datetime as dt
import json
import mimetypes
import os
import queue
import re
import signal
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse

APP_ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = APP_ROOT / "scripts"
STATIC_DIR = APP_ROOT / "app" / "obsidian_public"
sys.path.insert(0, str(SCRIPTS_DIR))
from bili_to_transcript import detect_vault  # noqa: E402
from course_note_generator import DEFAULT_DEEPSEEK_MODEL, load_user_config  # noqa: E402
from obsidian_naming import TRANSCRIPT_FOLDER  # noqa: E402

APP_ID = "bili-notes-obsidian"
PORT = int(os.environ.get("BILI_NOTES_PORT", "47833"))
VAULT = Path(os.environ.get("BILI_NOTES_VAULT") or detect_vault()).expanduser().resolve()
TRANSCRIPT_SCRIPT = SCRIPTS_DIR / "bili_to_transcript.py"
NOTE_SCRIPT = SCRIPTS_DIR / "course_note_generator.py"
CACHE_HOME = Path(os.environ.get("BILI_NOTES_HOME", str(APP_ROOT / ".cache"))).expanduser().resolve()
STATE_DIR = Path(os.environ.get("BILI_NOTES_STATE_DIR", str(CACHE_HOME / "bili-obsidian-app"))).expanduser()
HISTORY_FILE = STATE_DIR / "history.json"
VERSION = json.loads((APP_ROOT / "package.json").read_text(encoding="utf-8")).get("version", "2.1")
NOTE_ENGINE = os.environ.get("BILI_NOTE_ENGINE", "deepseek")
NOTE_MODEL = os.environ.get("BILI_DEEPSEEK_MODEL") or load_user_config().get("deepseek_model") or DEFAULT_DEEPSEEK_MODEL

LOCK = threading.RLock()
CURRENT = None
PENDING = []
HISTORY = []
ACTIVE_PROCESS = None

STAGE_PROGRESS = {
    "queued": 2,
    "starting": 5,
    "download": 15,
    "transcribe": 38,
    "transcript_saved": 65,
    "note": 72,
    "note_saved": 96,
    "done": 100,
    "error": 100,
}
STAGE_LABELS = {
    "queued": "排队等待中",
    "starting": "正在准备任务",
    "download": "正在获取视频音频",
    "transcribe": "正在本地转写逐字稿",
    "transcript_saved": "逐字稿已保存，正在准备知识笔记",
    "note": "正在调用 DeepSeek 整理知识笔记",
    "note_saved": "笔记已生成，正在完成归档",
    "done": "已保存到 Obsidian",
    "error": "处理失败",
}


def log(message: str) -> None:
    print(f"[链记] {message}", file=sys.stderr, flush=True)


def load_history() -> list:
    try:
        data = json.loads(HISTORY_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def save_history() -> None:
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        temp = HISTORY_FILE.with_suffix(".json.tmp")
        temp.write_text(json.dumps(HISTORY[:30], ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        temp.replace(HISTORY_FILE)
    except Exception as exc:
        log(f"保存历史记录失败：{exc}")


HISTORY = load_history()


def now_iso() -> str:
    return dt.datetime.now().astimezone().isoformat(timespec="seconds")


def extract_bili_url(text: str) -> str:
    source = str(text or "").strip()
    if re.fullmatch(r"BV[0-9A-Za-z]{10}", source):
        return f"https://www.bilibili.com/video/{source}/?p=1"
    full = re.search(r"https?://(?:www\.|m\.)?bilibili\.com/video/BV[0-9A-Za-z]{10}(?:/?(?:\?[^\s\"'<>]*)?)?", source, re.I)
    if full:
        return re.sub(r"[),，。；;\]】）]+$", "", full.group(0))
    short = re.search(r"https?://b23\.tv/[A-Za-z0-9_-]+", source, re.I)
    if short:
        return short.group(0)
    return ""


def public_job(job: dict) -> dict:
    if not job:
        return None
    keys = [
        "id", "url", "title", "author", "duration", "duration_seconds", "bvid", "page",
        "subject", "transcript_path", "note_path", "status", "stage", "stage_label",
        "progress", "error", "model_status", "created_at", "started_at", "finished_at",
    ]
    result = {key: job.get(key) for key in keys}
    result["logs"] = (job.get("logs") or [])[-6:]
    return result


def update_job(job: dict, **patch) -> None:
    with LOCK:
        if "stage" in patch and "stage_label" not in patch:
            patch["stage_label"] = STAGE_LABELS.get(patch["stage"], patch["stage"])
        if "stage" in patch and "progress" not in patch:
            patch["progress"] = (
                job.get("progress", 0)
                if patch["stage"] == "error"
                else STAGE_PROGRESS.get(patch["stage"], job.get("progress", 0))
            )
        job.update(patch)


def add_job_log(job: dict, message: str) -> None:
    text = str(message or "").strip()
    if not text:
        return
    with LOCK:
        logs = job.setdefault("logs", [])
        logs.append(text[:260])
        if len(logs) > 16:
            del logs[:-16]


def remember(job: dict) -> None:
    entry = public_job(job)
    entry["finished_at"] = job.get("finished_at") or now_iso()
    with LOCK:
        HISTORY.insert(0, entry)
        del HISTORY[30:]
        save_history()


def run_script(cmd: list, job: dict, stage_detector, timeout=None) -> str:
    global ACTIVE_PROCESS
    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    env.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    proc = subprocess.Popen(
        cmd,
        cwd=str(APP_ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
    )
    with LOCK:
        ACTIVE_PROCESS = proc
    stderr_tail = []

    def read_stderr():
        if not proc.stderr:
            return
        try:
            for raw in proc.stderr:
                line = raw.strip()
                if not line:
                    continue
                stderr_tail.append(line)
                if len(stderr_tail) > 80:
                    del stderr_tail[:-80]
                if line.startswith("{") and '"error"' in line:
                    add_job_log(job, line[-240:])
                    continue
                detector = stage_detector(line)
                if detector:
                    update_job(job, **detector)
                if "正在" in line or "模型" in line or "失败" in line or "Error" in line:
                    add_job_log(job, line)
        except (ValueError, OSError):
            return

    stdout_chunks = []

    def read_stdout():
        if not proc.stdout:
            return
        try:
            data = proc.stdout.read()
            if data:
                stdout_chunks.append(data)
        except (ValueError, OSError):
            return

    reader = threading.Thread(target=read_stderr, daemon=True)
    reader.start()
    out_reader = threading.Thread(target=read_stdout, daemon=True)
    out_reader.start()
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
        raise RuntimeError("处理超时，已终止任务")
    out_reader.join(timeout=2)
    reader.join(timeout=2)
    stdout = "".join(stdout_chunks)
    with LOCK:
        ACTIVE_PROCESS = None
    if proc.returncode != 0:
        detail = ""
        for line in reversed(stderr_tail):
            if "RuntimeError:" in line or "Error:" in line or '"error"' in line:
                detail = re.sub(r"^.*?RuntimeError:\s*", "", line)
                break
        if not detail and stderr_tail:
            detail = stderr_tail[-1]
        detail = detail.strip()[:400]
        raise RuntimeError(
            f"{detail}（退出码 {proc.returncode}）" if detail else f"处理进程退出码 {proc.returncode}"
        )
    return stdout


def parse_json_output(stdout: str) -> dict:
    text = (stdout or "").strip()
    start = text.find("{")
    if start == -1:
        raise RuntimeError("子进程没有返回 JSON 结果")
    try:
        return json.loads(text[start:])
    except Exception as exc:
        raise RuntimeError(f"无法解析处理结果：{exc}") from exc


def process_job(job: dict) -> None:
    started = now_iso()
    update_job(job, status="processing", stage="starting", started_at=started, error="")
    try:
        update_job(job, stage="download")

        def transcript_progress(line: str):
            if "读取视频信息并下载音频" in line or "下载" in line and "音频" in line:
                return {"stage": "download"}
            if "正在本地转写音频" in line:
                return {"stage": "transcribe"}
            if "正在查找本地模型" in line or "查找本地模型" in line:
                return {"stage": "transcribe"}
            return None

        cmd = [
            sys.executable, str(TRANSCRIPT_SCRIPT), job["url"],
            "--vault", str(VAULT), "--folder", TRANSCRIPT_FOLDER,
        ]
        stdout = run_script(cmd, job, transcript_progress)
        transcript = parse_json_output(stdout)
        if not transcript.get("ok"):
            raise RuntimeError(transcript.get("error") or "逐字稿生成失败")
        update_job(
            job,
            stage="transcript_saved",
            title=transcript.get("title") or "",
            author=transcript.get("author") or "",
            duration=transcript.get("duration") or "",
            duration_seconds=transcript.get("duration_seconds") or 0,
            bvid=transcript.get("bvid") or "",
            page=transcript.get("page") or 1,
            transcript_path=transcript.get("transcript_path") or "",
        )
        update_job(job, stage="note")

        def note_progress(line: str):
            if "正在加载本地笔记模型" in line or "加载完成" in line or "查找本地笔记模型" in line:
                return {"stage": "note"}
            return None

        note_cmd = [
            sys.executable, str(NOTE_SCRIPT),
            "--cache-json", transcript.get("cache_json") or "",
            "--vault", str(VAULT),
            "--engine", os.environ.get("BILI_NOTE_ENGINE", "deepseek"),
        ]
        note_stdout = run_script(note_cmd, job, note_progress)
        note_result = parse_json_output(note_stdout)
        if not note_result.get("ok"):
            raise RuntimeError(note_result.get("error") or "知识笔记生成失败")
        update_job(
            job,
            stage="note_saved",
            note_path=note_result.get("note_path") or "",
            subject=note_result.get("subject") or "",
            model_status=note_result.get("model_status") or "",
        )
        update_job(job, status="done", stage="done", finished_at=now_iso(), progress=100)
        remember(job)
        log(f"完成：{job.get('title')} → {job.get('note_path')}")
    except Exception as exc:
        message = str(exc)
        update_job(job, status="error", stage="error", error=message, finished_at=now_iso())
        remember(job)
        log(f"失败：{message}")


JOB_QUEUE: queue.Queue = queue.Queue()


def worker() -> None:
    global CURRENT
    while True:
        job = JOB_QUEUE.get()
        try:
            with LOCK:
                if job in PENDING:
                    PENDING.remove(job)
                CURRENT = job
            process_job(job)
        except Exception as exc:
            log(f"工作线程异常：{exc}")
        finally:
            JOB_QUEUE.task_done()


def submit_link(text: str) -> dict:
    global CURRENT
    url = extract_bili_url(text)
    if not url:
        raise ValueError("没有找到 B 站视频链接，请粘贴 BV 链接或 b23.tv 分享链接")
    with LOCK:
        for job in ([CURRENT] if CURRENT else []) + PENDING:
            if job.get("url") == url and job.get("status") in ("queued", "processing"):
                return job
        job = {
            "id": uuid.uuid4().hex[:12],
            "url": url,
            "title": "", "author": "", "duration": "", "duration_seconds": 0,
            "bvid": "", "page": 1, "subject": "",
            "transcript_path": "", "note_path": "",
            "status": "queued", "stage": "queued", "stage_label": STAGE_LABELS["queued"],
            "progress": 0, "error": "", "created_at": now_iso(),
            "started_at": "", "finished_at": "", "logs": [],
        }
        if CURRENT and CURRENT.get("status") in ("queued", "processing"):
            job["status"] = "queued"
            job["stage"] = "queued"
            job["stage_label"] = f"已加入队列（前面还有 {len(PENDING) + 1} 个任务）"
            PENDING.append(job)
        else:
            CURRENT = job
        JOB_QUEUE.put(job)
        return job


class Handler(BaseHTTPRequestHandler):
    server_version = "BStationNotes/1.0"

    def log_message(self, fmt, *args):
        return

    def send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length > 256 * 1024:
            raise ValueError("请求内容过大")
        raw = self.rfile.read(length) if length else b"{}"
        return json.loads(raw.decode("utf-8"))

    def require_app_header(self):
        if self.headers.get("X-Bili-App") != "1":
            raise PermissionError("缺少本地应用请求标识")

    def snapshot(self) -> dict:
        with LOCK:
            return {
                "ok": True,
                "app": {"id": APP_ID, "name": "链记", "version": VERSION, "port": PORT},
                "vault": str(VAULT),
                "vaultName": VAULT.name,
                "transcriptFolder": TRANSCRIPT_FOLDER,
                "current": public_job(CURRENT),
                "queuedCount": len(PENDING),
                "history": copy.deepcopy(HISTORY[:16]),
                "model": ("Qwen2.5-7B-Instruct · 本地" if NOTE_ENGINE == "local" else f"DeepSeek · {NOTE_MODEL}"),
                "transcription": "Whisper large-v3-turbo · 本地",
            }

    def serve_static(self, path: str) -> None:
        relative = "index.html" if path == "/" else unquote(path.lstrip("/"))
        target = (STATIC_DIR / relative).resolve()
        if STATIC_DIR.resolve() not in target.parents and target != STATIC_DIR.resolve() / "index.html":
            self.send_error(403)
            return
        if not target.exists() or not target.is_file():
            self.send_error(404)
            return
        mime = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if target.suffix == ".js":
            mime = "text/javascript"
        data = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mime + ("; charset=utf-8" if mime.startswith(("text/", "application/json", "text/javascript")) else ""))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/health":
            return self.send_json(200, {"ok": True, "app": APP_ID, "version": VERSION, "port": PORT})
        if parsed.path == "/api/state":
            return self.send_json(200, self.snapshot())
        if parsed.path.startswith("/api/"):
            return self.send_json(404, {"ok": False, "error": "未知接口"})
        return self.serve_static(parsed.path)

    def do_POST(self):
        parsed = urlparse(self.path)
        try:
            self.require_app_header()
            body = self.read_json()
            if parsed.path == "/api/submit":
                job = submit_link(str(body.get("text") or body.get("url") or ""))
                return self.send_json(200, {"ok": True, "job": public_job(job), "data": self.snapshot()})
            if parsed.path == "/api/open":
                target = Path(str(body.get("path") or "")).expanduser().resolve()
                if VAULT not in target.parents and target != VAULT:
                    return self.send_json(400, {"ok": False, "error": "只能打开 Obsidian 库里的文件"})
                if not target.exists():
                    return self.send_json(404, {"ok": False, "error": "文件不存在"})
                mode = str(body.get("mode") or "open")
                if mode == "obsidian":
                    relative = target.relative_to(VAULT).with_suffix("").as_posix()
                    uri = f"obsidian://open?vault={quote(VAULT.name)}&file={quote(relative)}"
                    subprocess.Popen(["/usr/bin/open", uri], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                elif mode == "reveal":
                    subprocess.Popen(["/usr/bin/open", "-R", str(target)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                else:
                    subprocess.Popen(["/usr/bin/open", str(target)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                return self.send_json(200, {"ok": True})
            return self.send_json(404, {"ok": False, "error": "未知接口"})
        except PermissionError as exc:
            return self.send_json(403, {"ok": False, "error": str(exc)})
        except ValueError as exc:
            return self.send_json(400, {"ok": False, "error": str(exc)})
        except Exception as exc:
            log(f"接口异常：{exc}")
            return self.send_json(500, {"ok": False, "error": str(exc)})


def main() -> int:
    if not VAULT.exists():
        log(f"Obsidian 库不存在：{VAULT}")
        return 1
    worker_thread = threading.Thread(target=worker, daemon=True)
    worker_thread.start()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    server.daemon_threads = True
    log(f"已启动 http://127.0.0.1:{PORT} · Obsidian 库 {VAULT}")

    def stop(*_args):
        try:
            with LOCK:
                if ACTIVE_PROCESS and ACTIVE_PROCESS.poll() is None:
                    ACTIVE_PROCESS.terminate()
        except Exception:
            pass
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        server.serve_forever(poll_interval=0.4)
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
