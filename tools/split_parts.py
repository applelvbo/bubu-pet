#!/usr/bin/env python3
"""把一张玩偶商品图拆成可以单独动的部件（对应 plan.md 1.1 的拆件清单）。

拆得出来：body 身体 / leaf 叶子（每片独立）/ eye_white 眼白 / pupil 瞳孔 / mouth 嘴 / brow 怒眉
拆不出来：角、尾巴、手脚——原图里没有，只能另外画。

思路：颜色分割 + 连通域 + 距离场 + OpenCV inpaint，不依赖 AI 抠图模型。
  1. 去白底（复用 make_assets 的抠图流程：边缘染色 + 去投影）
  2. 眼睛：找白色眼球 → 填成完整椭圆 → 椭圆里那块深色就是瞳孔
  3. 嘴 / 眉毛：深色连通域，按「在眼睛上方还是下方」分类
  4. 叶子：按颜色取，距离场找每个叶瓣的峰，再按最近峰分片（每片外扩留重叠）
  5. 身体：把上面这些整块挖掉 → cv2.inpaint 补平

依赖：numpy、Pillow、opencv-python（pip install opencv-python-headless）
用法：python3 tools/split_parts.py
输出：parts/<carrot|blue>/*.png、parts/<name>.json、docs/parts-preview.png
"""

import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

import make_assets as ma

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "parts"

SOURCES = {
    # brows=False：这张原图本来就没有眉毛，硬拆会把叶子根部的阴影当成眉毛
    "carrot": {"src": ROOT / "assets" / "bubu-carrot2.jpg", "sat": 55, "leaf": "green", "brows": False},
    "blue": {"src": ROOT / "assets" / "bubu-blue-source.jpg", "sat": 55, "leaf": "navy", "brows": True},
}


# ---------- 基础工具 ----------
def mask_of(cond):
    return (cond.astype(np.uint8) * 255)


def blobs(mask, min_area):
    n, lab, stats, cents = cv2.connectedComponentsWithStats((mask > 0).astype(np.uint8), 8)
    out = [i for i in range(1, n) if stats[i, cv2.CC_STAT_AREA] >= min_area]
    out.sort(key=lambda i: -stats[i, cv2.CC_STAT_AREA])
    return lab, stats, cents, out


def fill_holes(mask):
    """把一个 blob 内部的洞填掉（眼球、椭圆化都靠它）。"""
    m = (mask > 0).astype(np.uint8)
    h, w = m.shape
    ff = m.copy()
    ff2 = np.zeros((h + 2, w + 2), np.uint8)
    cv2.floodFill(ff, ff2, (0, 0), 2)
    # 外部区域现在是 2，剩下的 0 就是内部洞
    holes = (ff == 0).astype(np.uint8)
    return ((m > 0) | (holes > 0)).astype(np.uint8)


def grow(mask, px):
    k = np.ones((px * 2 + 1, px * 2 + 1), np.uint8)
    return cv2.dilate((mask > 0).astype(np.uint8), k)


def bbox_of(mask):
    ys, xs = np.where(mask > 0)
    if len(xs) == 0:
        return (0, 0, 1, 1)
    return (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)


def crop(rgba, box, pad=4):
    x0, y0, x1, y1 = box
    x0, y0 = max(0, x0 - pad), max(0, y0 - pad)
    x1, y1 = min(rgba.shape[1], x1 + pad), min(rgba.shape[0], y1 + pad)
    return rgba[y0:y1, x0:x1], (x0, y0)


def soft_layer(rgb, alpha, mask, feather=1.2):
    m = cv2.GaussianBlur((mask > 0).astype(np.float32) * 255, (0, 0), feather)
    m = np.clip(m * (alpha > 50), 0, 255)
    return np.dstack([rgb, m.astype(np.uint8)])


