"""风景调色：天空选区工具（只调天空/只调地面）"""

import cv2
import numpy as np


def sky_mask(img_bgr, softness=15):
    """基于颜色 + 位置估一个天空蒙版（0~1）。

    天空通常：上半部分、偏蓝/偏亮、饱和度不高。
    """
    h, w = img_bgr.shape[:2]
    hsv = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2HSV)
    hue, sat, val = hsv[..., 0].astype(np.float32), hsv[..., 1].astype(np.float32), hsv[..., 2].astype(np.float32)

    # 蓝色扩散：0~30（红）到 200~220 之间的蓝青区域
    blue = ((hue > 85) & (hue < 135)).astype(np.float32)

    # 亮度高、饱和低也算（阴天/白云）
    bright = ((val > 140) & (sat < 60)).astype(np.float32)

    # 越靠上权重越大
    yy = np.linspace(0, 1, h, dtype=np.float32)[:, None]
    height_w = np.clip(1.2 - yy * 1.6, 0, 1)

    mask = np.clip(blue * 0.75 + bright * 0.5, 0, 1) * height_w

    k = max(3, int(min(h, w) * 0.01) | 1)
    mask = cv2.GaussianBlur(mask, (0, 0), softness)
    return np.clip(mask, 0, 1)


def apply_region(original, graded, mask):
    """只把 graded 的结果按 mask 贴回 original"""
    m = np.clip(mask, 0, 1)[..., None]
    return (original * (1 - m) + graded * m).astype(np.uint8)
