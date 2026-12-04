"""离线语义解析：不联网、不需要 API key，也能听懂大部分「人话」。

三层：
1. 同义词/别名归并（吉卜力 → 宫崎骏，赛博 → 赛博朋克）
2. 问题描述（太灰了 / 有点糊 / 发脏 / 过曝）→ 修复参数
3. 基础词表（风格 / 场景 / 颜色 / 动作 / 强度 / 否定）
"""

import re

# ---------------- 1. 别名归并 ----------------
ALIAS = {
    "吉卜力": "宫崎骏", "千与千寻": "宫崎骏", "龙猫": "宫崎骏", "哈尔": "宫崎骏",
    "你的名字": "新海诚", "天气之子": "新海诚",
    "赛博": "赛博朋克", "cyberpunk": "赛博朋克", "朋克": "赛博朋克",
    "莫兰迪色": "莫兰迪", "高级灰": "莫兰迪",
    "hasselblad": "哈苏", "leica": "徕卡",
    "ins": "ins风", "instagram": "ins风",
    "黑白片": "黑白", "单色": "黑白",
    "日式": "日系", "日本风": "日系",
    "港式": "港风", "港片": "港风",
    "复古风": "复古", "老照片": "复古",
    "富士色": "富士", "胶片感": "胶片",
    "电影": "电影感", "电影风": "电影感",
    "柔和": "极简", "淡雅": "极简",
}

# ---------------- 2. 问题描述 → 修复 ----------------
PROBLEM = {
    "太灰":   {"dehaze": 22, "contrast": 12},
    "发灰":   {"dehaze": 22, "contrast": 12},
    "灰蒙蒙": {"dehaze": 26, "contrast": 14},
    "雾":     {"dehaze": 20},
    "太闷":   {"dehaze": 16, "contrast": 10},
    "有点糊": {"clarity": 16, "sharpness": 14},
    "不清晰": {"clarity": 16, "sharpness": 14},
    "发脏":   {"denoise": 30, "contrast": 8, "clarity": 6},
    "脏":     {"denoise": 26, "contrast": 6},
    "噪点":   {"denoise": 35},
    "过曝":   {"exposure": -0.25, "highlights": -25},
    "太亮":   {"exposure": -0.2},
    "太暗":   {"exposure": 0.25, "shadows": 15},
    "欠曝":   {"exposure": 0.3, "shadows": 18},
    "平淡":   {"contrast": 14, "vibrance": 12},
    "太平":   {"contrast": 14, "vibrance": 12},
    "发黄":   {"temp": -18},
    "偏黄":   {"temp": -14},
    "发蓝":   {"temp": 16},
    "偏蓝":   {"temp": 12},
    "发绿":   {"tint": 14},
    "偏绿":   {"tint": 12},
    "发紫":   {"tint": -12},
    "太艳":   {"saturation": -18},
    "太浓":   {"saturation": -16},
    "太淡":   {"saturation": 14, "vibrance": 10},
    "偏色":   {"saturation": -6},
}

# ---------------- 2b. 人像 ---------------- 
PORTRAIT = {
    "磨皮":   {"face_smooth": 45},
    "皮肤":   {"face_smooth": 35},
    "毛孔":   {"face_smooth": 45},
    "痘":     {"face_smooth": 40, "denoise": 12},
    "光滑":   {"face_smooth": 38},
    "瘦脸":   {"face_slim": 45},
    "脸瘦":   {"face_slim": 42},
    "脸小":   {"face_slim": 38},
    "大眼":   {"face_eyes": 40},
    "眼睛":   {"face_eyes": 25},
    "五官":   {"face_eyes": 25, "face_slim": 20},
    "鼻子":   {"face_nose": 30},
    "鼻梁":   {"face_nose": 26},
    "缩鼻":   {"face_nose": 40},
    "鼻翼":   {"face_nose": 34},
    "修瘦":   {"face_slim": 40},
    "脸型":   {"face_slim": 28},
    "下巴":   {"face_slim": 26},
    "美颜":   {"face_smooth": 40, "face_slim": 18, "face_eyes": 15},
    "人像":   {"face_smooth": 30},
    "精修":   {"face_smooth": 45, "face_slim": 20, "face_eyes": 15},
}

