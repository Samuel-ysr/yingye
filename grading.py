"""风景调色引擎：纯像素运算，毫秒级，可移植（同一套公式能翻译成 GLSL）。

参数命名对齐 Lightroom：曝光/对比/高光/阴影/白色/黑色/色温/色调/自然饱和度/饱和度/
清晰度/去雾/暗角/颗粒/锐化 + HSL 分色（8 个色相）+ 分离色调。
"""

import colorsys

import cv2
import numpy as np

# 8 个色相中心（OpenCV HSV 的 H: 0~179）
HUES = {
    "red": 0, "orange": 15, "yellow": 30, "green": 60,
    "aqua": 90, "blue": 120, "purple": 150, "magenta": 165,
}

DEFAULTS = {
    "exposure": 0.0,      # -2 ~ +2 EV
    "contrast": 0.0,      # -100 ~ 100
    "highlights": 0.0,    # -100 ~ 100
    "shadows": 0.0,       # -100 ~ 100
    "whites": 0.0,
    "blacks": 0.0,
    "temp": 0.0,          # -100 冷 ~ +100 暖
    "tint": 0.0,          # -100 绿 ~ +100 品红
    "vibrance": 0.0,
    "saturation": 0.0,
    "clarity": 0.0,
    "dehaze": 0.0,
    "vignette": 0.0,
    "grain": 0.0,
    "chromaNR": 0., "edgeBoost": 0., "lensLight": 0., "fadeFilm": 0.,
    "sharpness": 0.0,
    "denoise": 0.0,   # 提亮时的降噪强度
    "split_teal": 0.0,
    "grade_shadow_hue": 220.0,   # 0~360
    "grade_shadow_sat": 0.0,     # 0~100
    "grade_mid_hue": 40.0,
    "grade_mid_sat": 0.0,
    "grade_high_hue": 45.0,
    "grade_high_sat": 0.0,
    "grade_balance": 0.0,
    "split_magenta": 0.0,
    "split_orange": 0.0,

    "hue_shift": 0.0,     # 全局色相偏移

    # 人像（AI 触发）
    "face_smooth": 0.0,   # 磨皮 0~100
    "face_slim": 0.0,     # 瘦脸 0~100
    "face_eyes": 0.0,     # 放大眼睛 0~100
    "face_nose": 0.0,     # 缩鼻 0~100
}

for key in HUES:
    DEFAULTS[f"{key}_hue"] = 0.0
    DEFAULTS[f"{key}_sat"] = 0.0
    DEFAULTS[f"{key}_lum"] = 0.0



def apply_denoise(img, strength):
    """亮度保边降噪 + 色度平滑（夜景的彩色噪点靠这一步压掉）"""
    if strength <= 0:
        return img
    k = min(1.0, strength / 100.0)
    ycc = cv2.cvtColor(np.clip(img, 0, 1).astype(np.float32, copy=False), cv2.COLOR_BGR2YCrCb)

    y = ycc[..., 0]
    sig = 8 + 30 * k
    y2 = cv2.bilateralFilter(y, d=5, sigmaColor=sig / 255.0, sigmaSpace=5)
    if k < 1.0:
        y2 = cv2.addWeighted(y, 1 - k, y2, k, 0)
    ycc[..., 0] = y2

    # 色度：直接用较大半径的模糊，人眼对色度噪声更敏感、对色度细节不敏感
    cr, cb = ycc[..., 1], ycc[..., 2]
    radius = max(3, int(3 + 9 * k)) | 1
    ycc[..., 1] = cv2.GaussianBlur(cr, (radius, radius), 0)
    ycc[..., 2] = cv2.GaussianBlur(cb, (radius, radius), 0)

    out = cv2.cvtColor(ycc, cv2.COLOR_YCrCb2BGR)
    return out


