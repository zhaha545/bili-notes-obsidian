#!/usr/bin/env python3
"""Migrate existing generated Obsidian assets to the readable naming/layout.

This is idempotent and only touches files carrying our generated frontmatter
(bvid + page). Transcript content is rebuilt from the raw cached segments, so
no video has to be downloaded or transcribed again.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from bili_to_transcript import (
    DEFAULT_CACHE,
    clean_asr_text,
    detect_vault,
    group_segments,
    join_clauses,
    render_transcript_markdown,
)
from course_note_generator import detect_subject
from note_index import update_note_index
from obsidian_naming import (
    LEGACY_VAULT_ROOT,
    NOTE_KIND,
    TRANSCRIPT_FOLDER,
    TRANSCRIPT_KIND,
    VAULT_ROOT,
    choose_human_path,
    find_asset_path,
    legacy_transcript_name,
    migrate_legacy_note,
    migrate_legacy_transcript,
    obsidian_stem,
)

ROOT = Path(__file__).resolve().parent.parent
HISTORY_FILE = ROOT / ".cache" / "bili-obsidian-app" / "history.json"


def _write_atomic(path: Path, text: str) -> None:
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(text, encoding="utf-8")
    temp.replace(path)


def migrate_cache(vault: Path, cache_path: Path, dry_run: bool = False) -> dict:
    payload = json.loads(cache_path.read_text(encoding="utf-8"))
    meta = payload.get("meta") or {}
    if not meta.get("bvid"):
        return {"ok": False, "cache": str(cache_path), "error": "缓存缺少 bvid"}

    segments = payload.get("segments") or []
    groups = group_segments(segments)
    transcript_dir = vault / TRANSCRIPT_FOLDER
    existing = find_asset_path(transcript_dir, meta, TRANSCRIPT_KIND)
    legacy = [
        vault / root / "_逐字稿" / legacy_transcript_name(meta)
        for root in (VAULT_ROOT, LEGACY_VAULT_ROOT)
    ]
    if not existing and not any(path.exists() for path in legacy):
        return {"ok": True, "skipped": True, "bvid": meta.get("bvid"), "page": int(meta.get("page") or 1),
                "reason": "缓存对应的视频尚未写入这个库"}
    transcript_path = choose_human_path(transcript_dir, meta, TRANSCRIPT_KIND)
    note_dir = vault / VAULT_ROOT / detect_subject(meta.get("title", ""), payload.get("full_text", ""))
    note_path = choose_human_path(note_dir, meta, NOTE_KIND)
    result = {
        "ok": True,
        "bvid": meta.get("bvid"),
        "page": int(meta.get("page") or 1),
        "transcript_path": str(transcript_path),
        "note_path": str(note_path),
        "dry_run": dry_run,
    }
    if dry_run:
        return result

    migrate_legacy_transcript(vault, meta, transcript_path)
    migrate_legacy_note(vault, meta, note_dir.name, note_path)
    meta["format_version"] = 2
    markdown = render_transcript_markdown(meta, groups, note_stem=obsidian_stem(meta, NOTE_KIND))
    _write_atomic(transcript_path, markdown)

    payload["meta"] = meta
    payload["groups"] = groups
    payload["full_text"] = join_clauses([clean_asr_text(seg.get("text") or "") for seg in segments])
    payload["format_version"] = 2
    payload["obsidian_transcript"] = str(transcript_path)
    _write_atomic(cache_path, json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    return result


def update_history(results: list, history_file: Path = HISTORY_FILE) -> int:
    if not history_file.exists():
        return 0
    try:
        history = json.loads(history_file.read_text(encoding="utf-8"))
    except Exception:
        return 0
    by_video = {(item.get("bvid"), int(item.get("page") or 1)): item for item in results if item.get("ok")}
    changed = 0
    for entry in history:
        key = (entry.get("bvid"), int(entry.get("page") or 1))
        migrated = by_video.get(key)
        if not migrated:
            continue
        for field, source in (("transcript_path", "transcript_path"), ("note_path", "note_path")):
            new_value = migrated.get(source)
            if new_value and entry.get(field) != new_value:
                entry[field] = new_value
                changed += 1
    if changed:
        _write_atomic(history_file, json.dumps(history, ensure_ascii=False, indent=2) + "\n")
    return changed


def main() -> int:
    parser = argparse.ArgumentParser(description="迁移旧版 BV 命名，并重建更易读的逐字稿")
    parser.add_argument("--vault", default="")
    parser.add_argument("--cache-dir", default=str(DEFAULT_CACHE))
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    vault = Path(args.vault).expanduser().resolve() if args.vault else detect_vault()
    if not vault.exists():
        print(json.dumps({"ok": False, "error": f"Obsidian 库不存在：{vault}"}, ensure_ascii=False))
        return 1
    cache_paths = sorted(Path(args.cache_dir).expanduser().glob("*/transcript.json"))
    results = []
    for cache_path in cache_paths:
        try:
            results.append(migrate_cache(vault, cache_path, dry_run=args.dry_run))
        except Exception as exc:
            results.append({"ok": False, "cache": str(cache_path), "error": str(exc)})
    changed_history = 0 if args.dry_run else update_history(results)
    index = None if args.dry_run else update_note_index(vault)
    print(json.dumps({"ok": all(item.get("ok") for item in results), "vault": str(vault),
                      "files": results, "history_fields_updated": changed_history,
                      "index": index}, ensure_ascii=False, indent=2))
    return 0 if all(item.get("ok") for item in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
