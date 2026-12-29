"""人像处理：磨皮、瘦脸、放大眼睛、缩鼻。

人脸关键点用 OpenCV 的 YuNet 模型（models/face_detection_yunet.onnx）：
5 个关键点 = 左右眼、鼻尖、左右嘴角。模型缺失时退回肤色区块估算。
"""

import os

import cv2
import numpy as np

import sys

if getattr(sys, "frozen", False):
    BASE = getattr(sys, "_MEIPASS", os.path.dirname(sys.executable))
else:
    BASE = os.path.dirname(os.path.abspath(__file__))
MODEL_PATH = os.path.join(BASE, "models", "face_detection_yunet.onnx")

_DETECTOR = None


def _detector():
    global _DETECTOR
    if _DETECTOR is None and os.path.exists(MODEL_PATH):
        try:
            _DETECTOR = cv2.FaceDetectorYN.create(MODEL_PATH, "", (320, 320), 0.6, 0.3, 5000)
        except Exception:
            _DETECTOR = None
    return _DETECTOR


def _skin_mask_u8(img_bgr):
    ycrcb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2YCrCb)
    cr = ycrcb[..., 1].astype(np.int16)
    cb = ycrcb[..., 2].astype(np.int16)
    m = ((cr > 132) & (cr < 180) & (cb > 72) & (cb < 132)).astype(np.uint8) * 255
    m = cv2.medianBlur(m, 5)
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    return m


def detect_face(img_bgr):
    """返回 dict(box, eyes, nose, mouth)；找不到人脸返回 None。"""
    h, w = img_bgr.shape[:2]
    det = _detector()
    if det is not None:
        try:
            scale = min(1.0, 720.0 / max(h, w))
            small = cv2.resize(img_bgr, None, fx=scale, fy=scale) if scale < 1 else img_bgr
            det.setInputSize((small.shape[1], small.shape[0]))
            _, faces = det.detect(small)
            if faces is not None and len(faces):
                f = max(faces, key=lambda r: float(r[2]) * float(r[3]))
                inv = 1.0 / scale
                x, y, bw, bh = [float(v) * inv for v in f[:4]]
                pts = [float(v) * inv for v in f[4:14]]
                return {
                    "box": (x, y, bw, bh),
                    "eyes": [(pts[0], pts[1]), (pts[2], pts[3])],
                    "nose": (pts[4], pts[5]),
                    "mouth": [(pts[6], pts[7]), (pts[8], pts[9])],
                    "source": "yunet",
                }
        except Exception:
            pass

    # 兜底：肤色区块
    try:
        scale = min(1.0, 400.0 / max(h, w))
        small = cv2.resize(img_bgr, None, fx=scale, fy=scale) if scale < 1 else img_bgr
        mask = _skin_mask_u8(small)
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        total = small.shape[0] * small.shape[1]
        best, score = None, 0.0
        for c in contours:
            x, y, cw, ch = cv2.boundingRect(c)
            area = cw * ch
            if area < total * 0.02 or area > total * 0.6:
                continue
            aspect = cw / max(ch, 1)
            if aspect < 0.5 or aspect > 1.8:
                continue
            s = area * (1.2 - abs(y / small.shape[0] - 0.28))
            if s > score:
                score, best = s, (x, y, cw, ch)
        inv = 1.0 / scale
        if best is None:
            bw = int(w * 0.40)
            return {"box": (w * 0.30, h * 0.18, bw, bw * 1.25), "source": "guess"}
        x, y, cw, ch = [v * inv for v in best]
        return {
            "box": (x, y, cw, ch),
            "eyes": [(x + cw * 0.32, y + ch * 0.42), (x + cw * 0.68, y + ch * 0.42)],
            "nose": (x + cw * 0.5, y + ch * 0.60),
            "mouth": [(x + cw * 0.38, y + ch * 0.78), (x + cw * 0.62, y + ch * 0.78)],
            "source": "skin",
        }
    except Exception:
        return None


def apply_smooth(img, amount):
    """磨皮：只在肤色区做保边平滑。"""
    if amount <= 0.5:
        return img
    k = float(np.clip(amount / 100.0, 0, 1))
    try:
        u8 = (np.clip(img, 0, 1) * 255).astype(np.uint8)
        soft = cv2.bilateralFilter(img.astype(np.float32, copy=False), 9, 40/255, 22)
        mask = cv2.GaussianBlur(_skin_mask_u8(u8).astype(np.float32) / 255.0, (0, 0), 6)[..., None]
        out = img * (1 - mask * k * 0.9) + soft * (mask * k * 0.9)
        return np.clip(out, 0, 1)
    except Exception:
        return img


def _remap_xy(img, map_x, map_y):
    return cv2.remap(img, map_x, map_y, interpolation=cv2.INTER_LINEAR,
                     borderMode=cv2.BORDER_REFLECT)


