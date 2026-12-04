"""大模型把「人话」翻译成调色参数。

用法：在 D:\\dsh\\landscape\\key.txt 里放一行 DeepSeek API key，
或者设置环境变量 DEEPSEEK_API_KEY。没有 key 时自动回退到规则解析（nl.py）。

接口走 DeepSeek 的 OpenAI 兼容格式：
POST https://api.deepseek.com/chat/completions
"""

import json
import os
import re
import urllib.request

BASE = os.path.dirname(os.path.abspath(__file__))

SYSTEM_PROMPT = """你是专业的风光调色师。把用户的一句话需求翻译成 Lightroom 风格的调色参数。

可用参数（都是数字，没提到的不要输出）：
- exposure 曝光: -1.0 ~ 1.0（1.0 约等于 +1EV）
- contrast 对比度: -100 ~ 100
- highlights 高光: -100 ~ 100（负=压暗高光）
- shadows 阴影: -100 ~ 100（正=提亮暗部）
- whites 白色: -100 ~ 100
- blacks 黑色: -100 ~ 100（正=抬黑，负=压死黑）
- temp 色温: -100 冷(蓝) ~ 100 暖(黄)
- tint 色调: -100 绿 ~ 100 品红
- vibrance 自然饱和度: -100 ~ 100
- saturation 饱和度: -100 ~ 100
- clarity 清晰度: -100 ~ 100
- dehaze 去雾: -100 ~ 100
- denoise 降噪: 0 ~ 100
- vignette 暗角: -100 ~ 100
- grain 颗粒: 0 ~ 100
- sharpness 锐化: 0 ~ 100
- split_teal 阴影青: 0 ~ 100
- split_magenta 高光洋红: 0 ~ 100
- split_orange 高光橙: 0 ~ 100
- 分色 HSL：red/orange/yellow/green/aqua/blue/purple/magenta 各配 _hue/_sat/_lum（-100 ~ 100）

要求：
1. 只输出用户真正需要的参数，幅度要克制，风景照片以自然为准。
2. 夜晚/高 ISO 的场景，denoise 不要低于 25。
3. 想做出风格化（赛博朋克、电影感、日系等）时，优先用分离色调 + 对比 + 饱和度组合。
4. 只输出 JSON，格式：{"params": {...}, "reason": "一句话说明"}
"""


SETTINGS_PATH = os.path.join(BASE, "ai_settings.json")

DEFAULT_SETTINGS = {
    "mode": "rules",                                    # rules | api
    "base_url": "https://api.deepseek.com",             # 也可填 http://127.0.0.1:11434/v1
    "model": "deepseek-flash",                          # 本地可填 qwen2.5:3b
    "key": "",
}


def _file_key():
    key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    if key:
        return key
    path = os.path.join(BASE, "key.txt")
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as fh:
            return fh.read().strip()
    return ""


def load_settings():
    st = dict(DEFAULT_SETTINGS)
    if os.path.exists(SETTINGS_PATH):
        try:
            with open(SETTINGS_PATH, "r", encoding="utf-8") as fh:
                st.update(json.load(fh))
        except Exception:
            pass
    if not st.get("key"):
        st["key"] = _file_key()
    return st


def save_settings(patch):
    st = load_settings()
    for k in ("mode", "base_url", "model", "key"):
        if k in patch and patch[k] is not None:
            st[k] = str(patch[k]).strip()
    with open(SETTINGS_PATH, "w", encoding="utf-8") as fh:
        json.dump(st, fh, ensure_ascii=False, indent=2)
    return st


def _load_key():
    return load_settings().get("key", "").strip()


def use_api():
    st = load_settings()
    return st.get("mode") == "api" and bool(st.get("key"))


def available():
    return use_api()


def ask(text, timeout=25):
    """返回 (params, reason)。失败抛异常。"""
    st = load_settings()
    key = st.get("key", "").strip()
    if not key:
        raise RuntimeError("还没有配置 API key")

    payload = {
        "model": st.get("model") or "deepseek-flash",
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": text},
        ],
        "temperature": 0.3,
        "max_tokens": 800,
        "response_format": {"type": "json_object"},
    }
    base = (st.get("base_url") or "https://api.deepseek.com").rstrip("/")
    url = base + "/chat/completions"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + key,
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    content = data["choices"][0]["message"]["content"]
    content = re.sub(r"^```(json)?|```$", "", content.strip(), flags=re.M).strip()
    obj = json.loads(content)
    params = obj.get("params") or {}
    reason = obj.get("reason") or ""
    return params, reason


