#!/usr/bin/env python3
"""把两张商品图处理成桌宠可用的素材。

输出（全部 300×420 同一画布、同一「身体大小 / 落地位置」，切换形态时不会跳）：
  assets/bubu-idle.png          胡萝卜卜卜（待机）
  assets/bubu-idle-leaves.png   胡萝卜卜卜的叶子层（只含叶子带，用于单独摇摆）
  assets/bubu-angry.png         蓝色怒卜卜（生气）
  assets/bubu-angry-leaves.png  蓝色卜卜的叶子层
  assets/tray-32.png            托盘图标
用法：python3 tools/make_assets.py
"""

from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"

CANVAS = (300, 420)      # 统一画布
BODY_W = 230             # 身体（圆球）宽度，两种形态一致
BODY_BOTTOM = 400        # 身体底部在画布里的 y（留 20px 地面）

# 手工擦除区（统一画布坐标）：照片里那块甩在身体右下的投影，颜色和本体挨着，
# 单靠颜色分不干净，用一小块多边形抹掉，边缘羽化。
MANUAL_ERASE = {
    "carrot": [],
    "blue": [],
}

# 每张图：身体矩形（x0,y0,x1,y1）+ 叶子带（x0,y0,x1,y1）+ 摇摆支点
SPECS = {
    "carrot": {
        "src": ASSETS / "bubu-carrot2.jpg",
        "body": (80, 370, 807, 1015),
        "pivot": (480, 390),
        "neck": 382,
        "sat": 55,
    },
    "blue": {
        "src": ASSETS / "bubu-blue-source.jpg",
        "body": (158, 285, 636, 715),
        "pivot": (397, 288),
        "neck": 288,
        "sat": 55,
    },
}


def cutout(img: Image.Image, sat_thr: int, dilate: int = 3, feather: float = 0.8) -> Image.Image:
    """抠白底 / 去掉投影。

    思路：只把「饱和彩色或深色」当作主体核心（投影是低饱和的浅灰粉，天然被排除），
    核心膨胀几像素保住边缘抗锯齿，再从外侧 floodfill 补回内部空洞（眼白、嘴）。
    """
    rgb = np.asarray(img.convert("RGB")).astype(np.int16)
    mx, mn = rgb.max(axis=2), rgb.min(axis=2)
    core = ((mx - mn) > sat_thr) | (mx < 120)

    mask = Image.fromarray((core * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(dilate * 2 + 1))
    inv = ImageOps.invert(mask)
    ImageDraw.floodfill(inv, (0, 0), 128)
    holes = np.asarray(inv) == 255
    filled = np.asarray(mask) > 127
    filled |= holes

    m = Image.fromarray((filled * 255).astype(np.uint8))
    m = m.filter(ImageFilter.MinFilter(3))      # 收 1px，去掉白边
    m = m.filter(ImageFilter.GaussianBlur(feather))

    out = img.convert("RGBA")
    out.putalpha(m)
    out = bleed_edge_color(out)                 # 把边缘像素染成身体色，彻底消白边
    return kill_pale_shadow(out)


def bleed_edge_color(rgba: Image.Image, passes: int = 8) -> Image.Image:
    """白底上的抗锯齿边缘像素其实是「身体色 + 白」的混合，缩小后就是一圈白边。

    做法：把不透明区域的颜色一层层往外扩，覆盖半透明边缘，让羽化过渡的是身体色而不是白色。
    """
    a = np.asarray(rgba)
    rgb = a[..., :3].astype(np.float32)
    alpha = a[..., 3].astype(np.float32) / 255.0

    solid = alpha > 0.92
    col = rgb.copy()
    known = solid.copy()

    for _ in range(passes):
        acc = np.zeros_like(col)
        wsum = np.zeros(alpha.shape, dtype=np.float32)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            acc += np.roll(np.where(known[..., None], col, 0), (dy, dx), axis=(0, 1))
            wsum += np.roll(known.astype(np.float32), (dy, dx), axis=(0, 1))
        fill = (~known) & (wsum > 0)
        col[fill] = acc[fill] / wsum[fill][..., None]
        known |= fill

    out = a.copy()
    edge = (alpha > 0.01) & (~solid)
    out[..., :3] = np.where(edge[..., None], np.clip(col, 0, 255).astype(np.uint8), a[..., :3])
    return Image.fromarray(out)


def kill_pale_shadow(out: Image.Image) -> Image.Image:
    """去掉落在白纸上的淡投影。

    淡投影 = 低饱和 + 偏亮，而且「挨着透明边缘」；眼白/叶子高光同样低饱和偏亮，
    但被不透明的主体包住，不挨着透明区域，所以不会误伤。
    """
    a = np.asarray(out).copy()
    hsv = np.asarray(out.convert("RGB").convert("HSV")).astype(np.int16)
    sat, val = hsv[..., 1], hsv[..., 2]
    # 投影在照片里是「低饱和的粉灰」，主体橙色 / 蓝色饱和度都在 150 以上
    pale = (sat < 55) & (val > 145) & (a[..., 3] > 8)

    h, w = pale.shape
    seen = np.zeros_like(pale)
    touch = np.zeros_like(pale)      # 每个淡色像素是否挨着透明区域
    transparent = a[..., 3] < 20

    for y in range(h):
        for x in range(w):
            if not pale[y, x] or seen[y, x]:
                continue
            stack = [(y, x)]
            seen[y, x] = True
            comp = []
            edge = False
            while stack:
                cy, cx = stack.pop()
                comp.append((cy, cx))
                for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                    if 0 <= ny < h and 0 <= nx < w:
                        if transparent[ny, nx]:
                            edge = True
                        elif pale[ny, nx] and not seen[ny, nx]:
                            seen[ny, nx] = True
                            stack.append((ny, nx))
            if edge and len(comp) > 120:
                for cy, cx in comp:
                    touch[cy, cx] = True

    a[..., 3] = np.where(touch, 0, a[..., 3])
    return Image.fromarray(a)


def compose(cut: Image.Image, body: tuple, pivot) -> tuple:
    """按「身体宽度 = BODY_W、身体底边 = BODY_BOTTOM、水平居中」贴到统一画布。"""
    x0, y0, x1, y1 = body
    scale = BODY_W / (x1 - x0)
    cx = (x0 + x1) / 2
    dx = CANVAS[0] / 2 - cx * scale
    dy = BODY_BOTTOM - y1 * scale

    scaled = cut.resize((round(cut.width * scale), round(cut.height * scale)), Image.LANCZOS)
    canvas = Image.new("RGBA", CANVAS, (0, 0, 0, 0))
    canvas.alpha_composite(scaled, (round(dx), round(dy)))
    return canvas, scale, dx, dy


def split_leaves(cut: Image.Image, kind: str, neck_y: int):
    """把「叶子」和「身体」彻底分开。

    叶子和身体有重叠，直接切会留缝。做法：叶子像素从身体上整块挖掉，
    再用周围身体颜色扩散填充（叶子上方本来就没有身体，只补脖子以下），
    这样叶子单独旋转时不会漏出底下的旧叶子。
    """
    a = np.asarray(cut).copy()
    rgb = a[..., :3].astype(np.int16)
    alpha = a[..., 3]
    hsv = np.asarray(cut.convert("RGB").convert("HSV")).astype(np.int16)
    H, S = hsv[..., 0], hsv[..., 1]

    if kind == "carrot":
        leaf = (H > 40) & (H < 120) & (S > 60)
    else:
        leaf = (rgb.max(axis=2) < 150) & (rgb[..., 2] > rgb[..., 0] + 10)

    rows = np.arange(a.shape[0])[:, None]
    leaf = leaf & (rows < neck_y + 110)
    mask = np.asarray(
        Image.fromarray((leaf * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(9))
    ) > 127

    leaf_soft = Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.6))

    leaves = a.copy()
    leaves[..., 3] = (alpha * (np.asarray(leaf_soft) / 255.0)).astype(np.uint8)

    hole = mask & (rows > neck_y - 32)
    known = (~hole) & (alpha > 0)

    cur = np.where(known[..., None], rgb, 0).astype(np.float32)
    wsum = known.astype(np.float32)
    for _ in range(400):
        unfilled = hole & (wsum == 0)
        if not unfilled.any():
            break
        c = (np.roll(cur, 1, 0) + np.roll(cur, -1, 0) + np.roll(cur, 1, 1) + np.roll(cur, -1, 1))
        w = (np.roll(wsum, 1, 0) + np.roll(wsum, -1, 0) + np.roll(wsum, 1, 1) + np.roll(wsum, -1, 1))
        ok = (w > 0) & unfilled
        cur[ok] = c[ok] / w[ok][..., None]
        wsum[ok] = 1.0

    body = a.copy()
    body[..., :3] = np.clip(cur, 0, 255).astype(np.uint8)
    return Image.fromarray(body), Image.fromarray(leaves)


