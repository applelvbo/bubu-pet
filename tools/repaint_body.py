#!/usr/bin/env python3
"""补画「被叶子挡住的身体顶部」，让身体变成完整的一颗球。

不用生成模型，也不靠椭圆拟合（拟合会把叶根一起吞掉）。做法是：
  1. 身体轮廓取**凸包** —— 叶根挖出来的那个凹口正好被填平，球还是原来的球；
  2. 凹口用 OpenCV inpaint 补色（周围就是同一片橙色/蓝色，接缝基本看不出来）；
  3. 轮廓按 1px 羽化，其余像素保持原图不动 —— 所以不会掉色、不会变平。

补完之后叶子就能放到身体**后面**摇摆，根部永远不会有缝。

输出：parts/<name>/body_full.png、docs/repaint-preview.png
用法：python3 tools/repaint_body.py
"""

import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
PARTS = ROOT / "parts"

# 叶子摇摆支点（原图坐标）：身体顶端稍下一点
PIVOT = {"carrot": (443, 396), "blue": (399, 330)}


def complete_body(alpha):
    """凸包补平叶根缺口。"""
    m = (alpha > 100).astype(np.uint8)
    cnts, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    cnt = max(cnts, key=cv2.contourArea)
    hull = cv2.convexHull(cnt)
    full = np.zeros_like(m)
    cv2.drawContours(full, [hull], -1, 1, -1)
    return full


def repaint(name):
    rgba = np.asarray(Image.open(PARTS / name / "body.png").convert("RGBA"))
    rgb, alpha = rgba[..., :3].copy(), rgba[..., 3].astype(np.float32)

    full = complete_body(alpha)
    hole = ((full > 0) & (alpha < 100)).astype(np.uint8) * 255
    hole = cv2.dilate(hole, np.ones((5, 5), np.uint8))
    filled = cv2.inpaint(rgb, hole, 11, cv2.INPAINT_TELEA)

    # 只补洞，其他像素原封不动
    out_rgb = np.where(hole[..., None] > 0, filled, rgb)

    m_soft = cv2.GaussianBlur((full * 255).astype(np.float32), (0, 0), 1.0)
    out_alpha = np.clip(np.maximum(alpha, m_soft), 0, 255)

    out = np.dstack([out_rgb, out_alpha]).astype(np.uint8)
    Image.fromarray(out, "RGBA").save(PARTS / name / "body_full.png")
    return out, hole


def extend_down(mask, rgb, px=48):
    """把部件沿竖直方向往下「挤」出一段（颜色跟着往下搬），塞到身体后面去。

    这就是补画被挡住部分最省事的做法：反正看不见，只要不露缝、颜色对得上就行。
    """
    m = (mask > 100).astype(np.float32)
    out_c = rgb.astype(np.float32).copy()
    out_a = m.copy()
    def shift_down(a, k):
        out = np.zeros_like(a)
        out[k:] = a[:-k]
        return out

    for k in range(1, px + 1):
        mc = shift_down(m, k)
        cc = shift_down(rgb, k).astype(np.float32)
        add = (mc > 0) & (out_a <= 0)
        out_c[add] = cc[add]
        out_a[add] = mc[add]
    return out_c.astype(np.uint8), (out_a * 255).astype(np.uint8)


def build_full_leaves(name):
    """给每片叶子补出被身体挡住的那一截，输出 leaf_i_full.png。"""
    meta = json.loads((PARTS / f"{name}.json").read_text())
    for i in range(1, 4):
        part = f"leaf_{i}"
        im = np.asarray(Image.open(PARTS / name / f"{part}.png").convert("RGBA"))
        rgb, a = im[..., :3], im[..., 3]
        c2, a2 = extend_down(a, rgb)
        out = np.dstack([c2, a2])
        Image.fromarray(out, "RGBA").save(PARTS / name / f"{part}_full.png")


def leaves_canvas(name, size, angle, pivot):
    """三片叶子按原图坐标拼成一层（画布是原图大小），再整体绕支点转 angle 度。"""
    meta = json.loads((PARTS / f"{name}.json").read_text())
    layer = Image.new("RGBA", size, (0, 0, 0, 0))
    for i in range(1, 4):
        part = f"leaf_{i}"
        f_full = PARTS / name / f"{part}_full.png"
        p = Image.open(f_full if f_full.exists() else PARTS / name / f"{part}.png").convert("RGBA")
        ox, oy = meta["parts"][part]["origin"]
        layer.alpha_composite(p, (ox, oy))
    if angle:
        layer = layer.rotate(angle, resample=Image.BICUBIC, center=pivot)
    return layer


def preview(name, body, pivot, path_out):
    meta = json.loads((PARTS / f"{name}.json").read_text())
    size = tuple(meta["canvas"])
    bx, by = meta["parts"]["body"]["origin"]
    body_im = Image.new("RGBA", size, (0, 0, 0, 0))
    body_im.alpha_composite(Image.fromarray(body, "RGBA"), (bx, by))

    shots = [("补完的身体（叶根缺口已填平）", body_im.copy())]
    for ang in (0, -7, 7):
        comp = Image.new("RGBA", size, (0, 0, 0, 0))
        comp.alpha_composite(leaves_canvas(name, size, ang, pivot))   # 叶子在身后
        comp.alpha_composite(body_im)                                  # 身体压上来
        shots.append((f"叶子转 {ang:+d}°，身体在前", comp))
    return shots


def cjk_font(size=15):
    for f in ("/System/Library/Fonts/PingFang.ttc",
              "/System/Library/Fonts/Hiragino Sans GB.ttc",
              "/Library/Fonts/Arial Unicode.ttf"):
        try:
            return ImageFont.truetype(f, size)
        except Exception:
            continue
    return ImageFont.load_default()


def contact(items, path):
    cell, top = 280, 34
    W = len(items) * (cell + 14) + 14
    H = cell + top + 14
    sheet = Image.new("RGB", (W, H), (244, 245, 250))
    d = ImageDraw.Draw(sheet)
    font = cjk_font(15)
    for i, (label, im) in enumerate(items):
        x = 14 + i * (cell + 14)
        for by in range(0, cell, 12):
            for bx in range(0, cell, 12):
                shade = 234 if (bx // 12 + by // 12) % 2 == 0 else 220
                d.rectangle([x + bx, top + by, x + bx + 11, top + by + 11], fill=(shade, shade, shade))
        im = im.copy()
        im.thumbnail((cell - 16, cell - 16), Image.LANCZOS)
        sheet.paste(im, (x + (cell - im.width) // 2, top + (cell - im.height) // 2), im)
        d.text((x + 4, 14), label, fill=(80, 80, 92), font=font)
    path.parent.mkdir(parents=True, exist_ok=True)   # docs/ 不入库，clone 下来没有这个目录
    sheet.save(path)
    print("preview ->", path)


def im_label(i):
    return ["补完", "0°", "-7°", "+7°"][i % 4] if i else "补完"


def main():
    shots = []
    for name, pivot in PIVOT.items():
        build_full_leaves(name)
        body, hole = repaint(name)
        print(name, "补了", int((hole > 0).sum()), "像素")
        shots += preview(name, body, pivot, None)[1:]  # 预览只要叶子部分
    # 单独再拼一张：身体 + 两张旋转对比
    items = []
    for name, pivot in PIVOT.items():
        body = np.asarray(Image.open(PARTS / name / "body_full.png").convert("RGBA"))
        items += preview(name, body, pivot, None)
    contact(items, ROOT / "docs" / "repaint-preview.png")


if __name__ == "__main__":
    main()
