#!/usr/bin/env python3
"""Download a public Bilibili video's audio, transcribe it locally, and save
a timestamped Markdown transcript into the Obsidian vault.

This script intentionally stops at the transcript stage. The assistant reads
the saved transcript, writes the knowledge notes, and links both files.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import shutil
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
from obsidian_naming import (  # noqa: E402
    NOTE_KIND,
    TRANSCRIPT_FOLDER,
    TRANSCRIPT_KIND,
    choose_human_path,
    clean_title,
    episode_label,
    migrate_legacy_transcript,
    obsidian_stem,
)

DEFAULT_MODEL = "mlx-community/whisper-large-v3-turbo"
DEFAULT_FOLDER = TRANSCRIPT_FOLDER
CACHE_ROOT = Path(os.environ.get("BILI_NOTES_HOME", str(ROOT / ".cache"))).expanduser().resolve()
DEFAULT_CACHE = CACHE_ROOT / "bili-transcripts"
DEFAULT_MODEL_CACHE = CACHE_ROOT / "hf"


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def ensure_bundled_ffmpeg() -> None:
    """Allow the packaged app to use imageio-ffmpeg's static binary."""
    bundled = os.environ.get("BILI_FFMPEG_BINARY", "").strip()
    if bundled and Path(bundled).exists():
        os.environ["PATH"] = str(Path(bundled).parent) + os.pathsep + os.environ.get("PATH", "")
        return
    if shutil.which("ffmpeg"):
        return
    try:
        import imageio_ffmpeg

        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
        folder = str(Path(ffmpeg).parent)
        os.environ["PATH"] = folder + os.pathsep + os.environ.get("PATH", "")
    except Exception:
        pass


def detect_vault() -> Path:
    override = os.environ.get("OBSIDIAN_VAULT_PATH")
    if override:
        return Path(override).expanduser().resolve()
    config = Path.home() / "Library/Application Support/obsidian/obsidian.json"
    if config.exists():
        try:
            data = json.loads(config.read_text(encoding="utf-8"))
            vaults = list((data.get("vaults") or {}).values())
            opened = [v for v in vaults if v.get("open") and v.get("path")]
            chosen = opened[0] if opened else max(vaults, key=lambda v: v.get("ts", 0))
            if chosen.get("path"):
                return Path(chosen["path"]).expanduser().resolve()
        except Exception:
            pass
    return (Path.home() / "Documents" / "Obsidian Vault").resolve()


def duration_text(seconds: float) -> str:
    total = max(0, int(round(float(seconds or 0))))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def time_mark(seconds: float) -> str:
    total = max(0, int(float(seconds or 0)))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    return f"{h:02d}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def extract_bvid(text: str) -> str:
    match = re.search(r"(BV[0-9A-Za-z]{10})", str(text or ""))
    return match.group(1) if match else ""


def parse_page(url: str, info: dict) -> int:
    candidates = [url, info.get("webpage_url"), info.get("original_url")]
    for candidate in candidates:
        match = re.search(r"[?&]p=(\d+)", str(candidate or ""))
        if match:
            return max(1, int(match.group(1)))
    video_id = str(info.get("id") or "")
    match = re.search(r"_p(\d+)$", video_id)
    return max(1, int(match.group(1))) if match else 1


def resolve_model(model: str, model_path: str, model_cache: Path) -> str:
    if model_path:
        return str(Path(model_path).expanduser().resolve())
    local_path = Path(model)
    if local_path.exists():
        return str(local_path.resolve())
    try:
        from huggingface_hub import snapshot_download

        log(f"查找本地模型 {model} ...")
        resolved = snapshot_download(repo_id=model, cache_dir=str(model_cache), local_files_only=True)
        return resolved
    except Exception:
        log("本地未找到模型，开始从 Hugging Face 下载（首次需要较大流量）...")
        from huggingface_hub import snapshot_download

        return snapshot_download(repo_id=model, cache_dir=str(model_cache))