def erase_manual(img: Image.Image, polys) -> Image.Image:
    if not polys:
        return img
    m = Image.new("L", img.size, 255)
    d = ImageDraw.Draw(m)
    for poly in polys:
        d.polygon(poly, fill=0)
    m = m.filter(ImageFilter.GaussianBlur(2.5))
    out = img.copy()
    alpha = Image.fromarray((np.asarray(out)[..., 3].astype(np.float32) * (np.asarray(m) / 255.0)).astype(np.uint8))
    out.putalpha(alpha)
    return out


def main():
    meta = {}
    for name, spec in SPECS.items():
        cut = cutout(Image.open(spec["src"]), spec["sat"])
        body_src, leaves_src = split_leaves(cut, name, spec["neck"])

        stem = "idle" if name == "carrot" else "angry"
        body_img, scale, dx, dy = compose(body_src, spec["body"], spec["pivot"])
        body_img = erase_manual(body_img, MANUAL_ERASE[name])
        body_img.save(ASSETS / f"bubu-{stem}.png")

        leaves_img = compose(leaves_src, spec["body"], spec["pivot"])[0]
        leaves_img.save(ASSETS / f"bubu-{stem}-leaves.png")

        px, py = spec["pivot"]
        meta[name] = {"pivot": (round(px * scale + dx), round(py * scale + dy))}

    icon = Image.open(ASSETS / "bubu-idle.png").convert("RGBA")
    icon = icon.crop(icon.getbbox())
    icon.thumbnail((30, 30), Image.LANCZOS)
    tray = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
    tray.paste(icon, ((32 - icon.width) // 2, (32 - icon.height) // 2), icon)
    tray.save(ASSETS / "tray-32.png")

    # 把叶子摇摆支点写给前端（画布百分比），换素材不用手改 CSS
    js = ["/* 由 tools/make_assets.py 自动生成，勿手改 */", "window.ASSET_META = {"]
    for name, m in meta.items():
        stem = "idle" if name == "carrot" else "angry"
        px, py = m["pivot"]
        js.append(f'  {stem}: {{ leafX: {px / CANVAS[0] * 100:.2f}, leafY: {py / CANVAS[1] * 100:.2f} }},')
    js.append("};")
    (ROOT / "prototype" / "asset-meta.js").write_text("\n".join(js) + "\n")
    print("pivot:", meta)


if __name__ == "__main__":
    main()
