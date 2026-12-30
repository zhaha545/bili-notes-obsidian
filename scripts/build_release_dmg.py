#!/usr/bin/env python3
"""Build a portable macOS DMG for 链记, including Python/Node/ffmpeg runtime.

The Whisper model is downloaded on first run into
~/Library/Application Support/Lianji/hf to keep the installer small.
"""
from __future__ import annotations

import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
RELEASE_DIR = ROOT / ".release"
APP_NAME = "链记"
APP = RELEASE_DIR / f"{APP_NAME}.app"
DMG = RELEASE_DIR / f"{APP_NAME}-1.0.0.dmg"
STAGE_DIR = RELEASE_DIR / "dmg-root"
ICON_MASTER = ROOT / "assets" / "app-icon.png"
CONTENTS = APP / "Contents"
MACOS = CONTENTS / "MacOS"
RESOURCES = CONTENTS / "Resources"
RUNTIME = RESOURCES / "runtime"

PY_FRAMEWORK_SRC = Path("/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework")
NODE_SRC = Path("/usr/local/bin/node")
CURRENT_PYTHON = ROOT / ".venv-mlx" / "bin" / "python"


def run(cmd: list, **kwargs) -> None:
    print("+", " ".join(str(x) for x in cmd), flush=True)
    subprocess.run(cmd, check=True, **kwargs)


def write_icon() -> None:
    if not ICON_MASTER.exists():
        raise SystemExit(f"缺少图标：{ICON_MASTER}")
    master = Image.open(ICON_MASTER).convert("RGBA")
    if master.size != (1024, 1024):
        master = master.resize((1024, 1024), Image.Resampling.LANCZOS)
    with tempfile.TemporaryDirectory(prefix="lianji-icon-") as tmp:
        iconset = Path(tmp) / "AppIcon.iconset"
        iconset.mkdir()
        sizes = [
            (16, "icon_16x16.png"), (32, "icon_16x16@2x.png"),
            (32, "icon_32x32.png"), (64, "icon_32x32@2x.png"),
            (128, "icon_128x128.png"), (256, "icon_128x128@2x.png"),
            (256, "icon_256x256.png"), (512, "icon_256x256@2x.png"),
            (512, "icon_512x512.png"), (1024, "icon_512x512@2x.png"),
        ]
        for px, name in sizes:
            master.resize((px, px), Image.Resampling.LANCZOS).save(iconset / name)
        run(["/usr/bin/iconutil", "-c", "icns", str(iconset), "-o", str(RESOURCES / "AppIcon.icns")])


def write_launcher() -> None:
    script = f"""#!/bin/zsh
BUNDLE="$(cd "$(dirname "$0")/../.." && pwd)"
RUNTIME="$BUNDLE/Contents/Resources/runtime"
PYHOME="$RUNTIME/Python.framework/Versions/3.9"
export PYTHONHOME="$PYHOME"
export PYTHONPATH="$RUNTIME/site-packages"
export BILI_NOTES_HOME="$HOME/Library/Application Support/Lianji"
export LIANJI_PYTHON="$PYHOME/Resources/Python.app/Contents/MacOS/Python"
export LIANJI_LOG="$HOME/Library/Logs/Lianji.log"
export BILI_FFMPEG_BINARY="$RUNTIME/bin/ffmpeg"
export HF_HUB_DISABLE_PROGRESS_BARS=1
export PATH="$RUNTIME/bin:$PATH"

PORT=47833
HEALTH="http://127.0.0.1:$PORT/api/health"

if ! /usr/bin/curl -fsS --max-time 1 "$HEALTH" >/dev/null 2>&1; then
  /bin/mkdir -p "$(dirname "$LIANJI_LOG")" "$BILI_NOTES_HOME"
  /usr/bin/nohup /usr/bin/arch -arm64 "$RUNTIME/bin/node" "$RUNTIME/scripts/launch_bili_notes.mjs" >> "$LIANJI_LOG" 2>&1 < /dev/null
  for i in {{1..80}}; do
    if /usr/bin/curl -fsS --max-time 1 "$HEALTH" >/dev/null 2>&1; then break; fi
    /bin/sleep 0.2
  done
fi

/usr/bin/open "http://127.0.0.1:$PORT/"
"""
    path = MACOS / "launch"
    path.write_text(script, encoding="utf-8")
    path.chmod(0o755)