def _local_std(img, use_gpu=False):
    if use_gpu and img.shape[0]*img.shape[1] >= 512*512:
        try:
            if cv2.ocl.useOpenCL():
                gray = cv2.cvtColor(cv2.UMat(img), cv2.COLOR_BGR2GRAY)
                mean = cv2.blur(gray, (7, 7))
                var = cv2.subtract(cv2.blur(cv2.multiply(gray, gray), (7, 7)),
                                   cv2.multiply(mean, mean))
                return cv2.sqrt(cv2.max(var, 0.)).get()
        except (cv2.error, AttributeError):
            pass  # The CPU uses the same variance formula.

    y = cv2.cvtColor(np.clip(img, 0, 1).astype(np.float32, copy=False), cv2.COLOR_BGR2GRAY).astype(np.float32)
    mean = cv2.blur(y, (7, 7))
    sq = cv2.blur(y * y, (7, 7))
    var = np.maximum(sq - mean * mean, 0)
    return np.sqrt(var)


def apply_exposure_linear(img, ev):
    """纯线性光曝光：每 1 EV = 光量翻倍，亮度按比例等比变化。

    只在最亮处加一个柔性肩部（soft shoulder），避免高光直接切平；
    不再按噪声强度打折，所以滑杆手感是均匀线性的。
    """
    if abs(ev) < 1e-4:
        return img

    x = np.clip(img, 0, 1).astype(np.float32)
    lin = np.power(x, 2.2) * (2.0 ** ev)

    # 高光柔性肩部：0.7 以上渐进压缩到 1，不硬切
    knee = 0.7
    over = lin > knee
    if np.any(over):
        head = lin[over] - knee
        lin[over] = knee + (1.0 - knee) * (1.0 - np.exp(-head / (1.0 - knee)))

    out = np.power(np.clip(lin, 0, 1), 1 / 2.2)
    return np.clip(out, 0, 1)


def _lum(img):
    return cv2.cvtColor(img, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0


def apply_exposure(img, ev):
    """软提亮：越亮的像素提得越少，避免天空直接过曝成白片"""
    if abs(ev) < 1e-4:
        return img
    if ev > 0:
        return 1.0 - (1.0 - np.clip(img, 0, 1)) / (1.0 + ev * 1.6)
    return np.clip(img * (1.0 + ev * 0.8), 0, 1)


def _luma_lin(lin):
    return 0.2126 * lin[..., 2] + 0.7152 * lin[..., 1] + 0.0722 * lin[..., 0]


def apply_tone_linear(lin, contrast, highlights, shadows, whites, blacks, noise_gain=None, global_pivot=None):
    """高光/阴影/白色/黑色/对比，全部在线性光里做，和相机暗房一致。"""
    out = lin.astype(np.float32)
    L = _luma_lin(out)

    # 阴影：只抬暗部（噪声区抬得少）
    if abs(shadows) > 1e-4:
        mask = 1.0 / (1.0 + (L / 0.06) ** 2)          # 暗部权重
        k = shadows / 100.0
        gain = np.clip(1.0 + k * 0.95 * mask, 0.2, 3.0)
        if noise_gain is not None and k > 0:
            gain = 1.0 + (gain - 1.0) * noise_gain
        out = out * gain[..., None]

    # 高光：压回或提亮
    if abs(highlights) > 1e-4:
        mask = np.clip((L - 0.25) / 0.75, 0, 1) ** 1.2
        k = highlights / 100.0
        gain = np.clip(1.0 + k * 0.5 * mask, 0.2, 3.0)
        out = out * gain[..., None]

    # 白色：推最亮部
    if abs(whites) > 1e-4:
        mask = np.clip((L - 0.5) / 0.5, 0, 1) ** 2
        out = out * (1.0 + (whites / 100.0) * 0.35 * mask)[..., None]

    # 黑色：只动最暗部；抬黑时同样按噪声强度限幅，否则暗部噪点会炸
    if abs(blacks) > 1e-4:
        mask = np.clip((0.3 - L) / 0.3, 0, 1) ** 2
        k = blacks / 100.0
        if k > 0:
            lift = k * 0.05 * mask
            if noise_gain is not None:
                lift = lift * noise_gain
            out = out + lift[..., None]
        else:
            out = out * (1.0 + k * 0.6 * mask)[..., None]

    # 对比：对数域绕中灰 0.18 旋转，最接近 Lightroom 的观感
    if abs(contrast) > 1e-4:
        k = contrast / 100.0
        # 绕画面自身的中间调旋转，暗图不会被越加对比越黑
        pivot = global_pivot if global_pivot is not None else float(np.median(L))
        pivot = max(0.04, min(0.5, pivot))
        eps = 1e-4
        log_img = np.log(np.clip(out, eps, None) / pivot)
        log_img = log_img * (1.0 + k * 0.6)
        out = np.exp(log_img) * pivot

    return np.clip(out, 0, 1e4)


def apply_white_balance(img, temp, tint):
    if abs(temp) < 1e-4 and abs(tint) < 1e-4:
        return img
    out = img.astype(np.float32).copy()
    t = temp / 100.0
    g = tint / 100.0
    # BGR：暖 → 提红降蓝；品红 → 提红降绿
    out[..., 2] *= 1.0 + 0.25 * t
    out[..., 0] *= 1.0 - 0.22 * t
    out[..., 1] *= 1.0 - 0.18 * g
    out[..., 2] *= 1.0 + 0.10 * g
    return np.clip(out, 0, 1)


def apply_saturation(img, saturation, vibrance):
    if abs(saturation) < 1e-4 and abs(vibrance) < 1e-4:
        return img
    hsv = cv2.cvtColor(np.clip(img, 0, 1).astype(np.float32, copy=False), cv2.COLOR_BGR2HSV).astype(np.float32)
    s = hsv[..., 1]

    if abs(saturation) > 1e-4:
        s = s * (1.0 + saturation / 100.0)

    if abs(vibrance) > 1e-4:
        # 低饱和区域提得多，已经很艳的区域少动
        weight = (1.0 - np.minimum(s, 1) ** 1.5) * np.minimum(s * 10, 1)
        s = s + (vibrance / 100.0) * (60.0 / 255) * weight

    hsv[..., 1] = np.clip(s, 0, 1)
    return cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR)


