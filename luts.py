"""3D LUT（.cube）加载与应用。

优化版：把 3D 表摊平成 1D，用整数索引一次取 8 个角点（np.take），
比三维 fancy indexing 快数倍；同时缓存摊平表，避免重复转换。
"""

import os
import sys

import cv2
import numpy as np

if getattr(sys, "frozen", False):
    _BASE = os.path.dirname(os.path.abspath(sys.executable))
else:
    _BASE = os.path.dirname(os.path.abspath(__file__))
LUT_DIR = os.path.join(_BASE, "luts")
os.makedirs(LUT_DIR, exist_ok=True)

_cache = {}


def parse_cube(text):
    size = None
    data = []
    dmin = np.array([0.0, 0.0, 0.0], np.float32)
    dmax = np.array([1.0, 1.0, 1.0], np.float32)

    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        upper = line.upper()
        if upper.startswith("LUT_3D_SIZE"):
            size = int(line.split()[1])
        elif upper.startswith("DOMAIN_MIN"):
            dmin = np.array([float(x) for x in line.split()[1:4]], np.float32)
        elif upper.startswith("DOMAIN_MAX"):
            dmax = np.array([float(x) for x in line.split()[1:4]], np.float32)
        elif upper.startswith("TITLE") or upper.startswith("LUT_1D"):
            continue
        else:
            parts = line.split()
            if len(parts) >= 3:
                try:
                    data.append([float(p) for p in parts[:3]])
                except ValueError:
                    continue

    if size is None or len(data) != size ** 3:
        raise ValueError("LUT 文件格式不对（大小或数据量不匹配）")

    table = np.array(data, np.float32).reshape(size, size, size, 3)
    return table, dmin, dmax


def load_lut(name):
    if name in _cache:
        return _cache[name]

    if name in BUILTIN:
        table = BUILTIN[name]()
        dmin = np.array([0, 0, 0], np.float32)
        dmax = np.array([1, 1, 1], np.float32)
    else:
        path = name if os.path.isabs(name) else os.path.join(LUT_DIR, name)
        with open(path, "r", encoding="utf-8", errors="ignore") as fh:
            table, dmin, dmax = parse_cube(fh.read())

    n = table.shape[0]
    flat = np.ascontiguousarray(table.reshape(-1, 3), dtype=np.float32)
    entry = (flat, n, dmin.astype(np.float32), dmax.astype(np.float32))
    _cache[name] = entry
    return entry


def apply_lut(img_bgr, name, strength=1.0):
    """img_bgr: uint8。strength 0~1

    走整数索引 + 一次三线性插值：先用整数算出低角点下标和权重，
    只在最后一步转浮点，比全程浮点快一倍左右。
    """
    if not name or strength <= 0:
        return img_bgr

    flat, n, dmin, dmax = load_lut(name)
    identity_domain = bool(np.all(dmin == 0) and np.all(dmax == 1))

    bgr = img_bgr
    rgb8 = bgr[..., ::-1].astype(np.int32)

    if identity_domain:
        scaled = rgb8 * (n - 1)
        lo = scaled // 255
        frac = (scaled - lo * 255).astype(np.float32) * (1.0 / 255.0)
    else:
        norm = np.clip((rgb8.astype(np.float32) / 255.0 - dmin) / np.maximum(dmax - dmin, 1e-6), 0, 1)
        coord = norm * (n - 1)
        lo = coord.astype(np.int32)
        frac = coord - lo

    lo = np.minimum(lo, n - 1)
    r0, g0, b0 = lo[..., 0], lo[..., 1], lo[..., 2]
    fr = frac[..., 0][..., None]
    fg = frac[..., 1][..., None]
    fb = frac[..., 2][..., None]

    base = (r0 * n + g0) * n + b0
    sr = n * n
    sg = n

    def take(offset):
        return np.take(flat, base + offset, axis=0, mode="clip")

    c000 = take(0)
    c100 = take(sr)
    c010 = take(sg)
    c110 = take(sr + sg)
    c001 = take(1)
    c101 = take(sr + 1)
    c011 = take(sg + 1)
    c111 = take(sr + sg + 1)

    c00 = c000 + (c100 - c000) * fr
    c10 = c010 + (c110 - c010) * fr
    c01 = c001 + (c101 - c001) * fr
    c11 = c011 + (c111 - c011) * fr

    c0 = c00 + (c10 - c00) * fg
    c1 = c01 + (c11 - c01) * fg

    out_rgb = c0 + (c1 - c0) * fb

    if strength < 1.0:
        orig = rgb8.astype(np.float32) * (1.0 / 255.0)
        out_rgb = orig + (out_rgb - orig) * strength

    out_bgr = np.clip(out_rgb, 0, 1)[..., ::-1] * 255.0
    return out_bgr.astype(np.uint8)


# ---------------- 内置程序化 LUT ----------------
def _build(fn, size=33):
    grid = np.linspace(0, 1, size, dtype=np.float32)
    r, g, b = np.meshgrid(grid, grid, grid, indexing="ij")
    rgb = np.stack([r, g, b], axis=-1)
    return fn(rgb).astype(np.float32)


def _teal_orange(rgb):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    warm = np.clip(lum, 0, 1) ** 1.2
    out_r = np.clip(r + 0.10 * warm - 0.02, 0, 1)
    out_g = np.clip(g + 0.02 * warm, 0, 1)
    out_b = np.clip(b - 0.08 * warm + 0.10 * (1 - lum) * 0.4, 0, 1)
    return np.stack([out_r, out_g, out_b], axis=-1)


def _japan_airy(rgb):
    lift = 0.06
    out = np.clip(rgb * (1 - lift) + lift, 0, 1)
    out[..., 2] = np.clip(out[..., 2] * 1.03, 0, 1)
    out[..., 0] = np.clip(out[..., 0] * 0.98, 0, 1)
    return out


def _film_muted(rgb):
    lum = (0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2])[..., None]
    out = rgb * 0.82 + lum * 0.18
    out = out * 0.94 + 0.03
    return np.clip(out, 0, 1)


BUILTIN = {
    "青橙电影": lambda: _build(_teal_orange),
    "日系通透": lambda: _build(_japan_airy),
    "胶片柔和": lambda: _build(_film_muted),
}
