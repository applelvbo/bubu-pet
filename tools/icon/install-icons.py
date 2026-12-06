#!/usr/bin/env python3
"""把 /tmp 里的 1024 母版切成各密度写进 Android 工程。

顺序：先跑 make-icon.js 出 legacy / fg / bg 三张图，再跑这个。

    ./node_modules/.bin/electron tools/icon/make-icon.js   # MODE=legacy|fg|bg
    python3 tools/icon/install-icons.py

会生成：
  mipmap-*/ic_launcher.png          传统方图标（圆角，给 Android 7 及不吃 adaptive 的启动器）
  mipmap-*/ic_launcher_round.png    圆形版
  mipmap-*/ic_launcher_foreground.png   adaptive 前景（108dp，内容收在安全区）
  mipmap-*/ic_launcher_background.png   adaptive 背景（满幅）
  mipmap-anydpi-v26/ic_launcher.xml / ic_launcher_round.xml
"""
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
RES = os.path.join(ROOT, "mobile", "android", "app", "src", "main", "res")

# 密度 -> (legacy 边长, adaptive 108dp 边长)
DENSITIES = {
    "mdpi": (48, 108),
    "hdpi": (72, 162),
    "xhdpi": (96, 216),
    "xxhdpi": (144, 324),
    "xxxhdpi": (192, 432),
}


def load(path):
    im = Image.open(path).convert("RGBA")
    side = min(im.size)
    return im.crop((0, 0, side, side)).resize((1024, 1024), Image.LANCZOS)


def main():
    legacy = load("/tmp/icon-legacy-1024.png")
    fg = load("/tmp/icon-fg-1024.png")
    bg = load("/tmp/icon-bg-1024.png")

    # 圆形版：按圆裁掉四角
    mask = Image.new("L", (1024, 1024), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, 1023, 1023), fill=255)
    rnd = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    rnd.paste(legacy, (0, 0), mask)

    for den, (legacy_px, adaptive_px) in DENSITIES.items():
        d = os.path.join(RES, f"mipmap-{den}")
        os.makedirs(d, exist_ok=True)
        legacy.resize((legacy_px, legacy_px), Image.LANCZOS).save(os.path.join(d, "ic_launcher.png"))
        rnd.resize((legacy_px, legacy_px), Image.LANCZOS).save(os.path.join(d, "ic_launcher_round.png"))
        fg.resize((adaptive_px, adaptive_px), Image.LANCZOS).save(
            os.path.join(d, "ic_launcher_foreground.png"))
        bg.resize((adaptive_px, adaptive_px), Image.LANCZOS).save(
            os.path.join(d, "ic_launcher_background.png"))
        print(f"{den}: legacy {legacy_px}px, adaptive {adaptive_px}px")

    xml_dir = os.path.join(RES, "mipmap-anydpi-v26")
    os.makedirs(xml_dir, exist_ok=True)
    for name in ("ic_launcher", "ic_launcher_round"):
        with open(os.path.join(xml_dir, name + ".xml"), "w", encoding="utf-8") as f:
            f.write(
                '<?xml version="1.0" encoding="utf-8"?>\n'
                '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
                '    <background android:drawable="@mipmap/ic_launcher_background" />\n'
                '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n'
                '</adaptive-icon>\n'
            )
    print("adaptive icon xml 写好")


if __name__ == "__main__":
    main()
