"""曲线（Tone Curve）：用控制点生成平滑查找表，再做通道映射。

控制点是 [输入, 输出]，都是 0~1，按输入升序。
曲线用单调三次插值（Fritsch–Carlson），不会过冲、不会出现反折。
"""

import cv2
import numpy as np


def _monotone_curve(xs, ys, n=1024):
    """返回长度为 n 的查找表（0..1 -> 0..1）"""
    xs = np.asarray(xs, np.float64)
    ys = np.asarray(ys, np.float64)

    # 去重、保证严格递增
    order = np.argsort(xs)
    xs, ys = xs[order], ys[order]
    keep_x, keep_y = [xs[0]], [ys[0]]
    for x, y in zip(xs[1:], ys[1:]):
        if x - keep_x[-1] < 1e-4:
            keep_x[-1] = x
            keep_y[-1] = y
        else:
            keep_x.append(x)
            keep_y.append(y)
    xs = np.array(keep_x)
    ys = np.array(keep_y)

    if len(xs) == 2:
        lut = np.interp(np.linspace(0, 1, n), xs, ys)
        return np.clip(lut, 0, 1)

    h = np.diff(xs)
    delta = np.diff(ys) / np.maximum(h, 1e-9)

    # Fritsch–Carlson 斜率
    m = np.zeros_like(ys)
    m[1:-1] = (delta[:-1] + delta[1:]) / 2.0
    m[0] = delta[0]
    m[-1] = delta[-1]
    for i in range(len(delta)):
        if abs(delta[i]) < 1e-9:
            m[i] = m[i + 1] = 0.0
        else:
            a = m[i] / delta[i]
            b = m[i + 1] / delta[i]
            s = a * a + b * b
            if s > 9:
                t = 3.0 / np.sqrt(s)
                m[i] = t * a * delta[i]
                m[i + 1] = t * b * delta[i]

    grid = np.linspace(0, 1, n)
    out = np.zeros(n)
    for i in range(len(xs) - 1):
        lo, hi = xs[i], xs[i + 1]
        hi_span = hi - lo
        sel = (grid >= lo) & (grid <= hi)
        if not np.any(sel):
            continue
        t = (grid[sel] - lo) / (hi - lo)
        h00 = 2 * t ** 3 - 3 * t ** 2 + 1
        h10 = t ** 3 - 2 * t ** 2 + t
        h01 = -2 * t ** 3 + 3 * t ** 2
        h11 = t ** 3 - t ** 2
        out[sel] = (h00 * ys[i] + h10 * hi_span * m[i] +
                    h01 * ys[i + 1] + h11 * hi_span * m[i + 1])
    return np.clip(out, 0, 1)


def apply_curve(img, points, channel=None):
    """img: float32 0..1 BGR。channel: None=RGB 复合, 0/1/2=RGB 单通道"""
    if not points or len(points) < 2:
        return img

    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    lut = _monotone_curve(xs, ys, n=1024).astype(np.float32)
    slope = np.gradient(lut).astype(np.float32)

    # 平缓曲线走快路径：直接 8bit 查表，十几毫秒
    if float(np.max(slope)) <= 1.15:
        grid1024 = np.linspace(0.0, 1.0, 1024, dtype=np.float32)
        lut8 = np.clip(np.interp(np.linspace(0, 1, 256, dtype=np.float32), grid1024, lut) * 255.0,
                       0, 255).astype(np.uint8)
        u8 = np.clip(img * 255.0, 0, 255).astype(np.uint8)
        idxs = [2 - channel] if channel is not None else [0, 1, 2]
        out8 = u8.copy()
        for i in idxs:
            out8[..., i] = np.take(lut8, u8[..., i])
        return out8.astype(np.float32) / 255.0

    # 陡峭曲线：低分辨率估噪声强度，再放大
    h, w = img.shape[:2]
    scale = 0.25 if max(h, w) > 900 else 1.0
    if scale < 1.0:
        small = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    else:
        small = img
    gray = (0.114 * small[..., 0] + 0.587 * small[..., 1] + 0.299 * small[..., 2]).astype(np.float32)
    mean = cv2.blur(gray, (7, 7))
    sq = cv2.blur(gray * gray, (7, 7))
    std = np.sqrt(np.maximum(sq - mean * mean, 0))
    if scale < 1.0:
        std = cv2.resize(std, (w, h), interpolation=cv2.INTER_LINEAR)

    def map_channel(vals):
        v = np.clip(vals, 0, 1)
        pos = v * 1023.0
        i0 = pos.astype(np.int32)
        np.clip(i0, 0, 1022, out=i0)
        f = pos - i0
        i1 = i0 + 1
        mapped = lut[i0] * (1.0 - f) + lut[i1] * f
        sl = slope[i0] * (1.0 - f) + slope[i1] * f
        wgt = 1.0 / (1.0 + 7.0 * std * np.clip(sl - 1.0, 0, 3))
        return v + (mapped - v) * wgt

    if channel is None:
        out = np.empty_like(img)
        for i in range(3):
            out[..., i] = map_channel(img[..., i])
        return out.astype(np.float32)

    out = img.copy()
    idx = 2 - channel
    out[..., idx] = map_channel(out[..., idx])
    return out.astype(np.float32)