def apply_hsl(img, params):
    """分色调整：8 个色相区间各自的 色相/饱和/明度"""
    keys = [k for k in HUES if any(abs(params.get(f"{k}_{s}", 0)) > 1e-4 for s in ("hue", "sat", "lum"))]
    if not keys:
        return img

    hsv = cv2.cvtColor(np.clip(img, 0, 1).astype(np.float32, copy=False), cv2.COLOR_BGR2HSV).astype(np.float32)
    h, s, v = hsv[..., 0] * .5, hsv[..., 1], hsv[..., 2]

    for name in keys:
        center = HUES[name]
        d = np.abs(h - center)
        d = np.minimum(d, 180 - d)
        weight = np.exp(-(d ** 2) / (2 * 18.0 ** 2))   # 相邻色相平滑过渡
        dh = params.get(f"{name}_hue", 0.0) * 0.3
        ds = params.get(f"{name}_sat", 0.0) / 100.0
        dv = params.get(f"{name}_lum", 0.0) / 100.0
        h = h + dh * weight
        s = s * (1.0 + ds * weight)
        v = v + dv * (60.0 / 255) * weight

    hsv[..., 0] = np.mod(h, 180) * 2
    hsv[..., 1] = np.clip(s, 0, 1)
    hsv[..., 2] = np.clip(v, 0, 1)
    return cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR)


def apply_clarity_dehaze(img, clarity, dehaze, sigma=None, airlight=None):
    if abs(clarity) < 1e-4 and abs(dehaze) < 1e-4:
        return img

    out = img.astype(np.float32)

    if abs(clarity) > 1e-4:
        gray = cv2.cvtColor(out, cv2.COLOR_BGR2GRAY)
        blur = cv2.GaussianBlur(gray, (0, 0), sigma or max(2.0, min(img.shape[:2]) * 0.012))
        detail = (gray - blur) * (clarity / 100.0) * 1.2
        out = out + detail[..., None]

    if abs(dehaze) > 1e-4:
        # 暗通道去雾（简化版）
        dark = np.min(out, axis=2)
        A = airlight or (float(np.percentile(dark, 95)) + 1e-3)
        t = 1.0 - (dehaze / 100.0) * 0.40 * (dark / A)
        t = np.clip(t, 0.55, 1.0)[..., None]
        out = (out - A * (1 - t)) / t

    return np.clip(out, 0, 1)