def download_audio(url: str, work_dir: Path, cookies_from_browser: str, cookies_file: str) -> tuple:
    import yt_dlp

    work_dir.mkdir(parents=True, exist_ok=True)
    options = {
        "format": "bestaudio/best",
        "outtmpl": str(work_dir / "%(id)s.%(ext)s"),
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "retries": 3,
        # Bilibili is reachable directly; a broken system/VPN proxy makes the
        # TLS handshake fail with "EOF occurred in violation of protocol".
        "proxy": "",
    }
    if cookies_file:
        options["cookiefile"] = str(Path(cookies_file).expanduser())
    if cookies_from_browser:
        options["cookiesfrombrowser"] = (cookies_from_browser,)
    log("正在读取视频信息并下载音频 ...")
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(url, download=True)
        if info.get("entries"):
            entries = [entry for entry in info["entries"] if entry]
            if not entries:
                raise RuntimeError("链接中没有可下载的视频")
            info = entries[0]
        requested = info.get("requested_downloads") or []
        audio_path = None
        if requested and requested[0].get("filepath"):
            audio_path = Path(requested[0]["filepath"])
        if not audio_path or not audio_path.exists():
            prepared = Path(ydl.prepare_filename(info))
            audio_path = prepared if prepared.exists() else None
        if not audio_path or not audio_path.exists():
            candidates = [p for p in work_dir.iterdir() if p.is_file() and not p.name.endswith(".part")]
            if not candidates:
                raise RuntimeError("音频下载后未找到文件")
            audio_path = max(candidates, key=lambda p: p.stat().st_size)
    return info, audio_path


_REPEAT_PHRASE = re.compile(r"([\u4e00-\u9fffA-Za-z0-9]{2,16}?)(?:\1){2,}")
_SENTENCE_END = "。！？!?；;…"
_CLAUSE_END = "，。！？；：、,.!?;:…"
_CLOSING_MARKS = "”’」』）)】"
ASR_REPLACEMENTS = (
    ("腹胶感神经", "副交感神经"),
    ("脑肠肘", "脑肠轴"),
    ("肝气范胃", "肝气犯胃"),
    ("肝主书泻", "肝主疏泄"),
    ("输泄功能", "疏泄功能"),
    ("肝气预制", "肝气郁滞"),
    ("一降维和", "以降为和"),
    ("一降一和", "以降为和"),
    ("胃部宫血", "胃部供血"),
    ("气肌组织", "气机阻滞"),
    ("静蓝的痛觉", "痉挛的痛觉"),
    ("静蓝的痛绝", "痉挛的痛觉"),
    ("爱气", "嗳气"),
    ("气质胃痛颗粒", "气滞胃痛颗粒"),
    ("一样的脚痛", "一样的绞痛"),
    ("头晕小兔", "头晕呕吐"),
    ("紧张到肝偶", "紧张到干呕"),
    ("不算式的轻微收缩", "不算事的轻微收缩"),
    ("华润39", "华润三九"),
    ("疏干理气", "疏肝理气"),
    ("辽审战役", "辽沈战役"),
    ("素玉", "粟裕"),
    ("素欲", "粟裕"),
    ("陈庚", "陈赓"),
    ("杜玉明", "杜聿明"),
    ("夜挺独立团", "叶挺独立团"),
    ("跟毛泽东会事", "跟毛泽东会师"),
    ("瘧疾", "疟疾"),
    ("原文才王左", "袁文才、王佐"),
)


def apply_asr_glossary(text: str) -> str:
    """Conservatively fix unambiguous homophones in course terminology."""
    value = str(text or "")
    for wrong, right in ASR_REPLACEMENTS:
        value = value.replace(wrong, right)
    return value


def collapse_repeated_phrase(text: str) -> str:
    """Collapse Whisper-style loops such as 昨天昨天昨天…… to one phrase."""
    value = str(text or "")
    previous = None
    while previous != value:
        previous = value
        value = _REPEAT_PHRASE.sub(lambda match: match.group(1), value)
    return value