def write_readme() -> None:
    config_cmd = RELEASE_DIR / "配置 DeepSeek.command"
    config_cmd.write_text("""#!/bin/zsh
DIR="$(cd "$(dirname "$0")" && pwd)"
CONFIG_DIR="$HOME/Library/Application Support/Lianji"
CONFIG="$CONFIG_DIR/config.json"
/bin/mkdir -p "$CONFIG_DIR"
if [ ! -f "$CONFIG" ]; then
  /bin/cp "$DIR/config.example.json" "$CONFIG"
fi
/usr/bin/open -a TextEdit "$CONFIG"
echo '请在文本编辑中填写 deepseek_api_key 并保存，然后双击链记.app。'
""", encoding="utf-8")
    config_cmd.chmod(0o755)
    shutil.copy2(ROOT / "config.example.json", RELEASE_DIR / "config.example.json")
    text = """链记 · macOS 安装包

1. 将「链记.app」拖到“应用程序”文件夹。
2. 首次打开如提示无法验证开发者，请按住 Control 点击图标 → 打开 → 打开。
3. 配置 DeepSeek API Key：双击本目录中的「配置 DeepSeek.command」，在文本编辑里填入你的 API Key 并保存。
   如果系统拦截该脚本，可右键 → 打开，或手动把 config.example.json 复制到
   ~/Library/Application Support/Lianji/config.json 后编辑。
4. 双击链记，粘贴 B 站视频链接即可。
5. 首次转写会自动下载约 1.5GB Whisper 模型，请保持网络畅通；下载后后续使用无需重复下载。

详细图文说明见 GitHub README：
https://github.com/zhaha545/bili-notes-obsidian
"""
    (RELEASE_DIR / "安装说明.txt").write_text(text, encoding="utf-8")


def copy_runtime() -> None:
    if not PY_FRAMEWORK_SRC.exists():
        raise SystemExit(f"缺少 Python.framework：{PY_FRAMEWORK_SRC}")
    if not NODE_SRC.exists():
        raise SystemExit(f"缺少 Node：{NODE_SRC}")
    if not CURRENT_PYTHON.exists():
        raise SystemExit(f"缺少当前 Python 环境：{CURRENT_PYTHON}")

    (RUNTIME / "bin").mkdir(parents=True, exist_ok=True)
    shutil.copytree(PY_FRAMEWORK_SRC, RUNTIME / "Python.framework", symlinks=True)
    run(["/usr/bin/lipo", "-thin", "arm64", str(NODE_SRC), "-output", str(RUNTIME / "bin" / "node")])
    (RUNTIME / "bin" / "node").chmod(0o755)

    for item in ("app", "scripts"):
        shutil.copytree(ROOT / item, RUNTIME / item, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    for item in ("package.json", "README.md", "LICENSE", "CREDITS.md"):
        shutil.copy2(ROOT / item, RUNTIME / item)

    print("安装精简 Python 依赖到 site-packages ...", flush=True)
    run([
        str(CURRENT_PYTHON), "-m", "pip", "install",
        "--disable-pip-version-check", "--quiet",
        "--target", str(RUNTIME / "site-packages"),
        "-r", str(ROOT / "release-requirements.txt"),
    ])

    src = RUNTIME / "site-packages" / "imageio_ffmpeg" / "binaries"
    candidates = sorted(src.glob("ffmpeg-*")) if src.exists() else []
    if not candidates:
        raise SystemExit("未找到 imageio-ffmpeg 静态二进制")
    shutil.copy2(candidates[0], RUNTIME / "bin" / "ffmpeg")
    (RUNTIME / "bin" / "ffmpeg").chmod(0o755)

    config_example = RUNTIME / "config.example.json"
    shutil.copy2(ROOT / "config.example.json", config_example)


def main() -> None:
    RELEASE_DIR.mkdir(exist_ok=True)
    if APP.exists():
        shutil.rmtree(APP)
    MACOS.mkdir(parents=True)
    RESOURCES.mkdir(parents=True)
    write_icon()
    write_launcher()
    copy_runtime()
    write_readme()
    info = {
        "CFBundleName": APP_NAME,
        "CFBundleDisplayName": APP_NAME,
        "CFBundleIdentifier": "local.lianji.obsidian",
        "CFBundleVersion": "1.0.0",
        "CFBundleShortVersionString": "1.0.0",
        "CFBundlePackageType": "APPL",
        "CFBundleExecutable": "launch",
        "CFBundleIconFile": "AppIcon",
        "LSMinimumSystemVersion": "12.0",
        "LSUIElement": True,
        "NSHighResolutionCapable": True,
        "NSHumanReadableCopyright": "链记 contributors · MIT",
    }
    with (CONTENTS / "Info.plist").open("wb") as handle:
        plistlib.dump(info, handle)
    run(["/usr/bin/xattr", "-cr", str(APP)])
    run(["/usr/bin/codesign", "--force", "--deep", "--sign", "-", str(APP)])
    if STAGE_DIR.exists():
        shutil.rmtree(STAGE_DIR)
    STAGE_DIR.mkdir(parents=True)
    shutil.copytree(APP, STAGE_DIR / APP.name, symlinks=True)
    for name in ("安装说明.txt", "配置 DeepSeek.command", "config.example.json"):
        shutil.copy2(RELEASE_DIR / name, STAGE_DIR / name)
    if DMG.exists():
        DMG.unlink()
    run(["/usr/bin/hdiutil", "create", "-volname", APP_NAME, "-srcfolder", str(STAGE_DIR), "-ov", "-format", "UDZO", str(DMG)])
    shutil.rmtree(STAGE_DIR, ignore_errors=True)
    print(f"已生成：{DMG} ({DMG.stat().st_size / 1024 / 1024:.1f} MB)")


if __name__ == "__main__":
    main()