# ---------- 各部位 ----------
def body_silhouette(rgb, alpha, kind):
    r, g, b = (rgb[..., i].astype(int) for i in range(3))
    if kind == "green":                      # 胡萝卜：橙色球（必须红明显多于绿，别把叶子算进来）
        m = (r > 150) & (r - g > 55) & (r - b > 80)
    else:                                    # 蓝卜卜：亮蓝球（叶子是深藏青，V 很低）
        m = (b > 150) & (b - r > 50) & (b - g > 35)
    m &= alpha > 100
    m = fill_holes(mask_of(m) // 255 > 0)
    # 只保留最大连通块，别让叶子上的高光把「身体」撑到叶子上去
    n, lab, stats, _ = cv2.connectedComponentsWithStats(m.astype(np.uint8), 8)
    if n > 1:
        big = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        m = (lab == big)
    return m


def leaf_color(rgb, alpha, kind):
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    H, S, V = hsv[..., 0].astype(int), hsv[..., 1].astype(int), hsv[..., 2].astype(int)
    if kind == "green":
        m = (H > 35) & (H < 90) & (S > 70)
    else:
        m = (V < 155) & (rgb[..., 2].astype(int) > rgb[..., 0].astype(int) + 5)
    return ((m & (alpha > 80)).astype(np.uint8)) * 255


def split_leaves(leaf_u8, guide_rgb, count=3):
    """距离场找每个叶瓣的峰，再按「离哪个峰最近」切片。"""
    dist = cv2.distanceTransform(leaf_u8, cv2.DIST_L2, 5)
    k = np.ones((31, 31), np.uint8)
    peaks = ((dist >= cv2.dilate(dist, k)) & (dist > dist.max() * 0.35)).astype(np.uint8)
    n, lab = cv2.connectedComponents(fill_holes(peaks))
    cand = []
    for i in range(1, n):
        ys, xs = np.where(lab == i)
        if len(xs):
            cand.append((dist[ys, xs].max(), int(xs.mean()), int(ys.mean())))
    cand.sort(reverse=True)
    if len(cand) < count:
        return []
    seeds = cand[:count]

    # 用 watershed 沿着叶子之间的暗缝切，比「离谁近归谁」自然得多
    markers = np.zeros(leaf_u8.shape, np.int32)
    for i, (_, x, y) in enumerate(seeds):
        markers[y, x] = i + 1
    markers[leaf_u8 == 0] = 0
    guide = cv2.cvtColor(guide_rgb, cv2.COLOR_RGB2BGR)
    guide = cv2.GaussianBlur(guide, (5, 5), 0)
    markers = cv2.watershed(guide, markers)
    markers[leaf_u8 == 0] = 0

    parts = []
    for i in range(count):
        p = ((markers == i + 1) & (leaf_u8 > 0)).astype(np.uint8)
        p = grow(p, 12) & (leaf_u8 > 0)     # 外扩留重叠，根部不至于开缝
        parts.append(p > 0)
    parts.sort(key=lambda m: np.where(m)[1].mean())
    return parts


def find_eyes(rgb, alpha, body, body_top):
    """返回 [(眼睛轮廓 mask, 瞳孔 mask), ...]，左眼在前。

    眼白往往只是一圈月牙，直接填洞没用；改用它外接的凸包当眼睛轮廓，
    轮廓里「不是白色」的那块就是瞳孔。
    """
    mx = rgb.max(axis=2).astype(int)
    mn = rgb.min(axis=2).astype(int)
    bright = (mx > 195) & ((mx - mn) < 45) & (alpha > 100) & (body > 0)
    bright[: body_top + 60, :] = False            # 只看脸，不看叶子高光
    lab, stats, cents, keep = blobs(mask_of(bright), 300)

    eyes = []
    for i in keep[:6]:
        blob = (lab == i).astype(np.uint8)
        bb = bbox_of(blob)
        w, h = bb[2] - bb[0], bb[3] - bb[1]
        if w < 25 or h < 25 or not (0.45 < w / h < 2.2):
            continue
        cnts, _ = cv2.findContours(blob, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if not cnts:
            continue
        hull = cv2.convexHull(cnts[0])
        hull_m = np.zeros_like(blob)
        cv2.drawContours(hull_m, [hull], -1, 1, -1)
        hull_m = cv2.morphologyEx(hull_m, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))

        inner = (hull_m > 0) & ~(blob > 0)        # 轮廓里不属于眼白的部分
        pl, ps, pc, pk = blobs(mask_of(inner), max(200, int(hull_m.sum() * 0.05)))
        if not pk:
            continue
        pm = (pl == pk[0]) == 1
        eyes.append((hull_m > 0, pm))
        if len(eyes) == 2:
            break
    eyes.sort(key=lambda e: np.where(e[0])[1].mean())
    return eyes


def find_dark_parts(rgb, alpha, body, eyes, leaf_u8, body_top):
    """嘴（眼睛下方）和眉毛（眼睛上方）。"""
    mx = rgb.max(axis=2).astype(int)
    sat = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)[..., 1].astype(int)
    # 五官是「黑」，叶子边缘的深绿饱和度很高，用饱和度就能排掉
    dark = ((mx < 95) & (sat < 130) & (alpha > 100) & (body > 0)
            & (cv2.dilate(leaf_u8, np.ones((61, 61), np.uint8)) == 0))
    dark[: int(body_top) + 90, :] = False         # 叶子根部那一圈阴影不算五官
    lab, stats, cents, keep = blobs(mask_of(dark), 120)

    if eyes:
        eye_y = float(np.mean([np.where(e[0])[0].mean() for e in eyes]))
        eye_h = float(np.mean([bbox_of(e[0])[3] - bbox_of(e[0])[1] for e in eyes]))
    else:
        eye_y, eye_h = alpha.shape[0] * 0.5, 40

    mouth, brows = None, []
    for i in keep:
        blob = lab == i
        bb = bbox_of(blob)
        w, h = bb[2] - bb[0], bb[3] - bb[1]
        cy = cents[i][1]
        if cy > eye_y + eye_h * 0.15:
            if mouth is None:
                mouth = blob
        elif cy < eye_y - eye_h * 0.10 and w > h * 1.6:
            # 眉毛要落在两只眼睛的横向范围里、且离眼睛够近，
            # 不然身体边缘的暗块也会被当成眉毛
            if eyes:
                ex0 = min(bbox_of(e[0])[0] for e in eyes)
                ex1 = max(bbox_of(e[0])[2] for e in eyes)
                span = ex1 - ex0
                inside = bb[0] > ex0 - span * 0.25 and bb[2] < ex1 + span * 0.25
                near = min(np.hypot(cents[i][0] - np.where(e[0])[1].mean(),
                                    cents[i][1] - np.where(e[0])[0].mean()) for e in eyes)
                if inside and near < eye_h * 2.0:
                    brows.append(blob)
    brows.sort(key=lambda m: np.where(m)[1].mean())
    return mouth, brows[:2]


