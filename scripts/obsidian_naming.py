#!/usr/bin/env python3
"""Shared, human-readable naming for Obsidian notes and transcripts.

The Bilibili BV id stays in frontmatter and cache paths, where it is useful for
lookups. A visible Obsidian filename uses the video title and author so the
reader can recognise it in the file explorer.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

VAULT_ROOT = "哔哩哔哩"
LEGACY_VAULT_ROOT = "B站课程笔记"
TRANSCRIPT_FOLDER = f"{VAULT_ROOT}/_逐字稿"
TRANSCRIPT_KIND = "逐字稿"
NOTE_KIND = "学习笔记"
MAX_TITLE_LEN = 44
MAX_AUTHOR_LEN = 14

_FILENAME_REPLACE = str.maketrans({
    "\\": "＼",
    "/": "／",
    ":": "：",
    "*": "＊",
    "?": "？",
    '"': "＂",
    "<": "＜",
    ">": "＞",
    "|": "｜",
    # These characters have special meaning in Obsidian wikilinks.
    "#": "＃",
    "^": "＾",
    "[": "［",
    "]": "］",
})


def clean_title(title: str) -> str:
    """Remove Bilibili's page suffix while preserving the author's wording."""
    value = str(title or "").replace("\u200b", " ").strip()
    value = re.sub(r"[_\s-]*哔哩哔哩[_\s-]*bilibili.*$", "", value, flags=re.I)
    value = re.sub(r"\s+", " ", value).strip()
    return value or "未命名课程"


def _filename_text(value: str, max_len: int) -> str:
    text = str(value or "").translate(_FILENAME_REPLACE)
    text = re.sub(r"[\x00-\x1f]", " ", text)
    text = re.sub(r"\s+", " ", text).strip().strip(".")
    if len(text) > max_len:
        text = text[:max_len].rstrip(" -—_,，。.;；·、")
    return text


def short_title(title: str, max_len: int = MAX_TITLE_LEN) -> str:
    """Pick the recognisable leading part of a long Bilibili title."""
    value = clean_title(title)
    # Bilibili titles commonly append keyword lists after a vertical bar.
    lead = re.split(r"\s+[|｜]\s*", value)[0].strip()
    chosen = lead or value
    return _filename_text(chosen, max_len) or "未命名课程"


def clean_author(author: str) -> str:
    value = re.sub(r"\s+", " ", str(author or "").replace("\u200b", " ")).strip()
    if not value or value.lower() in {"unknown", "未知作者"}:
        return ""
    return _filename_text(value, MAX_AUTHOR_LEN)


def episode_label(page: object) -> str:
    try:
        number = max(1, int(page or 1))
    except (TypeError, ValueError):
        number = 1
    return f"第{number}讲"


def obsidian_stem(meta: dict, kind: str) -> str:
    """Return the readable title/author/episode basename for a note or transcript."""
    title = short_title(meta.get("title") or "")
    author = clean_author(meta.get("author") or "")
    episode = episode_label(meta.get("page"))
    identity = f"{title} - {author}" if author else title
    return f"{identity}（{episode}） - {kind}"


def legacy_transcript_name(meta: dict) -> str:
    return f"{meta.get('bvid')}-P{int(meta.get('page') or 1)} - 逐字稿.md"


def read_frontmatter_field(path: Path, key: str) -> str:
    try:
        beginning = path.read_text(encoding="utf-8", errors="replace")[:3000]
    except OSError:
        return ""
    match = re.search(rf"^{re.escape(key)}:\s*(.+)$", beginning, flags=re.M)
    if not match:
        return ""
    raw = match.group(1).strip()
    if raw.startswith('"'):
        try:
            return str(json.loads(raw))
        except Exception:
            return raw.strip('"')
    return raw.strip()


def belongs_to(path: Path, meta: dict) -> bool:
    if not path.exists():
        return False
    bvid = str(meta.get("bvid") or "")
    page = str(int(meta.get("page") or 1))
    return read_frontmatter_field(path, "bvid") == bvid and read_frontmatter_field(path, "page") == page


def choose_human_path(directory: Path, meta: dict, kind: str) -> Path:
    """Choose the readable path, adding only a short id suffix on a collision."""
    directory.mkdir(parents=True, exist_ok=True)
    stem = obsidian_stem(meta, kind)
    candidate = directory / f"{stem}.md"
    if not candidate.exists() or belongs_to(candidate, meta):
        return candidate
    tail = str(meta.get("bvid") or "")[-4:] or "其他"
    disambiguated = directory / f"{stem}（{tail}） - 同名区分.md"
    return disambiguated


def find_asset_path(directory: Path, meta: dict, kind: str) -> Path | None:
    if not directory.exists():
        return None
    for candidate in directory.glob("*.md"):
        if belongs_to(candidate, meta):
            return candidate
    return None


def _within_vault(vault: Path, path: Path) -> bool:
    try:
        path.resolve().relative_to(vault.resolve())
        return True
    except ValueError:
        return False


def replace_wikilinks(vault: Path, old_stem: str, new_target: str) -> int:
    """Keep existing wikilinks working after a generated file is renamed."""
    if not old_stem or not new_target or old_stem == new_target:
        return 0
    changed = 0
    pattern = re.compile(r"\[\[(?:[^\]|]*/)?" + re.escape(old_stem) + r"(?=[|\]#\]])")
    replacement = f"[[{new_target}"
    for path in vault.rglob("*.md"):
        if not _within_vault(vault, path):
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        if not pattern.search(text):
            continue
        updated = pattern.sub(replacement, text)
        temp = path.with_suffix(path.suffix + ".tmp")
        temp.write_text(updated, encoding="utf-8")
        temp.replace(path)
        changed += 1
    return changed


def _prune_empty_parents(vault: Path, start: Path) -> None:
    current = start
    vault_resolved = vault.resolve()
    while True:
        try:
            resolved = current.resolve()
            resolved.relative_to(vault_resolved)
        except (OSError, ValueError):
            return
        if resolved == vault_resolved or not current.is_dir():
            return
        try:
            current.rmdir()
        except OSError:
            return
        current = current.parent


def _move_generated(vault: Path, old: Path, new: Path, meta: dict) -> bool:
    """Move one of our generated files, replacing only an identical video copy."""
    if old.resolve() == new.resolve() or not old.exists():
        return False
    if not _within_vault(vault, old) or not _within_vault(vault, new):
        return False
    if not belongs_to(old, meta):
        return False
    new.parent.mkdir(parents=True, exist_ok=True)
    if new.exists():
        if not belongs_to(new, meta):
            return False
        old.unlink()
    else:
        old.replace(new)
    old_parent = old.parent
    _prune_empty_parents(vault, old_parent)
    return True


def migrate_legacy_transcript(vault: Path, meta: dict, new_path: Path) -> list[Path]:
    """Rename any earlier generated transcript for this video."""
    moved = []
    for root in (VAULT_ROOT, LEGACY_VAULT_ROOT):
        directory = vault / root / "_逐字稿"
        if not directory.exists():
            continue
        for old in list(directory.glob("*.md")):
            if old.resolve() == new_path.resolve():
                continue
            if _move_generated(vault, old, new_path, meta):
                replace_wikilinks(vault, old.stem, new_path.stem)
                moved.append(old)
    return moved


def migrate_legacy_note(vault: Path, meta: dict, subject: str, new_path: Path) -> list[Path]:
    """Rename any earlier generated note for the same video and subject."""
    moved = []
    for root in (VAULT_ROOT, LEGACY_VAULT_ROOT):
        directory = vault / root / subject
        if not directory.exists():
            continue
        for old in list(directory.glob("*.md")):
            if old.resolve() == new_path.resolve():
                continue
            if _move_generated(vault, old, new_path, meta):
                replace_wikilinks(vault, old.stem, new_path.stem)
                moved.append(old)
    return moved