def clean_asr_text(text: str) -> str:
    """Tidy punctuation and repeated loops without replacing recognised words."""
    value = collapse_repeated_phrase(str(text or ""))
    value = re.sub(r"\s+", " ", value).strip()
    # Whisper commonly emits ASCII punctuation inside a Chinese sentence.
    for half, full in ((",", "，"), ("?", "？"), ("!", "！"), (":", "："), (";", "；")):
        if half == ",":
            value = re.sub(r"\s*,\s*", full, value)
        else:
            value = re.sub(rf"\s*{re.escape(half)}\s*", full, value)
    value = apply_asr_glossary(value)
    return re.sub(r"\s+", " ", value).strip()


def join_clauses(chunks: list) -> str:
    """Join short Whisper clauses into readable sentences."""
    result = ""
    for raw in chunks or []:
        chunk = clean_asr_text(str(raw or ""))
        if not chunk:
            continue
        if result:
            tail = result.rstrip(_CLOSING_MARKS)
            if tail and tail[-1] not in _CLAUSE_END and chunk[0] not in _CLAUSE_END:
                result += "，"
        result += chunk
    return clean_asr_text(result)


def _split_long_sentence(sentence: str, max_len: int) -> list:
    if len(sentence) <= max_len:
        return [sentence]
    pieces = re.split(r"(?<=[，、,：:])", sentence)
    output = []
    current = ""
    for piece in pieces:
        if current and len(current) + len(piece) > max_len:
            output.append(current)
            current = piece
        else:
            current += piece
    if current:
        output.append(current)
    return output or [sentence]


def split_readable_sentences(text: str, max_len: int = 52) -> list:
    """Split a readable paragraph into bullet-sized sentences."""
    flat = re.sub(r"\s+", " ", str(text or "")).strip()
    if not flat:
        return []
    raw_sentences = [item.strip() for item in re.split(rf"(?<=[{re.escape(_SENTENCE_END)}])", flat) if item.strip()]
    output = []
    for sentence in raw_sentences:
        output.extend(_split_long_sentence(sentence, max_len))
    return output


def group_segments(
    segments: list,
    max_chars: int = 170,
    max_seconds: float = 24.0,
    pause_gap: float = 1.8,
) -> list:
    """Group raw ASR segments into short, readable paragraphs."""
    groups = []
    for segment in segments:
        start = float(segment.get("start") or 0)
        end = float(segment.get("end") or start)
        text = clean_asr_text(str(segment.get("text") or ""))
        if not text:
            continue
        if groups:
            current = groups[-1]
            candidate_parts = [*current["parts"], {"start": start, "end": end, "text": text}]
            candidate_text = join_clauses([part["text"] for part in candidate_parts])
            gap = max(0.0, start - float(current["end"]))
            if (end - current["start"] <= max_seconds
                    and gap <= pause_gap
                    and len(candidate_text) <= max_chars):
                current["end"] = end
                current["text"] = candidate_text
                current["parts"] = candidate_parts
                continue
        groups.append({"start": start, "end": end, "text": text, "parts": [{"start": start, "end": end, "text": text}]})
    return groups


