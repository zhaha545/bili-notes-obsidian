#!/usr/bin/env python3
"""Maintain a single Obsidian index note linking every completed learning note."""
from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

from obsidian_naming import VAULT_ROOT, read_frontmatter_field

INDEX_NAME = "学习笔记目录.md"


def collect_note_entries(vault: Path) -> list[dict]:
    root = vault / VAULT_ROOT
    if not root.exists():
        return []
    entries = []
    for subject_dir in root.iterdir():
        if not subject_dir.is_dir() or subject_dir.name.startswith("_"):
            continue
        for note in subject_dir.glob("*.md"):
            bvid = read_frontmatter_field(note, "bvid")
            if not bvid:
                continue
            subject = read_frontmatter_field(note, "subject") or subject_dir.name
            created = read_frontmatter_field(note, "created")
            entries.append({
                "subject": subject,
                "stem": note.stem,
                "target": note.relative_to(vault).with_suffix("").as_posix(),
                "author": read_frontmatter_field(note, "author") or "未知作者",
                "duration": read_frontmatter_field(note, "duration"),
                "created": created,
                "mtime": note.stat().st_mtime,
            })
    return entries


def render_note_index(entries: list[dict]) -> str:
    today = dt.datetime.now().astimezone().strftime("%Y-%m-%d %H:%M")
    groups = {}
    for entry in entries:
        groups.setdefault(entry["subject"], []).append(entry)
    ordered = []
    for subject, items in groups.items():
        items.sort(key=lambda item: (-item["mtime"], item["stem"]))
        ordered.append((max(item["mtime"] for item in items), subject, items))
    ordered.sort(key=lambda group: (-group[0], group[1]))

    lines = [
        "---",
        f"title: {json.dumps('学习笔记目录', ensure_ascii=False)}",
        "tags:",
        "  - B站",
        "  - 学习笔记",
        "  - 目录",
        "---",
        "",
        "# 学习笔记目录",
        "",
        f"> [!abstract] 共 **{len(entries)} 篇**学习笔记 · **{len(groups)} 个**学科",
        f"> 最近更新：{today}。本目录由 B站笔记自动维护：每完成或更新一篇学习笔记，都会把链接加入对应学科。",
        "",
    ]
    if not entries:
        lines.extend(["暂无学习笔记。", ""])
        return "\n".join(lines)

    for _, subject, items in ordered:
        lines.extend([f"## {subject}（{len(items)} 篇）", ""])
        for item in items:
            meta = [item["author"]]
            if item["duration"]:
                meta.append(item["duration"])
            if item["created"]:
                meta.append(item["created"])
            lines.append(f"- [[{item['target']}|{item['stem']}]] · {' · '.join(meta)}")
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def update_note_index(vault: Path) -> dict:
    entries = collect_note_entries(vault)
    index_path = vault / VAULT_ROOT / INDEX_NAME
    index_path.parent.mkdir(parents=True, exist_ok=True)
    markdown = render_note_index(entries)
    temp = index_path.with_suffix(".md.tmp")
    temp.write_text(markdown, encoding="utf-8")
    temp.replace(index_path)
    return {"index_path": str(index_path), "note_count": len(entries)}
