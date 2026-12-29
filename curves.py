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
    # Interpolate between knots without reducing the input to an 8-bit index.
    out = img.copy()
    for i in ([2-channel] if channel is not None else range(3)):
        pos = np.clip(img[..., i], 0, 1) * (len(lut)-1)
        lo = np.minimum(pos.astype(np.int32), len(lut)-2)
        out[..., i] = lut[lo] + (lut[lo+1]-lut[lo]) * (pos-lo.astype(np.float32))
    return out
