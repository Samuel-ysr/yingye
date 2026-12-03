"""生成应用图标：深色圆角底 + 色相环 + 影调曲线。"""

import colorsys
import os

from PIL import Image, ImageDraw, ImageFilter

SIZE = 1024
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "icon")


def rounded_mask(size, radius):
    m = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return m


def vertical_gradient(size, top, bottom):
    img = Image.new("RGB", (1, size))
    for y in range(size):
        t = y / (size - 1)
        img.putpixel((0, y), tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    return img.resize((size, size), Image.BILINEAR)


def main():
    os.makedirs(OUT, exist_ok=True)

    base = vertical_gradient(SIZE, (26, 27, 32), (42, 44, 54)).convert("RGBA")

    # 顶部柔光
    glow = Image.new("L", (SIZE, SIZE), 0)
    gd = ImageDraw.Draw(glow)
    gd.ellipse([-SIZE * 0.25, -SIZE * 0.55, SIZE * 1.25, SIZE * 0.55], fill=46)
    glow = glow.filter(ImageFilter.GaussianBlur(90))
    base = Image.composite(Image.new("RGBA", (SIZE, SIZE), (120, 150, 255, 255)), base, glow.point(lambda v: v))

    layer = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)

    # 色相环
    cx, cy, r, w = SIZE * 0.5, SIZE * 0.46, SIZE * 0.30, SIZE * 0.062
    steps = 720
    for i in range(steps):
        a0 = i * 360 / steps
        a1 = a0 + 360 / steps / 2 + 0.35
        hue = (i / steps) % 1.0
        rr, gg, bb = colorsys.hsv_to_rgb(hue, 0.72, 1.0)
        color = (int(rr * 255), int(gg * 255), int(bb * 255), 235)
        box = [cx - r, cy - r, cx + r, cy + r]
        d.arc(box, a0, a1, fill=color, width=int(w))

    # 环外柔光
    halo = layer.filter(ImageFilter.GaussianBlur(30))
    halo.putalpha(halo.split()[3].point(lambda v: int(v * 0.55)))
    layer = Image.alpha_composite(halo, layer)

    # 影调曲线（S 形）
    import math
    pts = []
    for i in range(121):
        t = i / 120
        x = cx - r * 0.62 + t * r * 1.24
        # 经典 S 曲线：两端平缓、中间陡
        y_norm = (1 - math.cos(math.pi * t)) / 2
        y = cy + r * 0.62 - y_norm * r * 1.24
        pts.append((x, y))

    # 2 倍超采样画曲线，避免锯齿和台阶
    SS = 2
    cmask = Image.new("L", (SIZE * SS, SIZE * SS), 0)
    cmd = ImageDraw.Draw(cmask)
    radius = SIZE * SS * 0.013
    for x, y in pts:
        cmd.ellipse([x * SS - radius, y * SS - radius, x * SS + radius, y * SS + radius], fill=255)
    cmask = cmask.resize((SIZE, SIZE), Image.LANCZOS)
    cmask = cmask.filter(ImageFilter.GaussianBlur(0.8))

    curve = Image.new("RGBA", (SIZE, SIZE), (255, 255, 255, 0))
    curve.putalpha(cmask)

    shadow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    shadow.putalpha(cmask.filter(ImageFilter.GaussianBlur(SIZE * 0.018)).point(lambda v: int(v * 0.5)))

    layer = Image.alpha_composite(layer, shadow)
    layer = Image.alpha_composite(layer, curve)

    # 曲线中点：白色小圆环
    mid = pts[len(pts) // 2]
    rr = SIZE * 0.030
    ring = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    rd = ImageDraw.Draw(ring)
    rd.ellipse([mid[0] - rr, mid[1] - rr, mid[0] + rr, mid[1] + rr],
               fill=(20, 22, 28, 255), outline=(255, 255, 255, 255), width=int(SIZE * 0.011))
    layer = Image.alpha_composite(layer, ring)

    img = Image.alpha_composite(base, layer)

    # 细边框
    border = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    bd = ImageDraw.Draw(border)
    bd.rounded_rectangle([2, 2, SIZE - 3, SIZE - 3], radius=int(SIZE * 0.21),
                         outline=(255, 255, 255, 26), width=4)
    img = Image.alpha_composite(img, border)

    img.putalpha(rounded_mask(SIZE, int(SIZE * 0.21)))
    img.save(os.path.join(OUT, "icon.png"))

    # 生成 ico（多尺寸）
    sizes = [(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)]
    img.save(os.path.join(OUT, "icon.ico"), sizes=sizes)
    print("icon.png / icon.ico 已生成")


if __name__ == "__main__":
    main()
