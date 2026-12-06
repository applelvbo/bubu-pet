#!/usr/bin/env python3
"""生成 1024×1024 应用图标 build/icon.png（electron-builder 会自己转 icns/ico）。
正式版请把手绘的 1024 图标直接覆盖 build/icon.png 即可。"""
from pathlib import Path
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SIZE, PAD = 1024, 0.10

def main():
    pet = Image.open(ROOT / "assets" / "bubu-idle.png").convert("RGBA")
    inner = int(SIZE * (1 - PAD * 2))
    scale = min(inner / pet.width, inner / pet.height)
    pet = pet.resize((round(pet.width * scale), round(pet.height * scale)), Image.LANCZOS)
    pet = pet.filter(ImageFilter.UnsharpMask(radius=3, percent=60, threshold=2))
    canvas = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    canvas.paste(pet, ((SIZE - pet.width) // 2, (SIZE - pet.height) // 2), pet)
    out = ROOT / "build" / "icon.png"
    canvas.save(out)
    print("icon ->", out, canvas.size)

if __name__ == "__main__":
    main()