def _grid(h, w):
    xs = np.arange(w, dtype=np.float32)[None, :]
    ys = np.arange(h, dtype=np.float32)[:, None]
    return xs, ys


def _face_mask(h, w, face, feather=40):
    """脸部椭圆软遮罩，避免把背景也一起拉扯。"""
    x, y, bw, bh = face["box"]
    cx, cy = x + bw / 2.0, y + bh * 0.52
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    nx = (xs - cx) / max(bw * 0.62, 1.0)
    ny = (ys - cy) / max(bh * 0.66, 1.0)
    d = np.sqrt(nx * nx + ny * ny)
    mask = np.clip((1.05 - d) / 0.35, 0, 1)
    mask = cv2.GaussianBlur(mask, (0, 0), feather / 4.0)
    return mask


def apply_slim(img, amount, face):
    """瘦脸：下半脸按比例向中线收，收缩量随脸部遮罩淡出。"""
    if amount <= 0.5 or not face:
        return img
    h, w = img.shape[:2]
    x, y, bw, bh = face["box"]
    eyes = face.get("eyes") or []
    cx = (eyes[0][0] + eyes[1][0]) / 2.0 if len(eyes) == 2 else x + bw / 2.0

    strength = float(np.clip(amount / 100.0, 0, 1)) * 0.13
    xs, ys = _grid(h, w)
    ny = (ys - y) / max(bh, 1.0)

    weight_y = np.clip((ny - 0.35) / 0.5, 0, 1) * np.clip((1.2 - ny) / 0.35, 0, 1)
    mask = _face_mask(h, w, face)

    factor = 1.0 - strength * weight_y * mask
    map_x = (cx + (xs - cx) * factor).astype(np.float32) * np.ones((h, 1), np.float32)
    map_y = ys * np.ones((1, w), np.float32)
    try:
        return np.clip(_remap_xy(img, map_x, map_y), 0, 1)
    except Exception:
        return img


def _radial(img, centers, radius, k):
    h, w = img.shape[:2]
    xs, ys = _grid(h, w)
    map_x = np.repeat(xs, h, axis=0).copy()
    map_y = np.repeat(ys, w, axis=1).copy()
    for cx, cy in centers:
        dx = map_x - cx
        dy = map_y - cy
        d = np.sqrt(dx * dx + dy * dy)
        t = np.clip(1.0 - d / max(radius, 1.0), 0, 1)
        s = 1.0 - k * (t ** 2)
        map_x = cx + dx * s
        map_y = cy + dy * s
    try:
        return np.clip(_remap_xy(img, map_x, map_y), 0, 1)
    except Exception:
        return img


def apply_eyes(img, amount, face):
    """放大眼睛：按关键点定位双眼。"""
    if amount <= 0.5 or not face or len(face.get("eyes") or []) != 2:
        return img
    x, y, bw, bh = face["box"]
    k = float(np.clip(amount / 100.0, 0, 1)) * 0.26
    radius = max(bw * 0.13, 8.0)
    return _radial(img, face["eyes"], radius, k)


def apply_nose(img, amount, face):
    """缩鼻：鼻尖周围横向按比例收窄。"""
    if amount <= 0.5 or not face or not face.get("nose"):
        return img
    h, w = img.shape[:2]
    x, y, bw, bh = face["box"]
    k = float(np.clip(amount / 100.0, 0, 1)) * 0.12
    nx_, ny_ = face["nose"]
    radius = max(bw * 0.13, 8.0)

    xs, ys = _grid(h, w)
    dx = xs - nx_
    dy = ys - ny_
    d = np.sqrt(dx * dx + dy * dy)
    t = np.clip(1.0 - d / radius, 0, 1) ** 1.6

    map_x = (nx_ + dx * (1.0 - k * t)).astype(np.float32) * np.ones((h, 1), np.float32)
    map_y = ys * np.ones((1, w), np.float32)
    try:
        return np.clip(_remap_xy(img, map_x, map_y), 0, 1)
    except Exception:
        return img


def apply_all(img, params):
    """按参数应用到人像层。没有处理项时原样返回。"""
    smooth = float(params.get("face_smooth", 0) or 0)
    slim = float(params.get("face_slim", 0) or 0)
    eyes = float(params.get("face_eyes", 0) or 0)
    nose = float(params.get("face_nose", 0) or 0)
    if max(smooth, slim, eyes, nose) < 0.5:
        return img

    face = None
    if max(slim, eyes, nose) >= 0.5:
        try:
            u8 = (np.clip(img, 0, 1) * 255).astype(np.uint8)
            face = detect_face(u8)
        except Exception:
            face = None

    out = img
    if smooth >= 0.5:
        out = apply_smooth(out, smooth)
    if slim >= 0.5:
        out = apply_slim(out, slim, face)
    if eyes >= 0.5:
        out = apply_eyes(out, eyes, face)
    if nose >= 0.5:
        out = apply_nose(out, nose, face)
    return out