# ---------------- 一句话建蒙版（规则版，离线可用） ----------------
def mask_from_text(text):
    """把「把天空调亮」「压暗下半部分」这类话，翻译成一个蒙版。

    返回 {type, geo, params, reason}
    """
    s = (text or "").strip()
    if not s:
        return None

    geo = {"feather": 0.06}
    kind = None
    reason = ""

    if any(w in s for w in ("天空", "天", "云", "晚霞", "霞")):
        kind = "sky"
        reason = "自动识别天空区域"
    elif any(w in s for w in ("地面", "草地", "前景", "下半", "底部", "路面", "水面", "街道")):
        kind = "linear"
        geo = {"x1": 0.5, "y1": 1.0, "x2": 0.5, "y2": 0.45, "feather": 0.08}
        reason = "下半部分渐变蒙版"
    elif any(w in s for w in ("上半", "顶部")):
        kind = "linear"
        geo = {"x1": 0.5, "y1": 0.0, "x2": 0.5, "y2": 0.55, "feather": 0.08}
        reason = "上半部分渐变蒙版"
    elif any(w in s for w in ("主体", "中心", "中间", "中央", "焦点")):
        kind = "radial"
        geo = {"cx": 0.5, "cy": 0.5, "rx": 0.32, "ry": 0.32, "feather": 0.08}
        reason = "中心径向蒙版"
    elif any(w in s for w in ("暗部", "阴影", "黑")):
        kind = "luminance"
        geo = {"lo": 0.0, "hi": 0.38, "softness": 0.12, "feather": 0.02}
        reason = "只选暗部（按亮度）"
    elif any(w in s for w in ("亮部", "高光", "天空以外", "灯光")):
        kind = "luminance"
        geo = {"lo": 0.55, "hi": 1.0, "softness": 0.12, "feather": 0.02}
        reason = "只选亮部（按亮度）"

    if kind is None:
        kind = "linear"
        geo = {"x1": 0.5, "y1": 0.0, "x2": 0.5, "y2": 0.6, "feather": 0.08}
        reason = "没听出具体区域，先给个上到下渐变"

    # 参数：复用关键词解析，去掉不适用于局部的项
    from nl import parse
    params, hits = parse(s)
    params.pop("denoise", None)

    return {
        "type": kind,
        "geo": geo,
        "params": params,
        "reason": reason,
        "hits": hits,
    }


MASK_PROMPT = """你是修图软件的区域判断器。用户会说一句话，你要判断他想调哪块区域。
可选类型：
- sky：天空
- linear：线性渐变（上下/左右过渡），geo 里给 x1,y1,x2,y2（0~1）
- radial：中心径向，geo 里给 cx,cy,rx,ry
- luminance：按亮度选，geo 里给 lo,hi（0~1）

只输出 JSON：{"type":"sky","geo":{...},"reason":"一句话理由"}
"""


def mask_from_llm(text):
    st = load_settings()
    key = st.get("key", "").strip()
    if not key:
        raise RuntimeError("no key")
    payload = {
        "model": st.get("model") or "deepseek-flash",
        "messages": [
            {"role": "system", "content": MASK_PROMPT},
            {"role": "user", "content": text},
        ],
        "temperature": 0.2,
        "max_tokens": 300,
        "response_format": {"type": "json_object"},
    }
    base = (st.get("base_url") or "https://api.deepseek.com").rstrip("/")
    url = base + "/chat/completions"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + key},
    )
    with urllib.request.urlopen(req, timeout=25) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    obj = json.loads(data["choices"][0]["message"]["content"])

    from nl import parse
    params, hits = parse(text)
    params.pop("denoise", None)
    return {
        "type": obj.get("type", "linear"),
        "geo": obj.get("geo") or {"x1": 0.5, "y1": 0, "x2": 0.5, "y2": 0.6, "feather": 0.08},
        "params": params,
        "reason": obj.get("reason", "AI 判断的选区"),
        "hits": hits,
    }


REGION_WORDS = ("天空", "云", "晚霞", "地面", "草地", "前景", "下半", "底部",
                "路面", "水面", "街道", "上半", "顶部", "主体", "中心", "中间",
                "中央", "焦点", "暗部", "阴影", "亮部", "高光", "灯光")


def analyze(text):
    """一句话 → 修图方案。

    提到具体区域就建蒙版，否则直接给全局参数。
    返回 {mode:'mask'|'global', params, type?, geo?, reason, hits}
    """
    s = (text or "").strip()
    if not s:
        return {"mode": "global", "params": {}, "reason": "没听清", "hits": []}

    has_region = any(w in s for w in REGION_WORDS)

    # 有大模型 key 时，先用它理解（能处理「像宫崎骏那种夏天」这类自由描述）
    if available():
        try:
            if has_region:
                r = mask_from_llm(s)
                return {
                    "mode": "mask",
                    "type": r["type"],
                    "geo": r["geo"],
                    "params": r["params"],
                    "reason": r.get("reason", "AI 判断的选区"),
                    "hits": r.get("hits", []),
                }
            params, reason = ask(s)
            params = {k: v for k, v in (params or {}).items() if isinstance(v, (int, float))}
            return {
                "mode": "global",
                "params": params,
                "reason": reason or "AI 全局调整",
                "hits": [],
            }
        except Exception:
            pass    # 大模型失败就退回规则

    if has_region:
        m = mask_from_text(s)
        return {
            "mode": "mask",
            "type": m["type"],
            "geo": m["geo"],
            "params": m["params"],
            "reason": m["reason"],
            "hits": m.get("hits", []),
        }

    from nl import parse
    params, hits = parse(s)
    return {
        "mode": "global",
        "params": params,
        "reason": "全局调整：" + ("、".join(hits) if hits else "没识别到关键词"),
        "hits": hits,
    }
