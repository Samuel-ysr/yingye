"""大模型把「人话」翻译成调色参数。

请在 AI 设置中保存密钥，或为 DeepSeek 设置 DEEPSEEK_API_KEY。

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


from pathlib import Path
from urllib.parse import urlsplit
import sys
import threading
import urllib.error

_LOCK = threading.RLock()
_LEGACY = Path(SETTINGS_PATH)
_CONF = (Path(os.environ.get("LOCALAPPDATA") or Path.home()) if sys.platform == "win32"
         else Path.home() / "Library/Application Support" if sys.platform == "darwin"
         else Path.home() / ".config") / "Yingye" / "ai_settings.json"


def _vault():
    if sys.platform == "win32":
        from keyring.backends.Windows import WinVaultKeyring
        return WinVaultKeyring()
    if sys.platform == "darwin":
        from keyring.backends.macOS import Keyring
        return Keyring()
    raise RuntimeError("系统凭据库不可用")


def _base(value):
    value = value.strip().rstrip("/")
    u = urlsplit(value)
    if (not u.hostname or u.username is not None or u.query or u.fragment or
            any(c.isspace() or c == chr(92) for c in value) or
            not (u.scheme == "https" or (u.scheme == "http" and
                 u.hostname in ("localhost", "127.0.0.1", "::1")))):
        raise ValueError("请使用 HTTPS 接口或本机回环地址")
    return value


def _write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf8")
    temp.replace(path)


def load_settings():
    with _LOCK:
        st = dict(DEFAULT_SETTINGS)
        path = _CONF if _CONF.exists() else _LEGACY
        if path.exists():
            st.update(json.loads(path.read_text("utf8")))
        st["source"] = "legacy" if st.get("key") else ""
        if st.get("vault"):
            try:
                record = json.loads(_vault().get_password("Yingye", "api") or "{}")
                if record.get("base_url") == st["base_url"]:
                    st["key"] = record.get("key", "")
                    st["source"] = "vault"
            except Exception:
                st["source"] = "locked"
        elif not st["key"] and not st.get("disabled") and st["base_url"].rstrip("/") == DEFAULT_SETTINGS["base_url"]:
            st["key"] = _file_key()
            if st["key"]:
                st["source"] = "external"
        return st


def configure(patch, action):
    if action not in ("save", "test", "delete"):
        raise ValueError("未知操作")
    with _LOCK:
        old = load_settings()
        delete = action == "delete"
        base = old["base_url"] if delete else _base(patch.get("base_url", old["base_url"]))
        key = "" if delete else patch.get("key", "").strip()
        if not delete and not key:
            if old["source"] == "locked":
                raise ValueError("无法打开系统凭据库")
            if old["key"] and base != old["base_url"].rstrip("/"):
                raise ValueError("更换接口请重新输入密钥或先删除旧密钥")
            key = old["key"]
        mode = "rules" if delete else patch.get("mode", old["mode"])
        model = (old["model"] if delete else patch.get("model", old["model"])).strip()
        if not delete and (mode not in ("rules", "api") or not model):
            raise ValueError("请填写模型名")
        if (mode == "api" or action == "test") and not key:
            raise ValueError("请输入 API Key")
        if action == "test":
            return _test(base, model, key)
        external = old["source"] == "external" and not patch.get("key") and not delete
        stored = bool(key) and not external
        if stored and (old["source"] != "vault" or key != old["key"] or base != old["base_url"]):
            vault = _vault()
            record = json.dumps({"base_url": base, "key": key})
            vault.set_password("Yingye", "api", record)
            if vault.get_password("Yingye", "api") != record:
                raise RuntimeError("凭据验证失败")
        elif delete and old.get("vault"):
            vault = _vault()
            if vault.get_password("Yingye", "api"):
                vault.delete_password("Yingye", "api")
        _write(_CONF, dict(mode=mode, base_url=base, model=model, vault=stored,
                           disabled=delete or (old.get("disabled", False) and not key)))
        if _LEGACY.exists() and _LEGACY != _CONF:
            legacy = json.loads(_LEGACY.read_text("utf8"))
            if legacy.get("key") and (delete or legacy["key"] == old.get("key")):
                legacy.pop("key")
                _write(_LEGACY, legacy)
        return "已删除应用密钥，外部密钥已停用" if delete else "设置已保存"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


_open = urllib.request.build_opener(_NoRedirect()).open


def _test(base, model, key):
    body = dict(model=model, messages=[{"role": "user", "content": "Reply OK"}], max_tokens=32)
    req = urllib.request.Request(base + "/chat/completions", data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + key})
    try:
        with _open(req, timeout=15) as resp:
            data = json.loads(resp.read())
        if not data.get("choices"):
            raise ValueError()
    except urllib.error.HTTPError as e:
        raise ValueError({401:"密钥无效",403:"无访问权限",402:"余额不足",404:"接口或模型不存在",
                          429:"请求过于频繁或额度不足"}.get(e.code, f"请求失败 HTTP {e.code}")) from None
    except Exception:
        raise ValueError("连接超时、网络异常或响应格式不兼容") from None
    return "连接成功 · " + model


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
    if st.get("mode") != "api":
        raise RuntimeError("已选择离线模式")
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
    base = _base(st["base_url"])
    url = base + "/chat/completions"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + key,
        },
    )
    with _open(req, timeout=timeout) as resp:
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
    if st.get("mode") != "api":
        raise RuntimeError("已选择离线模式")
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
    base = _base(st["base_url"])
    url = base + "/chat/completions"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + key},
    )
    with _open(req, timeout=25) as resp:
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


def analyze(text, local_only=False):
    """一句话 → 修图方案。

    提到具体区域就建蒙版，否则直接给全局参数。
    返回 {mode:'mask'|'global', params, type?, geo?, reason, hits}
    """
    s = (text or "").strip()
    if not s:
        return {"mode": "global", "params": {}, "reason": "没听清", "hits": []}

    has_region = any(w in s for w in REGION_WORDS)

    # 有大模型 key 时，先用它理解（能处理「像宫崎骏那种夏天」这类自由描述）
    if not local_only and available():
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

def coach(payload):
    """Only send the reviewed endpoint the two messages from this turn."""
    st = load_settings()
    if st["mode"] != "api" or not st["key"]:
        raise ValueError("请在 AI 设置中接入模型并配置密钥")
    if any(st[k] != payload.get(k) for k in ("base_url", "model")):
        raise ValueError("模型设置已变更，请重新确认")
    messages = payload.get("messages", [])
    if len(messages) != 2 or [m.get("role") for m in messages] != ["system", "user"]:
        raise ValueError("对话格式错误")
    content = messages[1]["content"]
    if isinstance(content, list):
        if len(content) != 2 or content[1].get("type") != "image_url":
            raise ValueError("预览图格式错误")
        url = content[1]["image_url"]["url"]
        if not url.startswith("data:image/jpeg;base64,") or len(url) > 700000:
            raise ValueError("请仅使用小尺寸 JPEG 预览")
    body = dict(model=st["model"], messages=messages, temperature=.3)
    request = urllib.request.Request(_base(st["base_url"]) + "/chat/completions",
        data=json.dumps(body).encode(), headers={"Content-Type": "application/json",
        "Authorization": "Bearer " + st["key"]})
    try:
        with _open(request, timeout=45) as response:
            return json.loads(response.read())["choices"][0]["message"]["content"]
    except urllib.error.HTTPError as exc:
        raise ValueError({400:"请求不兼容，请检查模型是否支持图片", 401:"密钥无效",
                          402:"余额不足", 429:"请求过于频繁"}.get(exc.code, f"请求失败 HTTP {exc.code}")) from None