def render_transcript_markdown(meta: dict, groups: list, note_stem: str = "") -> str:
    tags = ["B站", "逐字稿", "课程"]
    note_link = note_stem or obsidian_stem(meta, NOTE_KIND)
    char_count = sum(len(re.sub(r"\s+", "", group.get("text") or "")) for group in groups)
    lines = [
        "---",
        f"title: {json.dumps(meta['title'], ensure_ascii=False)}",
        f"source: {json.dumps(meta['source'], ensure_ascii=False)}",
        f"bvid: {json.dumps(meta['bvid'])}",
        f"page: {meta['page']}",
        f"author: {json.dumps(meta['author'], ensure_ascii=False)}",
        f"duration: {json.dumps(duration_text(meta['duration']))}",
        f"duration_seconds: {int(meta['duration'])}",
        f"model: {json.dumps(meta['model'])}",
        f"transcribed_at: {meta['transcribed_at']}",
        "format_version: 2",
        "tags:",
        *[f"  - {tag}" for tag in tags],
        "---",
        "",
        f"# {meta['title']}（逐字稿）",
        "",
        "> [!info] 视频信息",
        f"> **UP主**：{meta['author']} ｜ **时长**：{duration_text(meta['duration'])} ｜ **分集**：{episode_label(meta['page'])}",
        f"> **原视频**：[在 B 站打开]({meta['source']})",
        "",
        "> [!note] 阅读说明",
        f"> 共 **{len(groups)} 段**、约 **{char_count} 字**。按时间和语义停顿分段，每行一句，方便扫读与定位。",
        "> 这是 Whisper 自动转写稿，未经人工校对；明显的机械重复已尽量合并，同音字、人名和术语仍可能有误，请以原视频为准。",
        f"> **配套解读**：[[{note_link}|打开学习笔记]]",
        "",
        "## 逐字稿",
        "",
    ]
    if not groups:
        lines.append("（未识别到有效语音内容）")
    for index, group in enumerate(groups, start=1):
        sentences = split_readable_sentences(group.get("text") or "")
        if not sentences:
            continue
        lines.append(f"### {index:02d} · {time_mark(group['start'])} — {time_mark(group['end'])}")
        lines.append("")
        lines.extend(f"- {sentence}" for sentence in sentences)
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="B 站视频 → 本地逐字稿 → Obsidian")
    parser.add_argument("url", nargs="?", default="", help="B 站视频链接（支持 BV 页、b23.tv 分享短链）")
    parser.add_argument("--vault", default="", help="Obsidian 库路径；默认读取 Obsidian 当前打开的库")
    parser.add_argument("--folder", default=DEFAULT_FOLDER, help="逐字稿在 Obsidian 库中的相对目录")
    parser.add_argument("--model", default=os.environ.get("BILI_WHISPER_MODEL", DEFAULT_MODEL))
    parser.add_argument("--model-path", default="", help="本地模型目录；默认从工作区模型缓存解析")
    parser.add_argument("--cookies-file", default="", help="可选的 Netscape cookies 文件")
    parser.add_argument("--cookies-from-browser", default="", choices=["", "chrome", "edge", "safari", "firefox"],
                        help="可选的已登录浏览器 Cookie；仅用于获取该视频音频")
    parser.add_argument("--keep-audio", action="store_true", help="转写后保留音频文件")
    parser.add_argument("--device-check", action="store_true", help="仅检查依赖与模型路径")
    args = parser.parse_args()

    vault = Path(args.vault).expanduser().resolve() if args.vault else detect_vault()
    model_path = resolve_model(args.model, args.model_path, DEFAULT_MODEL_CACHE)
    if args.device_check:
        print(json.dumps({"ok": True, "vault": str(vault), "model": model_path}, ensure_ascii=False))
        return 0
    if not args.url.strip():
        raise RuntimeError("请提供 B 站视频链接")
    if not vault.exists():
        raise RuntimeError(f"Obsidian 库不存在：{vault}")

    transcript_dir = vault / args.folder
    transcript_dir.mkdir(parents=True, exist_ok=True)
    started = time.time()

    temp_dir = DEFAULT_CACHE / f"audio-{int(time.time() * 1000)}"
    audio_path = None
    try:
        info, audio_path = download_audio(args.url, temp_dir, args.cookies_from_browser, args.cookies_file)
        bvid = extract_bvid(" ".join(str(info.get(k) or "") for k in ("webpage_url", "original_url", "url", "id")))
        bvid = bvid or extract_bvid(args.url)
        if not bvid:
            raise RuntimeError("未能从视频信息中识别 BV 号")
        page = parse_page(args.url, info)
        source = f"https://www.bilibili.com/video/{bvid}/?p={page}"
        title = clean_title(info.get("title") or f"B站课程 {bvid}")
        author = str(info.get("uploader") or info.get("channel") or info.get("creator") or "未知作者").strip()
        duration = float(info.get("duration") or 0)
        # A visible title/author name, with the BV id kept in frontmatter/cache.
        naming_meta = {"title": title, "author": author, "bvid": bvid, "page": page}
        transcript_path = choose_human_path(transcript_dir, naming_meta, TRANSCRIPT_KIND)
        migrate_legacy_transcript(vault, naming_meta, transcript_path)

        log("正在本地转写音频（MLX Whisper）...")
        ensure_bundled_ffmpeg()
        import mlx_whisper

        result = mlx_whisper.transcribe(
            str(audio_path),
            path_or_hf_repo=model_path,
            language="zh",
            task="transcribe",
            verbose=False,
            condition_on_previous_text=False,
            initial_prompt="以下是普通话课程讲解，请使用简体中文，并保留专有名词、英文术语和数字。",
        )
        raw_segments = []
        repetition_chars_removed = 0
        for segment in result.get("segments") or []:
            original_text = re.sub(r"\s+", " ", str(segment.get("text") or "")).strip()
            text = clean_asr_text(original_text)
            if not text:
                continue
            cleaned_segment = {
                "start": round(float(segment.get("start") or 0), 3),
                "end": round(float(segment.get("end") or 0), 3),
                "text": text,
            }
            if original_text != text:
                cleaned_segment["raw_text"] = original_text
                repetition_chars_removed += max(0, len(original_text) - len(text))
            raw_segments.append(cleaned_segment)
        full_text = join_clauses([segment["text"] for segment in raw_segments])
        if not raw_segments and str(result.get("text") or "").strip():
            full_text = clean_asr_text(str(result.get("text") or ""))
            raw_segments.append({"start": 0.0, "end": duration, "text": full_text})
        if not raw_segments:
            raise RuntimeError("语音识别没有返回任何文字，可能视频没有可识别语音")
        groups = group_segments(raw_segments)
        now = dt.datetime.now().astimezone()
        meta = {
            "title": title,
            "source": source,
            "bvid": bvid,
            "page": page,
            "author": author,
            "duration": duration,
            "model": args.model,
            "transcribed_at": now.isoformat(timespec="seconds"),
            "format_version": 2,
        }
        markdown = render_transcript_markdown(meta, groups, note_stem=obsidian_stem(meta, NOTE_KIND))
        temp_md = transcript_path.with_suffix(".md.tmp")
        temp_md.write_text(markdown, encoding="utf-8")
        temp_md.replace(transcript_path)

        cache_dir = DEFAULT_CACHE / f"{bvid}-P{page}"
        cache_dir.mkdir(parents=True, exist_ok=True)
        cache_path = cache_dir / "transcript.json"
        cache_payload = {
            "meta": meta,
            "full_text": full_text,
            "segments": raw_segments,
            "groups": groups,
            "cleanup": {"repetition_chars_removed": repetition_chars_removed},
            "cache_path": str(cache_path),
            "obsidian_transcript": str(transcript_path),
            "elapsed_seconds": round(time.time() - started, 2),
        }
        cache_path.write_text(json.dumps(cache_payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if args.keep_audio and audio_path and audio_path.exists():
            cache_dir.mkdir(parents=True, exist_ok=True)
            kept = cache_dir / audio_path.name
            shutil.copy2(audio_path, kept)
        print(json.dumps({
            "ok": True,
            "title": title,
            "bvid": bvid,
            "page": page,
            "author": author,
            "duration": duration_text(duration),
            "duration_seconds": duration,
            "source": source,
            "transcript_path": str(transcript_path),
            "cache_json": str(cache_path),
            "segments": len(raw_segments),
            "groups": len(groups),
            "elapsed_seconds": round(time.time() - started, 2),
        }, ensure_ascii=False, indent=2))
        return 0
    finally:
        if not args.keep_audio:
            shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        raise SystemExit(1)