def _hue_to_bgr(hue_deg):
    h = (hue_deg % 360.0) / 360.0
    rgb = colorsys.hsv_to_rgb(h, 1.0, 1.0)
    return np.array([rgb[2], rgb[1], rgb[0]], np.float32)   # BGR


def apply_color_grading(img, params):
    """颜色分级：阴影 / 中间调 / 高光 各自染一个色相，按亮度权重混合。"""
    sh_sat = float(params.get("grade_shadow_sat", 0) or 0)
    mid_sat = float(params.get("grade_mid_sat", 0) or 0)
    hi_sat = float(params.get("grade_high_sat", 0) or 0)
    if sh_sat < 0.1 and mid_sat < 0.1 and hi_sat < 0.1:
        return img

    out = np.clip(img, 0, 1).astype(np.float32)
    L = 0.2126 * out[..., 2] + 0.7152 * out[..., 1] + 0.0722 * out[..., 0]
    balance = float(params.get("grade_balance", 0) or 0) / 100.0

    center = 0.5 + balance * 0.15
    shadow_w = np.clip((center - L) / max(center, 1e-3), 0, 1) ** 1.4
    high_w = np.clip((L - center) / max(1.0 - center, 1e-3), 0, 1) ** 1.4
    mid_w = np.clip(1.0 - np.abs(L - center) / 0.28, 0, 1) ** 1.2

    def tint(color_bgr, weight, sat):
        lum_c = 0.2126 * color_bgr[2] + 0.7152 * color_bgr[1] + 0.0722 * color_bgr[0]
        delta = (color_bgr - lum_c)[None, None, :]
        return weight[..., None] * (sat / 100.0) * 0.55 * delta

    if sh_sat > 0.1:
        out = out + tint(_hue_to_bgr(params.get("grade_shadow_hue", 220)), shadow_w, sh_sat)
    if mid_sat > 0.1:
        out = out + tint(_hue_to_bgr(params.get("grade_mid_hue", 40)), mid_w, mid_sat)
    if hi_sat > 0.1:
        out = out + tint(_hue_to_bgr(params.get("grade_high_hue", 45)), high_w, hi_sat)

    return np.clip(out, 0, 1)


def apply_split_toning(img, teal, magenta, orange, use_gpu=False):
    """分离色调：只给「中间调阴影」和「高光」染色，纯黑和中间调保持干净。

    用「向目标色偏移但保持亮度」的方式，而不是直接往上加颜色，
    否则暗部会整体发灰、发青，画面看起来很脏。
    """
    if abs(teal) < 1e-4 and abs(magenta) < 1e-4 and abs(orange) < 1e-4:
        return img

    out = np.clip(img, 0, 1).astype(np.float32)
    L = 0.2126 * out[..., 2] + 0.7152 * out[..., 1] + 0.0722 * out[..., 0]

    # 阴影权重：峰值在 L≈0.18，纯黑处趋近 0（不再把死黑抬成青色）
    shadow_w = np.exp(-((L - 0.18) / 0.16) ** 2)
    # 高光权重：只在亮部生效
    high_w = np.clip((L - 0.55) / 0.45, 0, 1) ** 1.5

    std = _local_std(out, use_gpu)
    noise_w = np.clip(1.0 / (1.0 + 10.0 * std), 0.4, 1.0)

    def tint(color_bgr, weight, amount):
        if abs(amount) < 1e-4:
            return out
        c = np.array(color_bgr, np.float32)
        lum_c = 0.2126 * c[2] + 0.7152 * c[1] + 0.0722 * c[0]
        # 只偏移色相、不改变亮度
        delta = (c - lum_c)[None, None, :]
        return out + weight[..., None] * noise_w[..., None] * (amount / 100.0) * 0.55 * delta

    if abs(teal) > 1e-4:
        out = tint((0.90, 0.85, 0.10), shadow_w, teal)      # BGR 青
    if abs(magenta) > 1e-4:
        out = tint((0.90, 0.10, 0.80), high_w, magenta)     # BGR 洋红
    if abs(orange) > 1e-4:
        out = tint((0.10, 0.55, 1.00), high_w, orange)      # BGR 橙

    return np.clip(out, 0, 1)