# ---------------- 3. 基础词表 ----------------
STYLE = {
    "日系":   {"exposure": 0.12, "contrast": -12, "shadows": 14, "highlights": -8,
               "saturation": -6, "vibrance": 10, "temp": -5, "clarity": -4},
    "清新":   {"exposure": 0.10, "contrast": -8, "shadows": 10, "vibrance": 12, "temp": -6},
    "通透":   {"dehaze": 20, "clarity": 12, "contrast": 8, "vibrance": 8},
    "去灰":   {"dehaze": 26, "contrast": 10, "clarity": 8},
    "胶片":   {"contrast": -8, "shadows": 16, "highlights": -12, "saturation": -12,
               "grain": 16, "temp": 5, "vignette": 10},
    "电影感": {"contrast": 12, "shadows": 10, "highlights": -12, "temp": 8,
               "orange_lum": 6, "blue_sat": 8, "vignette": 12,
               "split_teal": 22, "split_orange": 26},
    "复古":   {"temp": 12, "saturation": -14, "contrast": -6, "grain": 12, "vignette": 10},
    "莫兰迪": {"saturation": -28, "contrast": -10, "exposure": 0.06, "shadows": 8},
    "赛博朋克": {"exposure": 0.30, "whites": 20, "blacks": -15, "shadows": 10,
                "contrast": 16, "saturation": 32, "vibrance": 18, "clarity": 8,
                "temp": -4, "split_teal": 10, "split_magenta": 38,
                "denoise": 26, "vignette": 8},
    "港风":   {"temp": -10, "green_sat": -12, "contrast": 10, "saturation": -8, "vignette": 12},
    "ins风":  {"contrast": 8, "saturation": -10, "exposure": 0.1, "shadows": 10, "temp": -4},
    "极简":   {"saturation": -22, "contrast": -6, "clarity": -6},
    "黑白":   {"saturation": -100, "contrast": 12},
    "暖调":   {"temp": 18},
    "冷调":   {"temp": -18},
}

ARTIST = {
    "宫崎骏": {"temp": -4, "vibrance": 16, "green_sat": 12, "blue_lum": 12,
               "contrast": -8, "exposure": 0.1, "shadows": 12},
    "新海诚": {"blue_sat": 20, "aqua_sat": 16, "contrast": 10, "vibrance": 14,
               "highlights": -8, "exposure": 0.08},
    "王家卫": {"temp": -12, "magenta_sat": 16, "contrast": 14, "saturation": 6, "vignette": 16},
    "重庆森林": {"temp": 10, "green_sat": 14, "contrast": 10, "grain": 14, "vignette": 12},
    "韦斯安德森": {"contrast": 10, "saturation": 14, "temp": 6, "clarity": 8},
    "富士":   {"temp": -6, "green_sat": 10, "contrast": 6, "saturation": -6},
    "哈苏":   {"contrast": 6, "saturation": -5, "vibrance": 8, "clarity": 7,
               "temp": -3, "highlights": -7, "shadows": 6},
    "哈苏自然": {"contrast": 4, "saturation": -3, "clarity": 5, "temp": -2, "shadows": 5},
    "徕卡":   {"contrast": 12, "saturation": -8, "clarity": 10, "temp": 2, "vignette": 8},
    "索尼":   {"contrast": 8, "saturation": 4, "clarity": 6, "blue_sat": 8},
    "佳能":   {"temp": 5, "saturation": 6, "contrast": 4, "red_sat": 8},
}

SCENE = {
    "海边":   {"blue_sat": 16, "aqua_sat": 12, "exposure": 0.08, "dehaze": 10},
    "雪山":   {"blue_lum": 10, "highlights": -14, "contrast": 8, "temp": -8},
    "森林":   {"green_sat": 14, "green_lum": 4, "dehaze": 12, "shadows": 8},
    "夜景":   {"exposure": 0.1, "shadows": 16, "blue_sat": 12, "contrast": 8, "denoise": 35},
    "日落":   {"temp": 24, "highlights": -12, "orange_sat": 14, "orange_lum": 8},
    "黄昏":   {"temp": 22, "highlights": -10, "orange_lum": 8, "vignette": 8},
    "沙漠":   {"temp": 16, "orange_sat": 12, "contrast": 10},
    "草原":   {"green_sat": 14, "green_lum": 6, "exposure": 0.08},
    "樱花":   {"magenta_sat": 14, "exposure": 0.1, "temp": 6, "vibrance": 10},
    "阴天":   {"contrast": 10, "dehaze": 16, "exposure": 0.08},
}

COLOR = {
    "蓝": {"blue_sat": 18}, "绿": {"green_sat": 16}, "黄": {"yellow_sat": 16, "temp": 8},
    "橙": {"orange_sat": 16, "temp": 6}, "红": {"red_sat": 16, "temp": 4},
    "紫": {"purple_sat": 16}, "青": {"aqua_sat": 16},
}

