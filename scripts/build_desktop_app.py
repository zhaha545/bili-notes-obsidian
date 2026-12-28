#!/usr/bin/env python3
"""Build the clickable macOS desktop app for 课记. Run with the bundled Python."""
from __future__ import annotations

import plistlib
import shutil
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

APP_ROOT = Path(__file__).resolve().parent.parent
DESKTOP = Path.home() / "Desktop"
TARGET = DESKTOP / "课记.app"
MARKER = ".keji-generated"
NODE_CANDIDATES = [
    Path("/usr/local/bin/node"),
    Path("/opt/homebrew/bin/node"),
    Path.home() / ".dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node",
]


def find_node() -> str:
    for candidate in NODE_CANDIDATES:
        if candidate.exists():
            return str(candidate)
    found = shutil.which("node")
    if not found:
        raise SystemExit("找不到 node 可执行文件")
    return found


def linear_gradient(size: int, start: tuple[int, int, int], end: tuple[int, int, int]) -> Image.Image:
    image = Image.new("RGB", (size, size))
    pixels = image.load()
    for y in range(size):
        for x in range(size):
            t = max(0.0, min(1.0, (x * 0.35 + y * 0.65) / size))
            pixels[x, y] = tuple(int(start[i] * (1 - t) + end[i] * t) for i in range(3))
    return image


def rounded_mask(size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def draw_icon(size: int = 1024) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    background = linear_gradient(size, (32, 128, 107), (12, 52, 45)).convert("RGBA")

    glow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse((40, -180, 760, 540), fill=(255, 235, 190, 58))
    glow = glow.filter(ImageFilter.GaussianBlur(130))
    background.alpha_composite(glow)

    canvas.alpha_composite(background)
    canvas.putalpha(rounded_mask(size, 230))

    # Soft shadow under the open book.
    shadow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle((190, 354, 842, 806), radius=70, fill=(5, 26, 22, 100))
    shadow = shadow.filter(ImageFilter.GaussianBlur(34))
    canvas.alpha_composite(shadow)

    draw = ImageDraw.Draw(canvas)
    # Open book: two warm paper pages.
    left_page = [(170, 322), (478, 286), (510, 742), (216, 790)]
    right_page = [(846, 322), (532, 286), (506, 742), (806, 790)]
    draw.polygon(left_page, fill=(255, 253, 244, 255))
    draw.polygon(right_page, fill=(246, 243, 229, 255))
    # Page folds and spine.
    draw.line([(478, 286), (510, 742)], fill=(216, 208, 186, 255), width=5)
    draw.line([(532, 286), (506, 742)], fill=(220, 212, 190, 255), width=5)
    draw.line([(512, 302), (510, 742)], fill=(223, 212, 183, 255), width=9)

    # Text strokes on pages.
    stroke = (186, 201, 191, 255)
    for index, y in enumerate([438, 492, 546, 600, 654]):
        inset = index % 2 * 18
        draw.rounded_rectangle((246 + inset, y, 438 - inset, y + 14), radius=7, fill=stroke)
        draw.rounded_rectangle((562 + inset, y + 6, 748 - inset, y + 20), radius=7, fill=stroke)

    # Knowledge constellation rising from the book.
    line_color = (215, 150, 66, 255)
    draw.line([(512, 220), (348, 414)], fill=line_color, width=10)
    draw.line([(512, 220), (680, 404)], fill=line_color, width=10)
    draw.line([(512, 220), (512, 514)], fill=line_color, width=10)
    draw.line([(348, 414), (250, 296)], fill=line_color, width=7)
    draw.line([(680, 404), (774, 302)], fill=line_color, width=7)

    nodes = [(512, 202, 47, (250, 208, 126, 255)), (348, 414, 31, (245, 191, 101, 255)),
             (680, 404, 31, (245, 191, 101, 255)), (512, 514, 29, (245, 191, 101, 255)),
             (250, 296, 20, (255, 222, 158, 255)), (774, 302, 20, (255, 222, 158, 255))]
    for x, y, radius, color in nodes:
        draw.ellipse((x - radius - 8, y - radius - 8, x + radius + 8, y + radius + 8), fill=(255, 240, 205, 75))
        draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=color)
        draw.ellipse((x - radius * 0.45, y - radius * 0.45, x - radius * 0.05, y - radius * 0.05), fill=(255, 255, 246, 130))

    # Progress bookmark.
    draw.rounded_rectangle((722, 550, 752, 700), radius=13, fill=(224, 141, 64, 255))
    draw.polygon([(722, 700), (737, 678), (752, 700)], fill=(12, 52, 45, 255))

    return canvas


