#!/usr/bin/env python3
"""组装桌宠的待机素材：一张完整的卜卜 + 单独拆出来的眼睛。

按最新需求：叶子和嘴不再拆了（整张图一起呼吸，反而最干净），
只把眼睛拆成「眼白 / 瞳孔」两层，瞳孔就能跟着鼠标转。

输出：assets/idle/{body,eyeL,eyeR,pupilL,pupilR}.png + meta.json + prototype/idle-meta.js
用法：python3 tools/build_idle_rig.py
"""

import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

import make_assets as ma

ROOT = Path(__file__).resolve().parent.parent
PARTS = ROOT / "parts" / "carrot"
OUT = ROOT / "assets" / "idle"
SRC = ROOT / "assets" / "bubu-carrot2.jpg"

CANVAS = (300, 420)
BODY_W = 230
BODY_BOTTOM = 400


def bbox(a, thr=40):
    ys, xs = np.where(a > thr)
    return (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)


def transform():
    """沿用拆件时的那个变换：身体宽 230、底边落在 y=400、水平居中。"""
    meta = json.loads((ROOT / "parts" / "carrot.json").read_text())
    im = Image.open(PARTS / "body_full.png").convert("RGBA")
    a = np.asarray(im)[..., 3]
    bx, by, bx1, by1 = bbox(a)
    ox, oy = meta["parts"]["body"]["origin"]
    orig = (bx + ox, by + oy, bx1 + ox, by1 + oy)
    scale = BODY_W / (orig[2] - orig[0])
    left = (CANVAS[0] - BODY_W) / 2
    return meta, orig, scale, left


def place(im, ox, oy, orig, scale, left):
    w = max(1, round(im.width * scale))
    h = max(1, round(im.height * scale))
    canvas = Image.new("RGBA", CANVAS, (0, 0, 0, 0))
    canvas.alpha_composite(im.resize((w, h), Image.LANCZOS),
                           (round(left + (ox - orig[0]) * scale),
                            round(BODY_BOTTOM - (orig[3] - oy) * scale)))
    return canvas


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    meta, orig, scale, left = transform()

    # 1) 整只卜卜（叶子、嘴都在），贴到统一画布
    cut = ma.cutout(Image.open(SRC), 55)
    body = place(cut, 0, 0, orig, scale, left)
    body_np = np.asarray(body).copy()

    # 2) 眼睛：从拆件里搬过来（同一套变换，所以位置严丝合缝）
    layers = {}
    for part, key in [("eye_white_L", "eyeL"), ("eye_white_R", "eyeR"),
                      ("pupil_L", "pupilL"), ("pupil_R", "pupilR")]:
        im = Image.open(PARTS / f"{part}.png").convert("RGBA")
        ox, oy = meta["parts"][part]["origin"]
        layers[key] = place(im, ox, oy, orig, scale, left)

    # 3) 把身体上的眼睛挖掉补平（反正会被眼白盖住，只要不残留深色边缘）
    hole = np.zeros(body_np.shape[:2], np.uint8)
    for key in ("eyeL", "eyeR"):
        hole |= ((np.asarray(layers[key])[..., 3] > 40).astype(np.uint8) * 255)
    hole = cv2.dilate(hole, np.ones((5, 5), np.uint8))
    body_np[..., :3] = cv2.inpaint(body_np[..., :3].copy(), hole, 7, cv2.INPAINT_TELEA)

    Image.fromarray(body_np, "RGBA").save(OUT / "body.png")
    for key, im in layers.items():
        im.save(OUT / f"{key}.png")

    # 4) 眼睛中心（百分比），前端算视线用
    out = {"canvas": CANVAS, "eyeL": None, "eyeR": None}
    for key in ("eyeL", "eyeR"):
        x0, y0, x1, y1 = bbox(np.asarray(layers[key])[..., 3])
        out[key] = [round((x0 + x1) / 2 / CANVAS[0] * 100, 2),
                    round((y0 + y1) / 2 / CANVAS[1] * 100, 2)]
    (OUT / "meta.json").write_text(json.dumps(out, ensure_ascii=False, indent=2))

    js = ["/* 由 tools/build_idle_rig.py 自动生成，勿手改 */", "window.IDLE_META = {"]
    js += [f'  {k}: [{v[0]}, {v[1]}],' for k, v in (("eyeL", out["eyeL"]), ("eyeR", out["eyeR"]))]
    js.append("};")
    (ROOT / "prototype" / "idle-meta.js").write_text("\n".join(js) + "\n")

    # 旧的拆分件不再使用，清掉免得打包带进去
    for stale in ("leaf1", "leaf2", "leaf3", "leaves_base", "mouth"):
        f = OUT / f"{stale}.png"
        if f.exists():
            f.unlink()
    print("done:", sorted(p.name for p in OUT.glob("*.png")))


if __name__ == "__main__":
    main()