# ---------- 主流程 ----------
def split_one(name, spec):
    img = Image.open(spec["src"]).convert("RGB")
    cut = ma.cutout(img, spec["sat"])
    rgba = np.asarray(cut)
    rgb, alpha = rgba[..., :3].copy(), rgba[..., 3].copy()

    body = body_silhouette(rgb, alpha, spec["leaf"])
    leaf_u8 = leaf_color(rgb, alpha, spec["leaf"])
    # 叶子只保留身体顶端以上的部分（免得把身上反光算进去）
    body_top = bbox_of(body)[1]
    leaf_u8[body_top + 70:, :] = 0

    leaves = split_leaves(leaf_u8, rgb, 3)
    eyes = find_eyes(rgb, alpha, body, body_top)
    mouth, brows = find_dark_parts(rgb, alpha, body, eyes, leaf_u8, body_top)
    if not spec.get("brows", True):
        brows = []

    outdir = OUT / name
    if outdir.exists():
        for f in outdir.glob("*.png"):
            f.unlink()
    outdir.mkdir(parents=True, exist_ok=True)
    manifest = {"source": spec["src"].name,
                "canvas": [int(alpha.shape[1]), int(alpha.shape[0])],
                "parts": {}}

    def save(part, mask, feather=1.2):
        bb = bbox_of(mask)
        data, origin = crop(soft_layer(rgb, alpha, mask, feather), bb)
        Image.fromarray(data.astype(np.uint8), "RGBA").save(outdir / f"{part}.png")
        manifest["parts"][part] = {"file": f"{part}.png", "bbox": bb, "origin": origin}

    for i, lf in enumerate(leaves, 1):
        save(f"leaf_{i}", lf, feather=3.5)      # 轻微羽化：太多会出现重影
    for i, (ellipse, pupil) in enumerate(eyes, 1):
        side = "L" if i == 1 else "R"
        # 眼白：整个椭圆，瞳孔那块填成眼白的中位色
        white_px = rgb[(ellipse > 0) & (pupil == 0)]
        fill_color = np.median(white_px, axis=0) if len(white_px) else np.array([250, 250, 250])
        white_rgb = rgb.copy()
        white_rgb[pupil] = fill_color.astype(np.uint8)
        d, o = crop(soft_layer(white_rgb, alpha, ellipse), bbox_of(ellipse))
        Image.fromarray(d.astype(np.uint8), "RGBA").save(outdir / f"eye_white_{side}.png")
        manifest["parts"][f"eye_white_{side}"] = {"file": f"eye_white_{side}.png",
                                                  "bbox": bbox_of(ellipse), "origin": o}
        save(f"pupil_{side}", pupil)
    if mouth is not None:
        save("mouth", (grow(mouth, 3) > 0), feather=2.0)
    for i, b in enumerate(brows, 1):
        save(f"brow_{'L' if i == 1 else 'R'}", (grow(b, 2) > 0), feather=1.8)

    # 身体：叶子部位直接挖空（交给叶子层去盖），五官部位 inpaint 补平
    leaf_union = np.zeros_like(alpha, np.uint8)
    for m in leaves:
        leaf_union |= mask_of(m)
    leaf_union = grow(leaf_union > 0, 26)

    hole = np.zeros_like(alpha, np.uint8)
    for ellipse, pupil in eyes:
        hole |= mask_of(ellipse)
    if mouth is not None:
        m_dark = ((rgb.max(axis=2).astype(int) < 135)
                  & (cv2.dilate(mask_of(mouth), np.ones((91, 91), np.uint8)) > 0))
        hole |= mask_of(mouth) | mask_of(m_dark)
    for b in brows:
        hole |= mask_of(b)
    hole = grow(hole > 0, 12) & (alpha > 100).astype(np.uint8) * 255
    body_rgb = cv2.inpaint(rgb, hole, 11, cv2.INPAINT_TELEA)

    body_alpha = alpha.copy()
    body_alpha[leaf_union > 0] = 0                       # 叶子整块从身体上挖掉
    data, origin = crop(np.dstack([body_rgb, body_alpha]), bbox_of(body_alpha > 40))
    Image.fromarray(data.astype(np.uint8), "RGBA").save(outdir / "body.png")
    manifest["parts"]["body"] = {"file": "body.png", "bbox": bbox_of(body_alpha > 40), "origin": origin}

    (OUT / f"{name}.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2))
    return manifest, outdir


PARTS = ["body", "leaf_1", "leaf_2", "leaf_3", "eye_white_L", "eye_white_R",
         "pupil_L", "pupil_R", "mouth", "brow_L", "brow_R"]


def compose(manifest, outdir):
    """按 manifest 把部件重新叠回去，验证对齐。"""
    w, h = manifest["canvas"]
    canvas = np.zeros((h, w, 4), np.uint8)
    order = ["body", "leaf_1", "leaf_2", "leaf_3", "brow_L", "brow_R",
             "eye_white_L", "eye_white_R", "pupil_L", "pupil_R", "mouth"]
    for part in order:
        info = manifest["parts"].get(part)
        if not info:
            continue
        im = np.asarray(Image.open(outdir / info["file"]).convert("RGBA"))
        ox, oy = info["origin"]
        region = canvas[oy:oy + im.shape[0], ox:ox + im.shape[1]]
        a = im[..., 3:4].astype(np.float32) / 255.0
        region[..., :3] = (im[..., :3] * a + region[..., :3] * (1 - a)).astype(np.uint8)
        region[..., 3] = np.maximum(region[..., 3], im[..., 3])
    return canvas


def contact_sheet(items, path):
    cell, pad = 170, 12
    cols = len(PARTS) + 1
    W = cols * (cell + pad) + pad
    H = len(items) * (cell + 56) + pad
    sheet = Image.new("RGB", (W, H), (246, 246, 250))
    d = ImageDraw.Draw(sheet)
    for row, (name, (manifest, outdir)) in enumerate(items.items()):
        y = pad + 34 + row * (cell + 56)
        d.text((pad, y - 20), f"{name}   （最后一格是按这些部件重新叠回去的效果）", fill=(80, 80, 92))
        for col, part in enumerate(PARTS):
            x = pad + col * (cell + pad)
            for by in range(0, cell, 10):
                for bx in range(0, cell, 10):
                    shade = 234 if (bx // 10 + by // 10) % 2 == 0 else 218
                    d.rectangle([x + bx, y + by, x + bx + 9, y + by + 9], fill=(shade, shade, shade))
            f = outdir / f"{part}.png"
            if f.exists():
                im = Image.open(f).convert("RGBA")
                im.thumbnail((cell - 14, cell - 14), Image.LANCZOS)
                sheet.paste(im, (x + (cell - im.width) // 2, y + (cell - im.height) // 2), im)
            d.text((x + 3, y + cell - 13), part, fill=(120, 120, 132))

        x = pad + len(PARTS) * (cell + pad)
        for by in range(0, cell, 10):
            for bx in range(0, cell, 10):
                shade = 234 if (bx // 10 + by // 10) % 2 == 0 else 218
                d.rectangle([x + bx, y + by, x + bx + 9, y + by + 9], fill=(shade, shade, shade))
        comp = Image.fromarray(compose(manifest, outdir), "RGBA")
        comp.thumbnail((cell - 14, cell - 14), Image.LANCZOS)
        sheet.paste(comp, (x + (cell - comp.width) // 2, y + (cell - comp.height) // 2), comp)
    sheet.save(path)
    print("preview ->", path)


def main():
    OUT.mkdir(exist_ok=True)
    items = {}
    for name, spec in SOURCES.items():
        items[name] = split_one(name, spec)
        print(name, "->", sorted(items[name][0]["parts"]))
    (ROOT / "docs").mkdir(exist_ok=True)
    contact_sheet(items, ROOT / "docs" / "parts-preview.png")


if __name__ == "__main__":
    main()