def apply_vignette(img, amount, top=0, full_height=None):
    if abs(amount) < 1e-4:
        return img
    h, w = img.shape[:2]
    ys = np.arange(top, top+h, dtype=np.float32)[:, None]
    xs = np.arange(w, dtype=np.float32)[None, :]
    cx, cy = w / 2.0, (full_height or h) / 2.0
    r = np.sqrt(((xs - cx) / cx) ** 2 + ((ys - cy) / cy) ** 2) / np.float32(2**.5)
    mask = np.clip(r, 0, 1) ** 2
    factor = (amount / 100.0)
    if factor > 0:
        out = img * (1 - factor * 0.7 * mask[..., None])
    else:
        out = img + np.abs(factor) * 0.5 * mask[..., None] * (1 - img)
    return np.clip(out, 0, 1)


def apply_grain(img, amount, top=0):
    if abs(amount) < 1e-4:
        return img
    # Coordinate-based noise is stable across strip sizes, masks and retries.
    h, w = img.shape[:2]
    seed = np.arange(top*w, (top+h)*w, dtype=np.uint32).reshape(h, w)
    seed = (seed ^ 0x1234567) * np.uint32(0x45d9f3b)
    seed = (seed ^ (seed >> 16)) * np.uint32(0x45d9f3b)
    noise = (seed.astype(np.float32) * (1.0 / 4294967296) - .5) * (amount / 100 * 26/255)
    return np.clip(img + noise[..., None], 0, 1)


def apply_sharpen(img, amount):
    if abs(amount) < 1e-4:
        return img
    blur = cv2.GaussianBlur(img, (0, 0), 1.0)
    k = .5 * amount / 100
    return np.clip(cv2.addWeighted(img, 1+k, blur, -k, 0), 0, 1)


def normalized(image):
    if image.dtype == np.float32:
        return image
    return image.astype(np.float32) / (65535 if image.dtype == np.uint16 else 255)


def render_context(image, params):
    """Use one set of image statistics and coordinates across all strips."""
    h, w = image.shape[:2]
    scale = min(1, 640 / max(w, h))
    sample = normalized(cv2.resize(image, (max(1, round(w*scale)), max(1, round(h*scale))),
                                   interpolation=cv2.INTER_AREA))
    pivot = float(np.median(_luma_lin(sample ** 2.2))) * 2 ** params.get("exposure", 0)
    return dict(mean=float(cv2.mean(cv2.cvtColor(sample, cv2.COLOR_BGR2GRAY))[0]),
                pivot=pivot, height=h, sigma=max(2., min(h, w)*.012),
                airlight=float(np.percentile(sample.min(axis=2), 95))+.001)