def write_icon(resources: Path, work: Path) -> None:
    master = draw_icon(1024)
    master.save(work / "icon_1024.png")
    iconset = work / "AppIcon.iconset"
    iconset.mkdir(exist_ok=True)
    sizes = [(16, "icon_16x16.png"), (32, "icon_16x16@2x.png"), (32, "icon_32x32.png"), (64, "icon_32x32@2x.png"),
             (128, "icon_128x128.png"), (256, "icon_128x128@2x.png"), (256, "icon_256x256.png"),
             (512, "icon_256x256@2x.png"), (512, "icon_512x512.png"), (1024, "icon_512x512@2x.png")]
    for px, name in sizes:
        master.resize((px, px), Image.Resampling.LANCZOS).save(iconset / name)
    subprocess.run(["/usr/bin/iconutil", "-c", "icns", str(iconset), "-o", str(resources / "AppIcon.icns")], check=True)


def write_launcher(macos: Path, node_path: str) -> None:
    launcher = f"""#!/bin/zsh
APP_ROOT={str(APP_ROOT)!r}
NODE={node_path!r}
PORT=47831
LOG="$HOME/Library/Logs/KeJi.log"
HEALTH="http://127.0.0.1:$PORT/api/health"

if ! /usr/bin/curl -fsS --max-time 1 "$HEALTH" >/dev/null 2>&1; then
  /bin/mkdir -p "$(dirname "$LOG")"
  cd "$APP_ROOT" || exit 1
  /usr/bin/nohup "$NODE" "$APP_ROOT/app/server.js" >> "$LOG" 2>&1 < /dev/null &
  for i in {{1..60}}; do
    if /usr/bin/curl -fsS --max-time 1 "$HEALTH" >/dev/null 2>&1; then break; fi
    /bin/sleep 0.2
  done
fi

/usr/bin/open "http://127.0.0.1:$PORT/"
"""
    path = macos / "launch"
    path.write_text(launcher, encoding="utf-8")
    path.chmod(0o755)


def main() -> None:
    if TARGET.exists():
        generated = TARGET / "Contents" / "Resources" / MARKER
        if not generated.exists():
            raise SystemExit(f"桌面已存在同名但非本脚本创建的应用：{TARGET}")
        shutil.rmtree(TARGET)
    contents = TARGET / "Contents"
    macos = contents / "MacOS"
    resources = contents / "Resources"
    macos.mkdir(parents=True)
    resources.mkdir(parents=True)
    (resources / MARKER).write_text("generated by dsh课程助手/scripts/build_desktop_app.py\n", encoding="utf-8")

    node_path = find_node()
    write_launcher(macos, node_path)

    import tempfile
    with tempfile.TemporaryDirectory(prefix="keji-icon-") as tmp:
        write_icon(resources, Path(tmp))

    info = {
        "CFBundleName": "课记",
        "CFBundleDisplayName": "课记",
        "CFBundleIdentifier": "local.keji.course-notes",
        "CFBundleVersion": "2.1",
        "CFBundleShortVersionString": "2.1",
        "CFBundlePackageType": "APPL",
        "CFBundleExecutable": "launch",
        "CFBundleIconFile": "AppIcon",
        "LSMinimumSystemVersion": "12.0",
        "LSUIElement": True,
        "NSHighResolutionCapable": True,
        "NSHumanReadableCopyright": "Local course notes assistant",
    }
    with (contents / "Info.plist").open("wb") as handle:
        plistlib.dump(info, handle)
    print(f"已生成桌面快捷方式：{TARGET}")
    print(f"启动器使用 Node：{node_path}")


if __name__ == "__main__":
    main()
