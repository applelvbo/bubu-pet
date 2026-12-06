#!/usr/bin/env python3
"""把 Electron 里抓到的窗口截图合成到一张假桌面上，生成 docs 里的效果图。
用法：python3 tools/make_docs_shots.py /tmp/idle.png docs/screenshot-idle.png
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

W, H = 900, 620


def desktop():
    ys, xs = np.mgrid[0:H, 0:W]
    base = np.zeros((H, W, 3), dtype=np.float32)
    t = (xs / W) * 0.55 + (ys / H) * 0.45
    top = np.array([255, 246, 234], dtype=np.float32)
    bot = np.array([223, 228, 240], dtype=np.float32)
    for c in range(3):
        base[..., c] = top[c] * (1 - t) + bot[c] * t
    glow = np.exp(-(((xs - W * 0.2) ** 2 + (ys - H * 0.15) ** 2) / (2 * (W * 0.32) ** 2)))
    base += glow[..., None] * np.array([10, 6, 0])
    return Image.fromarray(np.clip(base, 0, 255).astype(np.uint8)).convert("RGBA")


def main():
    src, out = sys.argv[1], sys.argv[2]
    im = Image.open(src).convert("RGBA")
    scale = 1.0
    im = im.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)
    canvas = desktop()
    canvas.alpha_composite(im, (W - im.width - 10, H - im.height - 10))
    Path(out).parent.mkdir(parents=True, exist_ok=True)   # docs/ 不入库，目录可能不存在
    canvas.convert("RGB").save(out, quality=95)
    print(out, canvas.size)


if __name__ == "__main__":
    main()
