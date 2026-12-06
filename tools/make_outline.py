#!/usr/bin/env python3
"""给卜卜的透明 PNG 烘焙一圈描边（硬边 + 柔光），输出同尺寸 RGBA。

用法：
  python3 tools/make_outline.py \
      --src mobile/www/assets/idle/body.png \
      --out /tmp/preview/body-black.png \
      --color 000000 --hard 1.0 --soft 4 --soft-alpha 0.30

--hard 是硬边向外扩张的像素数（浮点，内部用亚像素模糊近似）。
--soft 是柔光的 sigma，--soft-alpha 是柔光的不透明度。
"""

import argparse
import numpy as np
from PIL import Image, ImageFilter


def hex2rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def dilate_alpha(alpha, px):
    """把 alpha 掩膜向外扩 px 像素，返回 0~1 的连续覆盖。"""
    if px <= 0:
        return alpha
    # 用「模糊 + 阈值」做亚像素膨胀：sigma 与扩张量成正比
    img = Image.fromarray((alpha * 255).astype(np.uint8), "L")
    sigma = max(0.4, px * 0.62)
    blurred = np.array(img.filter(ImageFilter.GaussianBlur(sigma)), dtype=np.float32) / 255.0
    # 阈值随扩张量下调，保证边缘刚好推到 px 像素外
    thresh = 0.5 - min(0.34, px * 0.16)
    solid = np.clip((blurred - thresh) / 0.10 + 0.5, 0.0, 1.0)
    return solid


def build(src, color, hard, soft, soft_alpha):
    im = Image.open(src).convert("RGBA")
    arr = np.array(im, dtype=np.float32)
    a = arr[..., 3] / 255.0

    hard_mask = dilate_alpha(a, hard)

    if soft > 0:
        layer = Image.fromarray((hard_mask * 255).astype(np.uint8), "L")
        glow = np.array(layer.filter(ImageFilter.GaussianBlur(soft)), dtype=np.float32) / 255.0
        stroke_a = np.maximum(hard_mask, glow * soft_alpha)
    else:
        stroke_a = hard_mask

    stroke_a = np.clip(stroke_a, 0.0, 1.0)
    r, g, b = hex2rgb(color)
    out = np.zeros_like(arr)
    out[..., 0], out[..., 1], out[..., 2] = r, g, b
    out[..., 3] = stroke_a * 255.0

    # 原图叠在描边上面（over 合成）
    src_a = a[..., None]
    dst_a = stroke_a[..., None]
    out_rgb = arr[..., :3] * src_a + out[..., :3] * (1 - src_a)
    out[..., :3] = out_rgb
    out[..., 3] = np.clip(src_a + dst_a * (1 - src_a), 0, 1)[..., 0] * 255.0

    return Image.fromarray(out.astype(np.uint8), "RGBA")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--color", default="000000")
    ap.add_argument("--hard", type=float, default=1.0)
    ap.add_argument("--soft", type=float, default=4.0)
    ap.add_argument("--soft-alpha", type=float, default=0.30)
    args = ap.parse_args()

    img = build(args.src, args.color, args.hard, args.soft, args.soft_alpha)
    img.save(args.out)
    print("wrote", args.out, img.size)


if __name__ == "__main__":
    main()
