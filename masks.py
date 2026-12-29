"""局部蒙版：线性渐变 / 径向 / 画笔 / 天空 / 亮度范围。

所有几何参数都用 0~1 的归一化坐标，服务端按实际尺寸生成 0~1 的蒙版。
"""

import base64

import cv2
import numpy as np

from region import sky_mask


def _feather(mask, amount):
    if amount <= 0:
        return mask
    h, w = mask.shape[:2]
    sigma = max(0.5, amount * max(h, w) * 0.5)
    return cv2.GaussianBlur(mask, (0, 0), sigma)


def linear_gradient(w, h, geo):
    """线性渐变：点 A 为 0，点 B 为 1，沿方向插值"""
    x1 = geo.get("x1", 0.5) * w
    y1 = geo.get("y1", 0.0) * h
    x2 = geo.get("x2", 0.5) * w
    y2 = geo.get("y2", 1.0) * h

    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    dx, dy = x2 - x1, y2 - y1
    denom = dx * dx + dy * dy
    if denom < 1e-6:
        return np.ones((h, w), np.float32)
    t = ((xx - x1) * dx + (yy - y1) * dy) / denom
    mask = np.clip(t, 0, 1)
    return _feather(mask, geo.get("feather", 0.08))


def radial(w, h, geo):
    """径向：椭圆内部为 1，边缘羽化"""
    cx = geo.get("cx", 0.5) * w
    cy = geo.get("cy", 0.5) * h
    rx = max(4.0, geo.get("rx", 0.25) * w)
    ry = max(4.0, geo.get("ry", 0.25) * h)

    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    d = np.sqrt(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2)
    mask = np.clip(1.0 - d, 0, 1)
    mask = mask ** 0.8
    return _feather(mask, geo.get("feather", 0.06))


def luminance(w, h, img_bgr, geo):
    """亮度范围：只选中某个亮度区间"""
    lo = geo.get("lo", 0.0)
    hi = geo.get("hi", 1.0)
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    soft = max(0.01, geo.get("softness", 0.08))
    up = np.clip((gray - lo) / soft, 0, 1)
    down = np.clip((hi - gray) / soft, 0, 1)
    return _feather(np.minimum(up, down), geo.get("feather", 0.03))


def sky(w, h, img_bgr, geo):
    mask = sky_mask(img_bgr)
    return _feather(mask, geo.get("feather", 0.05))


def brush(w, h, geo):
    """画笔：客户端传一张小尺寸灰度 PNG，这里放大到原尺寸"""
    data = geo.get("image") or ""
    if "," in data:
        data = data.split(",", 1)[1]
    raw = base64.b64decode(data)
    arr = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_GRAYSCALE)
    if arr is None:
        return np.zeros((h, w), np.float32)
    arr = cv2.resize(arr, (w, h), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255.0
    soft = geo.get("feather", 0.02)
    if soft > 0:
        arr = cv2.GaussianBlur(arr, (0, 0), max(0.5, soft * max(w, h) * 0.5))
    return np.clip(arr, 0, 1)


BUILDERS = {
    "linear": "linear",
    "radial": "radial",
    "luminance": "luminance",
    "sky": "sky",
    "brush": "brush",
}


def build(mask, img_bgr):
    """返回 0~1 的 float32 蒙版"""
    h, w = img_bgr.shape[:2]
    kind = mask.get("type", "linear")
    geo = mask.get("geo") or {}

    if kind == "all":
        m = np.ones((h, w), np.float32)
    elif kind == "linear":
        m = linear_gradient(w, h, geo)
    elif kind == "radial":
        m = radial(w, h, geo)
    elif kind == "smart":
        cut = float(geo.get("cut", .5))
        if geo.get("kind") == "foliage":
            b, g, r = cv2.split(img_bgr)
            m = (g.astype(np.float32) - cv2.max(r, b) - 3) / 35
        else:
            gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255
            m = .5 + (gray-cut) * (5 if geo.get("kind") == "lights" else -5)
        m = np.clip(m, 0, 1)
        m = m*m*(3-2*m)
    elif kind == "luminance":
        m = luminance(w, h, img_bgr, geo)
    elif kind == "sky":
        m = sky(w, h, img_bgr, geo)
    elif kind == "brush":
        m = brush(w, h, geo)
    else:
        m = np.zeros((h, w), np.float32)

    if mask.get("invert"):
        m = 1.0 - m
    return np.clip(m, 0, 1).astype(np.float32)