ACTIONS = {
    "提亮": {"exposure": 0.18}, "压暗": {"exposure": -0.18},
    "暗部提亮": {"shadows": 26}, "提亮暗部": {"shadows": 24},
    "高光回收": {"highlights": -26}, "压高光": {"highlights": -22},
    "去雾": {"dehaze": 20}, "通透一点": {"clarity": 10, "dehaze": 12},
}

SIMPLE = [
    ("冷", {"temp": -14}, ("冷调", "偏冷")),
    ("暖", {"temp": 14}, ("暖调", "偏暖")),
    ("艳", {"saturation": 12}, ("鲜艳",)),
    ("鲜", {"saturation": 10}, ("鲜艳",)),
    ("灰", {"dehaze": 14, "contrast": 8}, ("去灰", "高级灰")),
    ("亮", {"exposure": 0.12}, ("提亮", "提亮暗部")),
    ("暗", {"exposure": -0.12}, ("暗部", "压暗", "暗角")),
    ("淡", {"saturation": -10}, ("淡雅",)),
]

STRONG = {"非常": 1.5, "特别": 1.5, "很": 1.4, "超": 1.6, "极": 1.8, "超级": 1.8}
WEAK = {"稍微": 0.5, "一点点": 0.4, "一点": 0.5, "有点": 0.55, "略微": 0.5, "微": 0.4}
NEG = ["不要太", "别太", "不要", "别", "减少", "少一点", "不能太"]

CLAUSE_SPLIT = re.compile(r"[，,。；;\s]+")


def _aliasfy(text):
    for k, v in ALIAS.items():
        if k in text:
            text = text.replace(k, v)
    return text


def _apply(params, delta, factor):
    for k, v in delta.items():
        params[k] = params.get(k, 0.0) + v * factor


def parse(text):
    params = {}
    hits = []
    if not text:
        return params, hits

    text = _aliasfy(text)
    clauses = [c for c in CLAUSE_SPLIT.split(text) if c]

    for clause in clauses:
        factor = 1.0
        for w, f in STRONG.items():
            if w in clause:
                factor *= f
                break
        for w, f in WEAK.items():
            if w in clause:
                factor *= f
                break

        negated = any(n in clause for n in NEG)
        sign = -0.7 if negated else 1.0

        # 长词优先，避免「通透」和「通透一点」同时命中
        # 跨词表去重：先收集所有命中，只保留「最长」的那几个
        cands = []
        for table, use_sign, mark in ((PROBLEM, False, ""),
                                      (PORTRAIT, True, ""),
                                      (ARTIST, True, "勿" if negated else ""),
                                      (STYLE, True, "勿" if negated else ""),
                                      (SCENE, True, ""),
                                      (ACTIONS, True, "")):
            for w, d in table.items():
                if w in clause:
                    cands.append((w, d, use_sign, mark))
        cands.sort(key=lambda x: len(x[0]), reverse=True)
        kept = []
        for w, d, use_sign, mark in cands:
            if any(w in k[0] for k in kept):
                continue
            kept.append((w, d, use_sign, mark))
            hits.append(mark + w)
            _apply(params, d, factor * (sign if use_sign else 1.0))

        for word, delta, longer in SIMPLE:
            if word in clause and not any(lw in clause for lw in longer):
                hits.append(("勿" if negated else "") + word)
                _apply(params, delta, factor * sign)

        for color, delta in COLOR.items():
            for cue in (f"更{color}", f"偏{color}", f"太{color}", f"{color}一点",
                        f"{color}一些", f"加深{color}", f"{color}调"):
                if cue in clause:
                    hits.append(("勿" if negated else "") + cue)
                    _apply(params, delta, factor * sign)
                    break

    clamp = {"exposure": (-0.6, 0.6), "shadows": (-40, 40), "highlights": (-40, 40),
             "contrast": (-45, 45), "temp": (-40, 40), "vibrance": (-35, 35),
             "saturation": (-60, 45), "dehaze": (-20, 45), "clarity": (-30, 35),
             "vignette": (-40, 40), "grain": (0, 45), "denoise": (0, 100)}
    for k, (lo, hi) in clamp.items():
        if k in params:
            params[k] = max(lo, min(hi, params[k]))

    seen, uniq = set(), []
    for h in hits:
        if h not in seen:
            seen.add(h)
            uniq.append(h)
    return params, uniq