def grade(img_bgr, params=None, *, context=None, top=0, floating=False):
    """Accept 8/16-bit BGR. The export pipeline requests normalized float32."""
    p = dict(DEFAULTS)
    if params:
        p.update(params)

    img = normalized(img_bgr)
    ctx = context or render_context(img_bgr, p)

    # 提亮前降噪（亮度相关操作统一先降噪）
    lift_amount = (max(p["exposure"], 0) * 100 + max(p["shadows"], 0) * 0.5 +
                   max(p["highlights"], 0) * 0.3 + max(p["whites"], 0) * 0.2 +
                   max(p["blacks"], 0) * 0.5)
    # 夜景/暗图自动加降噪：暗部本来就脏，再拉对比会更明显
    mean_lum = ctx["mean"]
    night_boost = 40.0 if mean_lum < 0.32 else (20.0 if mean_lum < 0.45 else 0.0)
    # 只有真的在提亮、或者用户手动给了降噪，才动降噪；
    # 否则「什么都不调」时画面也会被磨一遍，看起来像被偷偷改了
    manual_denoise = float(p.get("denoise", 0.0) or 0.0)
    if manual_denoise > 0:
        denoise_strength = manual_denoise
    elif lift_amount > 3:
        denoise_strength = min(60.0, lift_amount * 0.9 + night_boost)
    else:
        denoise_strength = 0.0

    if denoise_strength > 0:
        img = apply_denoise(img, denoise_strength)

    # 曝光 + 明暗关系在线性光里算
    lin = np.power(np.clip(img, 0, 1), 2.2)

    if abs(p["exposure"]) > 1e-4:
        lin = lin * (2.0 ** p["exposure"])

    noise_gain = None
    if max(p["shadows"], p["highlights"], p["whites"], p["blacks"], 0) > 0:
        std = _local_std(img, ctx.get("gpu"))
        noise_gain = np.clip(1.0 / (1.0 + 8.0 * std), 0.45, 1.0)

    lin = apply_tone_linear(lin, p["contrast"], p["highlights"], p["shadows"],
                            p["whites"], p["blacks"], noise_gain, ctx["pivot"])
    img = np.power(np.clip(lin, 0, 1), 1 / 2.2)

    img = apply_white_balance(img, p["temp"], p["tint"])
    img = apply_saturation(img, p["saturation"], p["vibrance"])
    img = apply_hsl(img, p)
    img = apply_clarity_dehaze(img, p["clarity"], p["dehaze"], ctx["sigma"], ctx["airlight"])
    img = apply_split_toning(img, p.get("split_teal", 0), p.get("split_magenta", 0), p.get("split_orange", 0), ctx.get("gpu"))
    img = apply_color_grading(img, p)

    # 人像修饰放在最后，避免被其它处理糊掉
    if any(float(p.get(k, 0) or 0) > 0.5 for k in ("face_smooth", "face_slim", "face_eyes", "face_nose")):
        import faces
        img = faces.apply_all(img, p)
    img = apply_vignette(img, p["vignette"], top, ctx["height"])
    img = apply_sharpen(img, p["sharpness"])
    img = apply_grain(img, p["grain"], top)

    img = np.clip(img, 0, 1).astype(np.float32, copy=False)
    if floating:
        return img
    return np.rint(img * np.iinfo(img_bgr.dtype).max).astype(img_bgr.dtype)


def finish_detail(image, settings, top, height):
    """Process a padded float BGR strip with absolute lens coordinates."""
    noise, edge, lens, fade = (np.clip(float(settings.get(k, 0)), 0, 100)/100
                               for k in ("chromaNR", "edgeBoost", "lensLight", "fadeFilm"))
    if not (noise or edge or lens or fade):
        return image
    out = image.copy()
    if noise or edge:
        delta = image - cv2.blur(image, (3, 3), borderType=cv2.BORDER_REPLICATE)
        dy = cv2.cvtColor(delta, cv2.COLOR_BGR2GRAY)
        # Smooth chroma residuals while protecting high-contrast colour boundaries.
        if noise:
            delta -= dy[..., None]
            weight = noise / (1 + np.max(np.abs(delta), axis=2)**2 * 64)
            out -= delta * weight[..., None]
        if edge:
            magnitude = np.abs(dy)
            gain = np.clip((magnitude-.008)*40, 0, 1) / (1 + 100*dy**2)
            out += (edge * dy * gain)[..., None]
    if lens:
        h, w = image.shape[:2]
        x = (np.arange(w, dtype=np.float32)+.5)*2/w-1
        y = (np.arange(h, dtype=np.float32)+top+.5)*2/height-1
        radius = (x*x + (y*y)[:, None])*.5
        out += out*(1-out)*(lens*radius**2)[..., None]
    if fade:
        out *= 1-.26*fade
        out += .18*fade
    return np.clip(out, 0, 1)
