"""风景调色工作台：一句话调色 + 参数微调 + LUT

启动: python app.py   →  http://127.0.0.1:8901
"""

import base64
import io
import hashlib
import re
import threading
import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import cv2
import numpy as np

from grading import finish_detail, grade, DEFAULTS, render_context, normalized
from nl import parse
from luts import apply_lut, BUILTIN, LUT_DIR
import ai as ai_mod
from region import sky_mask, apply_region
from curves import apply_curve
import masks as mask_mod

if getattr(sys, "frozen", False):
    BASE = os.path.dirname(os.path.abspath(sys.executable))
else:
    BASE = os.path.dirname(os.path.abspath(__file__))
AI_CACHE = {}
CACHE = {}
CACHE_ORDER = []
CACHE_LOCK = threading.Lock()
OUT = os.path.join(BASE, "out")
os.makedirs(OUT, exist_ok=True)


META = {}


def _remember_meta(key, raw):
    """保存原图里能复用的元数据（EXIF / ICC）。"""
    try:
        from PIL import Image
        import io as _io
        im = Image.open(_io.BytesIO(raw))
        meta = {}
        exif = im.info.get("exif")
        if exif:
            meta["exif"] = exif
        icc = im.info.get("icc_profile")
        if icc:
            meta["icc_profile"] = icc
        if meta:
            META[key] = meta
    except Exception:
        pass


def _attach_metadata(jpeg_bytes, key, keep_gps=False):
    """给新编码的 JPEG 插入元数据段，不再次压缩像素。"""
    meta = META.get(key, {})
    segments = bytearray()

    def append(marker, payload):
        if len(payload) <= 65533:
            segments.extend(bytes([255, marker]) + (len(payload) + 2).to_bytes(2, "big") + payload)

    if meta.get("exif"):
        try:
            from PIL import Image
            src = Image.Exif()
            src.load(meta["exif"])
            # 只复制拍摄信息，排除原图缩略图、方向、厂商私有字段。
            clean = Image.Exif()
            for tag in (271, 272, 306):
                if tag in src:
                    clean[tag] = src[tag]
            details = src.get_ifd(34665) if 34665 in src else {}
            fields = {t: details[t] for t in (33434, 33437, 34855, 36867, 36868,
                      36881, 37380, 37385, 37386, 42036) if t in details}
            if fields:
                clean[34665] = fields
            if keep_gps and 34853 in src:
                clean[34853] = src.get_ifd(34853)
            if clean:
                append(225, clean.tobytes())
        except Exception:
            pass  # 损坏的 EXIF 不应阻止导出，也不回写原始数据。
    icc = meta.get("icc_profile", b"")
    count = (len(icc) + 65518) // 65519
    if count <= 255:
        for i in range(count):
            append(226, b"ICC_PROFILE\0" + bytes([i + 1, count]) + icc[i*65519:(i+1)*65519])
    return jpeg_bytes[:2] + bytes(segments) + jpeg_bytes[2:] if segments else jpeg_bytes


PAGE = r'''<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>影野 · 风景调色</title>
<style>
  :root{
    --bg:#171717; --panel:#232323; --panel2:#2b2b2b; --line:#333;
    --text:#c9c9c9; --dim:#8a8a8a; --accent:#4a90d9; --canvas:#0e0e0e;
  }
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent;}
  html,body{height:100%;margin:0;background:var(--bg);color:var(--text);
    font-family:-apple-system,"Segoe UI","PingFang SC",system-ui,sans-serif;font-size:12px;}
  body{display:grid;grid-template-columns:200px 1fr 268px;grid-template-rows:38px 1fr 92px;
       grid-template-areas:"top top top" "left canvas right" "left film right";}

  /* 顶栏 */
  .top{grid-area:top;background:var(--panel);border-bottom:1px solid var(--line);
       display:flex;align-items:center;gap:12px;padding:0 12px;}
  .brand{font-weight:600;letter-spacing:.5px;color:#e4e4e4;}
  .brand span{color:var(--accent);}
  .file{color:var(--dim);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  .btn{padding:5px 12px;border-radius:4px;border:1px solid #3a3a3a;background:#2d2d2d;
       color:#dcdcdc;font-size:12px;cursor:pointer;}
  .btn.primary{background:var(--accent);border-color:var(--accent);color:#fff;}
  .btn:disabled{opacity:.35;cursor:default;}
  .btn.icon{width:30px;padding:5px 0;text-align:center;font-size:14px;line-height:1;}

  /* 左侧 */
  .left{grid-area:left;background:var(--panel);border-right:1px solid var(--line);
        overflow-y:auto;padding-bottom:8px;}
  .sec{border-bottom:1px solid var(--line);}
  .sec h3{margin:0;padding:7px 10px;font-size:11px;font-weight:600;color:#a8a8a8;
          text-transform:uppercase;letter-spacing:.8px;display:flex;align-items:center;gap:6px;
          cursor:pointer;user-select:none;background:#252525;}
  .sec h3:hover{background:#2b2b2b;}
  .sec h3 .tri{display:inline-block;width:8px;font-size:9px;color:#7a7a7a;transition:transform .15s;}
  .sec.collapsed h3 .tri{transform:rotate(-90deg);}
  .sec .body{padding:6px 10px 10px;border-top:1px solid #2a2a2a;}
  .sec.collapsed .body{display:none;}
  .sec h3 .badge{margin-left:auto;font-size:9px;color:#4a90d9;letter-spacing:0;}
  .cbtn{flex:1;padding:4px 0;font-size:11px;background:#262626;border:1px solid #3a3a3a;
        border-radius:3px;color:#bcbcbc;cursor:pointer;}
  .cbtn:hover,.mbtn:hover{background:#333;border-color:#4a4a4a;color:#fff;}
  .mbtn{flex:1 1 0;min-width:0;padding:5px 0;font-size:11px;background:#262626;
        border:1px solid #3a3a3a;border-radius:3px;color:#bcbcbc;cursor:pointer;
        white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .mbtn.on{background:#1f3a55;border-color:#4a90d9;color:#fff;}
  .body{padding:4px 10px 10px;}
  .preset{padding:5px 8px;border-radius:3px;color:#bdbdbd;cursor:pointer;}
  .preset:hover{background:#333;color:#fff;}
  .preset.on{background:#1f3a55;color:#fff;}
  .thumbrow{display:flex;flex-wrap:wrap;gap:6px;padding:2px 0 4px;}
  .thumbrow div{width:100%;padding:5px 8px;border-radius:3px;background:#2a2a2a;color:#bdbdbd;cursor:pointer;}
  .thumbrow div:hover{background:#343434;color:#fff;}
  select{width:100%;padding:5px;background:#1b1b1b;color:#cfcfcf;border:1px solid #3a3a3a;border-radius:3px;}

  /* 画布 */
  .canvas{grid-area:canvas;background:var(--canvas);display:flex;align-items:center;
          justify-content:center;overflow:hidden;position:relative;}
  .canvas img{max-width:100%;max-height:100%;}
  .hint{color:#5a5a5a;font-size:13px;text-align:center;line-height:1.9;}
  .zoombar{position:absolute;right:12px;bottom:12px;display:flex;align-items:center;gap:2px;
           background:rgba(30,30,30,.92);border:1px solid #3a3a3a;border-radius:6px;
           padding:2px;z-index:8;}
  .zoombar button{width:26px;height:24px;border:0;background:transparent;color:#cfcfcf;
                  font-size:14px;cursor:pointer;border-radius:4px;}
  .zoombar button:hover{background:#3a3a3a;color:#fff;}
  .zoombar span{min-width:44px;text-align:center;font-size:11px;color:#c8c8c8;
                font-variant-numeric:tabular-nums;cursor:pointer;}
  .zoombar .fit{width:auto;padding:0 8px;font-size:11px;}

  /* 右侧 */
  .right{grid-area:right;background:var(--panel);border-left:1px solid var(--line);
         overflow-y:auto;display:flex;flex-direction:column;}
  .right .body{padding:6px 12px 12px;}
  .s{margin:0 0 9px;}
  .s .head{display:flex;justify-content:space-between;margin-bottom:1px;}
  .s .name{color:#b9b9b9;}
  .s .val{color:#9a9a9a;font-variant-numeric:tabular-nums;min-width:38px;text-align:right;}
  .dirs{display:flex;justify-content:space-between;font-size:10px;color:#6b6b6b;margin-top:1px;line-height:1;}
  .sw{height:6px;border-radius:3px;margin:3px 0 2px;border:1px solid #111;}
  input[type=range]{-webkit-appearance:none;width:100%;height:12px;background:transparent;margin:0;}
  input[type=range]::-webkit-slider-runnable-track{height:2px;background:#4a4a4a;border-radius:2px;}
  input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:10px;height:10px;
      border-radius:50%;background:#d5d5d5;margin-top:-4px;border:1px solid #111;}
  .actions{margin-top:auto;padding:10px 12px;border-top:1px solid var(--line);
           display:flex;gap:8px;background:var(--panel);}
  .actions .btn{flex:1;text-align:center;}

  /* 胶片条 */
  .film{grid-area:film;background:var(--panel);border-top:1px solid var(--line);
        display:flex;align-items:center;gap:8px;padding:8px 12px;overflow-x:auto;}
  .frame{width:76px;height:72px;background:#111;border:1px solid #3a3a3a;border-radius:3px;
         display:flex;align-items:center;justify-content:center;overflow:hidden;position:relative;}
  .frame.on{border-color:var(--accent);}
  .frame img{max-width:100%;max-height:100%;}
  .frame span{position:absolute;bottom:2px;left:4px;font-size:10px;color:#bbb;}
  .status{color:var(--dim);margin-left:auto;white-space:nowrap;}

  @media (max-width: 860px){
    body{grid-template-columns:1fr;grid-template-rows:38px 1fr auto;
         grid-template-areas:"top" "canvas" "right";}
    .left{display:none;}
    .film{display:none;}
    .right{max-height:42vh;border-left:0;border-top:1px solid var(--line);}
  }

  /* ============ 手机端（Lightroom Mobile 风格） ============ */
  #mTop, #mBar, #mSheet, #mMenu, #mCurve, #mSubBar,
  #mGrade, #mMix, #mAiCfg { display: none; }

  @media (max-width: 900px) {
    body { grid-template-columns: 1fr; grid-template-rows: 52px 1fr 58px;
           grid-template-areas: "top" "canvas" "bar"; }
    .top { display: none !important; }
    .left, .right, .film { display: none !important; }

    /* 顶栏 */
    #mTop { display: flex; grid-area: top; align-items: center; gap: 6px; padding: 0 10px;
            background: rgba(16,16,16,.86);
            -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px);
            border-bottom: 1px solid rgba(255,255,255,.08); }
    #mTop .mImport { flex: 0 0 auto; padding: 5px 10px; border-radius: 999px; border: 1px solid #4a90d9;
                     background: rgba(74,144,217,.14); color: #8ab4ff; font-size: 12px; font-weight: 600; }
    #mTop .mtitle { flex: 1 1 0; min-width: 0; text-align: center; font-size: 12px; color: #d8d8d8;
                    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #mTop .mico { width: 30px; height: 30px; border-radius: 50%; background: #232323; flex: 0 0 auto;
                  border: 1px solid #343434; color: #e2e2e2; font-size: 15px;
                  display: flex; align-items: center; justify-content: center; padding: 0; }
    #mTop .mico:active { background: #333; }
    #mTop .mico:disabled { opacity: .3; }

    /* 更多菜单 */
    #mMenu.show { display: block !important; position: fixed;
                  top: calc(52px + env(safe-area-inset-top)); right: 10px; z-index: 999;
                  background: #232323; border: 1px solid #3a3a3a; border-radius: 10px;
                  box-shadow: 0 8px 24px rgba(0,0,0,.5); overflow: hidden; }
    .mMenuItem { display: block; width: 100%; padding: 11px 18px; border: 0; background: none;
                 color: #ddd; font-size: 13px; text-align: left; }
    .mMenuItem:active { background: #333; }

    /* 底部工具条 */
    #mBar { display: flex; grid-area: bar; align-items: stretch;
            background: rgba(14,14,14,.86);
            -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px);
            border-top: 1px solid rgba(255,255,255,.08); }
    #mBar .mb { flex: 1; display: flex; flex-direction: column; align-items: center;
                justify-content: center; gap: 2px; font-size: 10px; color: #8a8a8a;
                background: none; border: 0; padding: 4px 0; }
    #mBar .mb .ic { font-size: 17px; line-height: 1; }
    #mBar .mb.on { color: #ffd54a; }

    /* 面板：固定矮高度 + 内部滚动 + 半透明 */
    #mSheet { position: fixed; left: 0; right: 0; bottom: 58px; z-index: 30;
              background: rgba(22,22,22,.78);
              -webkit-backdrop-filter: blur(18px) saturate(1.2);
              backdrop-filter: blur(18px) saturate(1.2);
              border-top: 1px solid rgba(255,255,255,.10);
              border-radius: 14px 14px 0 0;
              height: 21vh; flex-direction: column;
              padding: 8px 12px calc(10px + env(safe-area-inset-bottom));
              box-shadow: 0 -8px 30px rgba(0,0,0,.5); }
    #mSheet.show { display: flex; }
    #mSheet.coach-sheet { height:min(48vh,430px); }
    #mSheetBody { flex: 1; overflow-y: auto; -webkit-overflow-scrolling: touch; padding-bottom: 6px; }
    #mSheet .handle { width: 36px; height: 4px; border-radius: 2px; background: #555;
                      margin: 2px auto 8px; flex: 0 0 auto; }
    #mSubBar { gap: 4px; overflow-x: auto; padding: 2px 0 8px; scrollbar-width: none; flex: 0 0 auto; }
    #mSubBar.show { display: flex; }
    #mSubBar::-webkit-scrollbar { display: none; }
    .msub { flex: 0 0 auto; padding: 7px 12px; border-radius: 8px; font-size: 12px;
            background: none; border: 0; color: #999; }
    .msub.on { background: #2f2f2f; color: #fff; font-weight: 600; }

    /* 行 / 滑杆 */
    #mSheet .mrow { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
    #mSheet .mrow label { width: 62px; font-size: 12px; color: #9a9a9a; flex: 0 0 auto; }
    #mSheet .mrow input[type=range] { flex: 1; height: 24px; accent-color: #ffd54a; }
    #mSheet .mrow .val { width: 44px; text-align: right; font-size: 11px; color: #cfcfcf;
                         font-variant-numeric: tabular-nums; flex: 0 0 auto; }
    #mSheet .mh { font-size: 11px; color: #7c7c85; margin: 6px 0; }
    #mSheet .mchips { display: flex; flex-wrap: wrap; gap: 6px; padding-bottom: 6px; }
    #mSheet .mchip2 { flex: 1 1 auto; min-width: 30%; text-align: center;
                      padding: 8px 10px; border-radius: 8px; font-size: 12px;
                      background: #2a2a2a; border: 1px solid #3a3a3a; color: #c0c0c0; }
    #mSheet .mchip2.on { background: #ffd54a; border-color: #ffd54a; color: #111; font-weight: 600; }
    #mSheet .mgrid { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; }
    #mSheet .mbtn2 { flex: 1 1 auto; min-width: 58px; padding: 8px 6px; border-radius: 8px;
                     background: #262626; border: 1px solid #3a3a3a; color: #cfcfcf; font-size: 12px; }
    #mSheet .mbtn2.primary { background: #ffd54a; border-color: #ffd54a; color: #111; font-weight: 600; }
    #mSheet .mbtn2.on { background: #1f3a55; border-color: #4a90d9; color: #fff; }

    /* 彩色轨道 */
    .mrow input[type=range].cgrad { -webkit-appearance: none; appearance: none;
        height: 24px; background: transparent; }
    .mrow input[type=range].cgrad::-webkit-slider-runnable-track {
        height: 6px; border-radius: 3px;
        background: linear-gradient(90deg, var(--c1), var(--c2)); }
    .mrow input[type=range].cgrad::-webkit-slider-thumb {
        -webkit-appearance: none; width: 20px; height: 20px; border-radius: 50%;
        background: #fff; border: 2px solid #111; margin-top: -7px;
        box-shadow: 0 1px 4px rgba(0,0,0,.6); }

    .zoombar { display: none !important; }


    /* 曲线打开时隐藏其它界面 */
    body.curve-open #mTop,
    body.curve-open #mBar,
    body.curve-open #mSheet,
    body.curve-open #mMenu { display: none !important; }
    body.curve-open #canvas { grid-area: canvas; }

    /* 曲线：透明浮层 + 正方形 */
    #mCurve { position: fixed; inset: 0; z-index: 60; background: transparent;
              flex-direction: column; pointer-events: none; }
    #mCurve.show { display: flex; }
    #mCurve .mcTop { display: flex; align-items: center; padding: 12px 16px;
                     color: #fff; text-shadow: 0 1px 4px rgba(0,0,0,.8); pointer-events: auto; }
    #mCurve .mcTop .t { flex: 1; font-size: 15px; }
    #mCurve .mcTop button { padding: 7px 18px; border-radius: 999px;
                            border: 1px solid rgba(255,255,255,.6);
                            background: rgba(0,0,0,.35); color: #fff; font-size: 13px; }
    #mCurve .mcStage { flex: 1; display: flex; align-items: flex-start; justify-content: center;
                       padding-top: 19vh; pointer-events: auto; }
    #mCurve canvas { width: min(80vw, 52vh); height: min(80vw, 52vh);
                     background: rgba(0,0,0,.28); border-radius: 6px; touch-action: none; }
    #mCurve .mcBottom { display: flex; align-items: center; justify-content: space-around;
                        padding: 12px 10px calc(16px + env(safe-area-inset-bottom));
                        background: rgba(0,0,0,.55); pointer-events: auto; }
    #mCurve .mcCh { width: 30px; height: 30px; border-radius: 50%;
                    border: 2px solid rgba(255,255,255,.5); background: transparent; }
    #mCurve .mcCh.on { border-color: #fff; box-shadow: 0 0 0 3px rgba(255,255,255,.28); }
    #mCurve .mcCh[data-ch="rgb"] { background: #fff; }
    #mCurve .mcCh[data-ch="r"] { background: #ff4d4d; border-color: #ff4d4d; }
    #mCurve .mcCh[data-ch="g"] { background: #3ddc63; border-color: #3ddc63; }
    #mCurve .mcCh[data-ch="b"] { background: #3d8bfd; border-color: #3d8bfd; }
    #mCurve .mcReset { width: 32px; height: 32px; border-radius: 50%;
                       border: 1px solid rgba(255,255,255,.5);
                       background: transparent; color: #fff; font-size: 15px; }
  }

  /* ==== 颜色分级 / 混色 浮层（移动端） ==== */
  @media (max-width: 900px) {
    #mGrade, #mMix { display: none; position: fixed; inset: 0; z-index: 61;
                     background: transparent; flex-direction: column; pointer-events: none; }
    #mGrade.show, #mMix.show { display: flex; }
    body.grade-open #mTop, body.grade-open #mBar, body.grade-open #mSheet,
    body.grade-open #mMenu, body.grade-open #mCurve,
    body.mix-open #mTop, body.mix-open #mBar, body.mix-open #mSheet,
    body.mix-open #mMenu, body.mix-open #mCurve { display: none !important; }

    #mGrade .mcTop, #mMix .mcTop { display: flex; align-items: center; padding: 12px 16px;
                                   color: #fff; text-shadow: 0 1px 4px rgba(0,0,0,.8);
                                   pointer-events: auto; }
    #mGrade .mcTop .t, #mMix .mcTop .t { flex: 1; font-size: 15px; }
    #mGrade .mcTop button, #mMix .mcTop button {
      padding: 7px 18px; border-radius: 999px; border: 1px solid rgba(255,255,255,.6);
      background: rgba(0,0,0,.35); color: #fff; font-size: 13px; }

    #mGrade .mcTabs, #mMix .mcTabs { display: flex; gap: 8px; padding: 0 16px 8px;
                                     pointer-events: auto; overflow-x: auto; }
    .gtab { padding: 6px 14px; border-radius: 999px; font-size: 12px;
            background: rgba(0,0,0,.4); color: #ccc; border: 1px solid rgba(255,255,255,.25); }
    .gtab.on { background: #fff; color: #111; border-color: #fff; font-weight: 600; }

    #mGrade .mcStage { flex: 1; display: flex; align-items: center; justify-content: center;
                       pointer-events: auto; padding-top: 10vh; }
    #mGrade canvas { width: min(70vw, 44vh); height: min(70vw, 44vh); border-radius: 50%;
                     touch-action: none; box-shadow: 0 0 0 1px rgba(255,255,255,.18); }
    #mGrade .mcBottom { display: flex; align-items: center; gap: 8px;
                        padding: 10px 12px calc(16px + env(safe-area-inset-bottom));
                        background: rgba(0,0,0,.55); pointer-events: auto; }
    #mGrade .mrow { display: flex; align-items: center; gap: 8px; flex: 1; }
    #mGrade .mrow label { color: #bbb; font-size: 12px; width: 40px; }
    #mGrade .mrow .val { color: #eee; font-size: 11px; width: 34px; text-align: right; }
    #mGrade input[type=range] { flex: 1; accent-color: #fff; }
    #mGrade .mcReset { width: 32px; height: 32px; border-radius: 50%;
                       border: 1px solid rgba(255,255,255,.5); background: transparent;
                       color: #fff; font-size: 15px; }

    #mMix { background: rgba(0,0,0,.72); }
    #mMix .mcMixChips { display: flex; gap: 6px; padding: 4px 14px 10px; overflow-x: auto; }
    .mmchip { flex: 0 0 auto; padding: 6px 12px; border-radius: 999px; font-size: 12px;
              background: rgba(255,255,255,.12); color: #ddd; border: 1px solid rgba(255,255,255,.15); }
    .mmchip.on { background: #fff; color: #111; font-weight: 600; }
    #mMixBody { padding: 6px 16px 0; pointer-events: auto; }
    #mMixBody .mrow { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
    #mMixBody label { width: 54px; color: #bbb; font-size: 12px; }
    #mMixBody input[type=range] { flex: 1; accent-color: #fff; }
    #mMixBody .val { width: 40px; text-align: right; color: #eee; font-size: 11px; }
  }

  /* ==== 分级/混色：底部半透明浮层，实时看得到照片 ==== */
  @media (max-width: 900px) {
    #mGrade, #mMix { justify-content: flex-end; background: transparent; }
    #mGrade .mcTop, #mMix .mcTop {
      position: absolute; top: 0; left: 0; right: 0;
      background: linear-gradient(rgba(0,0,0,.6), rgba(0,0,0,0));
      padding-top: 14px; }
    #mGrade .mcTabs { background: rgba(18,18,18,.78);
                      -webkit-backdrop-filter: blur(16px); backdrop-filter: blur(16px);
                      padding-top: 10px; margin-top: auto; }
    #mGrade .mcStage { flex: 0 0 auto; padding: 12px 0 6px;
                       background: rgba(18,18,18,.78);
                       -webkit-backdrop-filter: blur(16px); backdrop-filter: blur(16px); }
    #mGrade .mcBottom { background: rgba(18,18,18,.9);
                        -webkit-backdrop-filter: blur(16px); backdrop-filter: blur(16px); }
    #mGrade canvas { width: min(56vw, 30vh); height: min(56vw, 30vh); }

    #mMix { background: transparent; }
    #mMix .mcTabs, #mMix .mcMixChips { margin-top: auto;
      background: rgba(18,18,18,.78);
      -webkit-backdrop-filter: blur(16px); backdrop-filter: blur(16px);
      padding-top: 10px; padding-bottom: 10px; }
    #mMixBody { background: rgba(18,18,18,.9);
                -webkit-backdrop-filter: blur(16px); backdrop-filter: blur(16px);
                padding-bottom: calc(18px + env(safe-area-inset-bottom)); }
  }

  /* 混色：纯色圆点 + 彩色滑杆 */
  @media (max-width: 900px) {
    #mMix .mcMixChips { justify-content: space-between; padding: 10px 14px; gap: 0; }
    .mmchip { width: 34px; height: 34px; padding: 0; border-radius: 50%;
              border: 2px solid transparent; background: #333; flex: 0 0 auto;
              box-shadow: inset 0 0 0 1px rgba(255,255,255,.15); }
    .mmchip.on { border-color: #fff; box-shadow: 0 0 0 2px rgba(255,255,255,.35); }
    .mmchip span { display: none; }

    #mMixBody input[type=range].cgrad,
    #mGrade input[type=range].cgrad { -webkit-appearance: none; appearance: none;
        height: 26px; background: transparent; }
    #mMixBody input[type=range].cgrad::-webkit-slider-runnable-track,
    #mGrade input[type=range].cgrad::-webkit-slider-runnable-track {
        height: 6px; border-radius: 3px;
        background: linear-gradient(90deg, var(--c1), var(--c2)); }
    #mMixBody input[type=range].cgrad3::-webkit-slider-runnable-track {
        height: 6px; border-radius: 3px;
        background: linear-gradient(90deg, var(--c1), var(--c2), var(--c3)); }
    #mMixBody input[type=range].cgrad::-webkit-slider-thumb,
    #mMixBody input[type=range].cgrad3::-webkit-slider-thumb,
    #mGrade input[type=range].cgrad::-webkit-slider-thumb {
        -webkit-appearance: none; width: 18px; height: 18px; border-radius: 50%;
        background: #fff; border: 2px solid #111; margin-top: -6px;
        box-shadow: 0 1px 4px rgba(0,0,0,.6); }
  }

  /* ==== 分级：压缩高度 + 更透 ==== */
  @media (max-width: 900px) {
    #mGrade .mcTabs { background: rgba(12,12,12,.42);
                      -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
                      padding: 6px 14px 6px; }
    #mGrade .mcStage { background: transparent; padding: 4px 0 2px; }
    #mGrade canvas { width: min(42vw, 22vh); height: min(42vw, 22vh); }
    #mGrade .mcBottom { background: rgba(12,12,12,.5);
                        -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
                        padding: 6px 12px calc(10px + env(safe-area-inset-bottom)); }
    #mGrade .mcTop { padding-top: 10px; }
    #mGrade .mcTop .t { font-size: 14px; }
    #mGrade .gtab { padding: 5px 12px; font-size: 11px; }
  }

  /* 分级 / 混色：与分类标签区分 */
  @media (max-width: 900px) {
    .msub.action {
      background: rgba(255,213,74,.16);
      border: 1px solid rgba(255,213,74,.45);
      color: #ffd54a;
      font-weight: 600;
      border-radius: 999px;
      padding: 6px 14px;
      margin-left: 4px;
    }
    .msub.action:active { background: rgba(255,213,74,.3); }
  }

  /* 改动标记：小圆点 */
  @media (max-width: 900px) {
    .hasdot { position: relative; }
    .hasdot::after {
      content: ''; position: absolute; top: 2px; right: 2px;
      width: 5px; height: 5px; border-radius: 50%;
      background: #ffd54a; box-shadow: 0 0 3px rgba(255,213,74,.8);
    }
    #mBar .mb { position: relative; }
    #mBar .mb.hasdot::after { top: 6px; right: calc(50% - 16px); }
  }

  /* 面板从下往上弹出 */
  @keyframes mSlideUp {
    from { transform: translateY(26%); opacity: 0; }
    to   { transform: translateY(0); opacity: 1; }
  }
  @keyframes mFadeIn {
    from { opacity: 0; }
    to   { opacity: 1; }
  }
  @media (max-width: 900px) {
    #mSheet.show { animation: mSlideUp .34s cubic-bezier(.22,.8,.24,1); }
    /* 用第二个同名动画，保证切换时能重新播放 */
    @keyframes mSlideUp2 {
      from { transform: translateY(30%); opacity: .35; }
      to   { transform: translateY(0); opacity: 1; }
    }
    #mSheet.anim { animation: mSlideUp2 .34s cubic-bezier(.22,.8,.24,1); }
    #mGrade.show, #mMix.show { animation: mSlideUp .36s cubic-bezier(.22,.8,.24,1); }
    #mCurve.show { animation: mFadeIn .22s ease-out; }
    #mSheetBody .mrow { animation: mFadeIn .24s ease-out; }
  }

  @keyframes mSlideDown {
    from { transform: translateY(0); opacity: 1; }
    to   { transform: translateY(30%); opacity: 0; }
  }
  @media (max-width: 900px) {
    #mSheet.closing { animation: mSlideDown .24s ease-in forwards; pointer-events: none; }
    #mGrade.closing, #mMix.closing { animation: mSlideDown .24s ease-in forwards; pointer-events: none; }
  }

  @media (max-width: 900px) {
    #mAiCfg { display: none; position: fixed; inset: 0; z-index: 62; flex-direction: column;
              background: rgba(14,14,14,.96); }
    #mAiCfg.show { display: flex; }
    #mAiCfg .mcTop { display: flex; align-items: center; padding: 12px 16px; color: #eee; }
    #mAiCfg .mcTop .t { flex: 1; font-size: 15px; }
    #mAiCfg .mcTop button { padding: 7px 18px; border-radius: 999px;
      border: 1px solid rgba(255,255,255,.5); background: transparent; color: #eee; font-size: 13px; }
  }

  /* ===== AI 设置：桌面 + 手机 ===== */
  .cfgMask {
    position: fixed; inset: 0; z-index: 90; display: none;
    align-items: center; justify-content: center;
    background: rgba(0,0,0,.58);
    -webkit-backdrop-filter: blur(5px); backdrop-filter: blur(5px);
  }
  .cfgMask.show { display: flex; animation: cfgFade .16s ease-out; }
  @keyframes cfgFade { from { opacity: 0; } to { opacity: 1; } }

  .cfgCard {
    width: 380px; max-width: calc(100vw - 32px);
    background: #1b1b1e; border: 1px solid #2e2e34;
    border-radius: 16px; padding: 22px;
    box-shadow: 0 24px 70px rgba(0,0,0,.65), inset 0 1px 0 rgba(255,255,255,.04);
    animation: cfgPop .22s cubic-bezier(.2,.8,.2,1);
  }
  @keyframes cfgPop {
    from { transform: translateY(10px) scale(.98); opacity: 0; }
    to   { transform: translateY(0) scale(1); opacity: 1; }
  }

  .cfgTitle {
    font-size: 15px; font-weight: 600; color: #f2f2f4;
    display: flex; align-items: center; gap: 8px;
    margin-bottom: 18px; letter-spacing: .01em;
  }
  .cfgIco {
    width: 22px; height: 22px; border-radius: 6px;
    display: inline-flex; align-items: center; justify-content: center;
    background: rgba(74,144,217,.16); color: #7fb2f0; font-size: 12px;
  }
  .cfgHead { display: flex; align-items: center; margin-bottom: 18px; }
  .cfgHead .cfgTitle { flex: 1; margin: 0; }
  .cfgDone {
    padding: 7px 16px; border-radius: 999px; border: 1px solid #3a3a42;
    background: transparent; color: #dcdce0; font-size: 13px;
  }

  .cfgField { margin-bottom: 14px; }
  .cfgField > label {
    display: block; font-size: 11px; color: #80808a;
    margin-bottom: 7px; letter-spacing: .04em;
  }
  .cfgField > input {
    width: 100%; padding: 10px 12px; font-size: 13px; color: #e9e9ec;
    background: #131316; border: 1px solid #2a2a31; border-radius: 10px;
    outline: none; transition: border-color .15s, box-shadow .15s;
  }
  .cfgField > input::placeholder { color: #55555f; }
  .cfgField > input:focus {
    border-color: #4a90d9; box-shadow: 0 0 0 3px rgba(74,144,217,.16);
  }

  .cfgSeg {
    display: flex; gap: 3px; padding: 3px;
    background: #131316; border: 1px solid #2a2a31; border-radius: 10px;
  }
  .cfgSeg button {
    flex: 1; padding: 9px 6px; border: 0; border-radius: 8px;
    background: transparent; color: #8a8a94; font-size: 13px;
    transition: background .15s, color .15s;
  }
  .cfgSeg button.on {
    background: #2b2b33; color: #fff;
    box-shadow: 0 1px 4px rgba(0,0,0,.45);
  }

  .cfgHint { font-size: 11px; color: #6b6b76; margin-top: 7px; }

  .cfgActions { display: flex; gap: 10px; margin-top: 20px; }
  .cfgBtn {
    flex: 1; padding: 11px; border-radius: 10px; font-size: 13px;
    border: 1px solid #2e2e35; background: #232329; color: #cfcfd4;
    transition: background .15s, border-color .15s;
  }
  .cfgBtn:hover { background: #2a2a31; }
  .cfgBtn.primary {
    background: #3b7dd8; border-color: #3b7dd8; color: #fff; font-weight: 600;
  }
  .cfgBtn.primary:hover { background: #4a8ce8; border-color: #4a8ce8; }

  /* 手机：全屏卡片 */
  @media (max-width: 900px) {
    .cfgMask.mobile { align-items: flex-start; background: rgba(10,10,12,.94);
                      -webkit-backdrop-filter: blur(0); backdrop-filter: blur(0); }
    .cfgMask.mobile .cfgCard {
      width: 100%; max-width: none; height: 100%;
      border: 0; border-radius: 0; box-shadow: none;
      padding: calc(18px + env(safe-area-inset-top)) 18px 24px;
      animation: cfgPop .22s cubic-bezier(.2,.8,.2,1);
    }
    .cfgMask.mobile .cfgField { margin-bottom: 16px; }
    .cfgMask.mobile .cfgField > input { padding: 12px; font-size: 15px; }
    .cfgMask.mobile .cfgSeg button { padding: 11px 6px; font-size: 14px; }
  }
</style></head>
<body>

<div class="top">
  <div class="brand">影野<span>.</span></div>
  <div class="file" id="filename">未选择文件</div>
  <button class="yyLaunch" type="button">▥ 工作台</button>
  <button class="btn" id="pick">选图</button>
  <button class="btn icon" id="undo" title="撤销（Ctrl+Z）">↶</button>
  <button class="btn icon" id="redo" title="重做（Ctrl+Shift+Z）">↷</button>
  <button class="btn" id="compare">对比</button>
  <button class="btn primary" id="save" disabled>导出</button>
  <input type="file" id="file" accept="image/*,.heic,.heif,.cr2,.cr3,.nef,.arw,.dng,.raf,.orf,.rw2" style="display:none">
</div>

<aside class="left">
  <div class="sec"><h3>效果直方图</h3><canvas id="yyMini" width="512" height="132" title="打开工作台"></canvas></div>
  <div class="sec"><h3>预设</h3><div class="body" id="presets"></div></div>
  <div class="sec"><h3>风格 LUT</h3>
    <div class="body">
      <select id="lut"><option value="">无</option></select>
      <div class="s" style="margin-top:8px">
        <div class="head"><span class="name">强度</span><span class="val" id="lv">80%</span></div>
        <input type="range" id="lutStrength" min="0" max="100" value="80">
      </div>
    </div>
  </div>
  <div class="sec"><h3>导出设置</h3>
    <div class="body">
      <select id="fmt">
        <option value="png">PNG · 无损（8 位）</option>
        <option value="png16">PNG · 16 位</option>
        <option value="tiff16">TIFF · 16 位</option>
        <option value="jpeg">JPEG · 有损</option>
        <option value="webp">WebP · 无损</option>
        <option value="webp_lossy">WebP · 有损（小体积）</option>
      </select>
      <label style="display:block;margin-top:8px;font-size:11px" title="首次运行可能需要编译内核；不支持时自动使用 CPU"><input type="checkbox" id="gpuNoise"> OpenCL 噪声分析</label>
      <label id="gpsRow" style="display:none;margin-top:8px"><input type="checkbox" id="keepGps"> 保留原图 GPS 位置</label>
      <div class="s" id="qualityRow" style="margin-top:8px;display:none">
        <div class="head"><span class="name">导出质量</span><span class="val" id="qv">95</span></div>
        <input type="range" id="quality" min="60" max="100" value="95">
      </div>
    </div>
  </div>
  <div class="sec"><h3>✦ AI 修图 <span id="aiCfgBtn" style="margin-left:auto;cursor:pointer;color:#6b6b6b;font-size:13px">⚙</span></h3>
    <div class="body">
      <div id="coachDesktop"></div>
      <div id="aiReason" style="color:#7c8798;font-size:10px;margin-top:6px;line-height:1.5"></div>
    </div>
  </div>
</aside>

<div class="canvas" id="canvas">
  <div id="canvasView" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;overflow:hidden">
    <div class="hint"><svg class="yyMark" viewBox="0 0 68 56" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="62" height="47" rx="9"/><circle cx="46" cy="18" r="5"/><path d="M4 42 22 21 40 42M30 31 37 25 61 50M14 31 22 33 26 26"/></svg><div class="yyWelcome">影野 · 风景调色</div><button id="yyStart">选择照片</button><span>也可拖入照片 · 在本机处理</span></div>
  </div>
  <div class="zoombar" id="zoombar">
    <button id="zoomOut" title="缩小">−</button>
    <span id="zoomVal" title="点击适应窗口">100%</span>
    <button id="zoomIn" title="放大">+</button>
    <button class="fit" id="zoomFit" title="适应窗口">适应</button>
  </div>
</div>

<aside class="right" id="right"></aside>

<div class="film" id="film"><div class="status" id="status">就绪</div></div>

<script>
/*__PHOTO_COACH__*/
/*__STUDIO__*/
const $ = id => document.getElementById(id);
let picked=null, beforeUrl=null, afterUrl=null, showingBefore=false;
let studio, referenceLook=null, photoSeq=0;
let imageKey=null, previewBusy=false, previewPending=false, previewTimer=null;
const history=[];
let histIdx = -1;

const P = { exposure:0, contrast:0, highlights:0, shadows:0, whites:0, blacks:0,
            temp:0, tint:0, vibrance:0, saturation:0, clarity:0, dehaze:0,
            vignette:0, grain:0, sharpness:0, denoise:0, chromaNR:0, edgeBoost:0, lensLight:0, fadeFilm:0,
            split_teal:0, split_magenta:0, split_orange:0,
            face_smooth:0, face_slim:0, face_eyes:0, face_nose:0 };
['red','orange','yellow','green','aqua','blue','purple','magenta'].forEach(c=>{
  P[c+'_hue']=0; P[c+'_sat']=0; P[c+'_lum']=0;
});

const GROUPS = [
  ['基本', [
    ['exposure','曝光',-1,1,0.05,2],['contrast','对比度',-100,100,1,0],
    ['highlights','高光',-100,100,1,0],['shadows','阴影',-100,100,1,0],
    ['whites','白色',-100,100,1,0],['blacks','黑色',-100,100,1,0],
  ]],
  ['白平衡', [['temp','色温',-100,100,1,0],['tint','色调',-100,100,1,0]]],
  ['偏好', [['vibrance','自然饱和度',-100,100,1,0],['saturation','饱和度',-100,100,1,0]]],
  ['效果', [['clarity','清晰度',-100,100,1,0],['dehaze','去雾',-100,100,1,0],
            ['denoise','降噪',0,100,1,0],['vignette','暗角',-100,100,1,0],
            ['grain','颗粒',0,100,1,0],['sharpness','锐化',0,100,1,0],
            ['chromaNR','彩噪抑制',0,100,1,0],['edgeBoost','边缘锐化',0,100,1,0],['lensLight','暗角补偿',0,100,1,0],['fadeFilm','胶片褪色',0,100,1,0],
            ['split_teal','阴影·青',0,100,1,0],['split_magenta','高光·洋红',0,100,1,0],
            ['split_orange','高光·橙',0,100,1,0]]],
  ['HSL 分色', [
    ['red_hue','红·色相',-100,100,1,0],['red_sat','红·饱和',-100,100,1,0],['red_lum','红·明度',-100,100,1,0],
    ['orange_hue','橙·色相',-100,100,1,0],['orange_sat','橙·饱和',-100,100,1,0],['orange_lum','橙·明度',-100,100,1,0],
    ['yellow_hue','黄·色相',-100,100,1,0],['yellow_sat','黄·饱和',-100,100,1,0],['yellow_lum','黄·明度',-100,100,1,0],
    ['green_hue','绿·色相',-100,100,1,0],['green_sat','绿·饱和',-100,100,1,0],['green_lum','绿·明度',-100,100,1,0],
    ['aqua_hue','青·色相',-100,100,1,0],['aqua_sat','青·饱和',-100,100,1,0],['aqua_lum','青·明度',-100,100,1,0],
    ['blue_hue','蓝·色相',-100,100,1,0],['blue_sat','蓝·饱和',-100,100,1,0],['blue_lum','蓝·明度',-100,100,1,0],
    ['purple_hue','紫·色相',-100,100,1,0],['purple_sat','紫·饱和',-100,100,1,0],['purple_lum','紫·明度',-100,100,1,0],
    ['magenta_hue','品红·色相',-100,100,1,0],['magenta_sat','品红·饱和',-100,100,1,0],['magenta_lum','品红·明度',-100,100,1,0],
  ]],
];

const PRESETS = ['暖阳负片','冷杉反转片','银盐灰阶','日系清新','黄昏暖调','电影感','胶片质感','天空更蓝','去灰通透','暗部提亮','黑白'];

/* 折叠状态：存 localStorage，重开页面还记得 */
let OPEN = JSON.parse(localStorage.getItem('panelOpen') || '{}');

function saveOpen(){
  localStorage.setItem('panelOpen', JSON.stringify(OPEN));
}

function buildPanels(){
  const root = $('right');
  root.innerHTML = '';

  const bar = document.createElement('div');
  bar.style.cssText = 'display:flex;gap:6px;padding:6px 10px;border-bottom:1px solid #2a2a2a';
  bar.innerHTML = '<button class="btn" id="expandAll" style="flex:1;font-size:11px;padding:4px">全部展开</button>' +
                  '<button class="btn" id="collapseAll" style="flex:1;font-size:11px;padding:4px">全部收起</button>' +
                  '<button class="btn" id="reset" style="flex:0 0 64px;font-size:11px;padding:4px">重置</button>';
  root.appendChild(bar);

  GROUPS.forEach(([title, items], gi) => {
    const sec = document.createElement('div');
    const isOpen = OPEN[title] === true;
    sec.className = 'sec' + (isOpen ? '' : ' collapsed');
    sec.innerHTML = '<h3><span class="tri">▼</span>' + title +
      '<span class="badge" style="display:none">●</span></h3><div class="body"></div>';
    const head = sec.querySelector('h3');
    head.onclick = () => {
      sec.classList.toggle('collapsed');
      OPEN[title] = !sec.classList.contains('collapsed');
      saveOpen();
    };
    head.ondblclick = (e) => {
      e.preventDefault();
      // PS 行为：双击只展开这一组，其它全收
      GROUPS.forEach(g => { OPEN[g[0]] = (g[0] === title); });
      saveOpen();
      buildPanels();
    };
    const body = sec.querySelector('.body');
    items.forEach(([key,label,min,max,step,dec]) => {
      const row = document.createElement('div');
      row.className = 's';
      const dir = dirsFor(key);
      const sw = swatchFor(key);
      const swHtml = sw
        ? '<div class="sw" style="background:linear-gradient(90deg,' + sw[0] + ',' + sw[1] + ')"></div>'
        : '';
      const dirHtml = (dir ? '<div class="dirs"><span>' + dir[0] + '</span><span>' + dir[1] + '</span></div>' : '') ;
      const tgt0 = targetParams();
      const cur0 = Number(tgt0[key] || 0);
      row.innerHTML = '<div class="head"><span class="name">' + label +
        '</span><span class="val" id="v_' + key + '">' + fmt(cur0,dec) + '</span></div>' +
        '<input type="range" id="r_' + key + '" min="' + min + '" max="' + max +
        '" step="' + step + '" value="' + cur0 + '">' + swHtml + dirHtml;
      body.appendChild(row);
      row.querySelector('input').oninput = e => {
        const t = targetParams();
        t[key] = Number(e.target.value);
        $('v_' + key).textContent = fmt(t[key], dec);
        refreshBadges();
        schedulePreview();
      };
    });
    root.appendChild(sec);
  });

  // 曲线分组（PS 风格：独立栏目，可折叠）
  (function buildCurveSec(){
    if (document.getElementById('curveSec')) return;
    const sec = document.createElement('div');
    const isOpen = OPEN['曲线'] === true;
    sec.className = 'sec' + (isOpen ? '' : ' collapsed');
    sec.id = 'curveSec';
    sec.innerHTML = '<h3><span class="tri">▼</span>曲线' +
      '<span class="badge" id="curveBadge" style="display:none">●</span></h3>' +
      '<div class="body">' +
      '<div style="display:flex;gap:4px;margin-bottom:6px">' +
      '<button class="cbtn" data-ch="rgb">RGB</button>' +
      '<button class="cbtn" data-ch="r" style="color:#e05656">R</button>' +
      '<button class="cbtn" data-ch="g" style="color:#4fbf5f">G</button>' +
      '<button class="cbtn" data-ch="b" style="color:#5a8fe0">B</button>' +
      '</div>' +
      '<canvas id="curveCanvas" width="180" height="180" ' +
      'style="width:100%;background:#111;border:1px solid #333;border-radius:3px;display:block;' +
      'cursor:crosshair;touch-action:none"></canvas>' +
      '<button class="btn" id="curveReset" style="width:100%;margin-top:6px;font-size:11px;padding:4px">重置当前通道</button>' +
      '</div>';
    const head = sec.querySelector('h3');
    head.onclick = () => {
      sec.classList.toggle('collapsed');
      OPEN['曲线'] = !sec.classList.contains('collapsed');
      saveOpen();
    };
    head.ondblclick = (e) => {
      e.preventDefault();
      GROUPS.forEach(g => { OPEN[g[0]] = (g[0] === '曲线'); });
      OPEN['曲线'] = true;
      saveOpen();
      buildPanels();
    };
    root.appendChild(sec);
  })();

  // 记录分组与参数关系，用来显示「已调整」圆点
  PANEL_KEYS = {};
  GROUPS.forEach(([title, items]) => { PANEL_KEYS[title] = items.map(it => it[0]); });
  refreshBadges();

  $('reset').onclick = () => {
    clearPhotoEdits();
    buildPanels();
    schedulePreview();
  };

  buildMaskPanel();
  overlaySetup();
  overlayBind();
  overlaySync();
  curveCanvasSetup();
  zoomBind();

  const ex = $('expandAll'), co = $('collapseAll');
  if (ex) ex.onclick = () => { GROUPS.forEach(g => OPEN[g[0]] = true); saveOpen(); buildPanels(); };
  if (co) co.onclick = () => { GROUPS.forEach(g => OPEN[g[0]] = false); saveOpen(); buildPanels(); };
}

let PANEL_KEYS = {};

function refreshBadges(){
  const secs = $('right').querySelectorAll('.sec');
  let i = 0;
  GROUPS.forEach(([title]) => {
    const sec = secs[i++];
    if (!sec) return;
    const keys = PANEL_KEYS[title] || [];
    const dirty = keys.some(k => Math.abs(Number(P[k] || 0)) > 0.001);
    const badge = sec.querySelector('.badge');
    if (badge) badge.style.display = dirty ? '' : 'none';
  });
}

function fmt(v, dec){ return dec ? Number(v).toFixed(2) : Math.round(v); }

/* 颜色/亮度参数的两端偏向，照 PS 习惯标在滑杆下面 */
const DIRS = {
  exposure:   ['暗', '亮'],
  contrast:   ['柔', '硬'],
  highlights: ['压暗', '提亮'],
  shadows:    ['压暗', '提亮'],
  whites:     ['收', '扩'],
  blacks:     ['压死', '抬黑'],
  temp:       ['冷（蓝）', '暖（黄）'],
  tint:       ['绿', '品红'],
  vibrance:   ['柔和', '鲜艳'],
  saturation: ['灰', '艳'],
  clarity:    ['柔', '锐'],
  dehaze:     ['雾', '通透'],
  denoise:    ['少', '多'],
  split_teal:    ['无', '青'],
  split_magenta: ['无', '洋红'],
  split_orange:  ['无', '橙'],
  vignette:   ['亮角', '暗角'],
  grain:      ['干净', '颗粒'],
  sharpness:  ['软', '锐'],
};

/* 色块：滑杆两端的实际颜色，比文字直观 */
const BASE_COLORS = {
  red:'#e53935', orange:'#fb8c00', yellow:'#fdd835', green:'#43a047',
  aqua:'#00acc1', blue:'#1e88e5', purple:'#8e24aa', magenta:'#d81b60'
};
const HUE_ORDER = ['red','orange','yellow','green','aqua','blue','purple','magenta'];

const SWATCH = {
  exposure:   ['#111111', '#f0f0f0'],
  contrast:   ['#3a3a3a', '#dcdcdc'],
  highlights: ['#202020', '#f5f5f5'],
  shadows:    ['#131313', '#d6d6d6'],
  whites:     ['#333333', '#ffffff'],
  blacks:     ['#000000', '#4a4a4a'],
  temp:       ['#2b6cff', '#ffd23b'],
  tint:       ['#3fbf5f', '#d94fbf'],
  vibrance:   ['#8f8f8f', '#e0562f'],
  saturation: ['#8a8a8a', '#e14b4b'],
  clarity:    ['#2e2e2e', '#cfcfcf'],
  dehaze:     ['#9aa3ad', '#2b6a9c'],
  denoise:    ['#7a7a7a', '#e6e6e6'],
  split_teal:    ['#3a3a3a', '#00e5ff'],
  split_magenta: ['#3a3a3a', '#ff2bd6'],
  split_orange:  ['#3a3a3a', '#ff9a3c'],
  vignette:   ['#cfcfcf', '#101010'],
  grain:      ['#3a3a3a', '#bdbdbd'],
  sharpness:  ['#3a3a3a', '#e0e0e0'],
};

function swatchFor(key){
  if (SWATCH[key]) return SWATCH[key];
  if (key.endsWith('_hue') || key.endsWith('_sat') || key.endsWith('_lum')) {
    const base = key.split('_')[0];
    const color = BASE_COLORS[base] || '#888';
    if (key.endsWith('_sat')) return ['#8f8f8f', color];
    if (key.endsWith('_lum')) return ['#1a1a1a', color];
    const idx = HUE_ORDER.indexOf(base);
    const left = BASE_COLORS[HUE_ORDER[(idx - 1 + 8) % 8]];
    const right = BASE_COLORS[HUE_ORDER[(idx + 1) % 8]];
    return [left, right];
  }
  return null;
}

function dirsFor(key){
  if (DIRS[key]) return DIRS[key];
  if (key.endsWith('_hue')) return ['← 偏一档', '偏一档 →'];
  if (key.endsWith('_sat')) return ['灰', '艳'];
  if (key.endsWith('_lum')) return ['暗', '亮'];
  return null;
}

function buildPresets(){
  const box = $('presets'); box.innerHTML='';
  PRESETS.forEach(name => {
    const d = document.createElement('div');
    d.className='preset'; d.textContent = name;
    d.onclick = () => applyPreset(name, d);
    box.appendChild(d);
  });
}

/* 像 Lightroom 一样：选中预设 = 把参数写进右侧滑杆 */
async function applyPreset(name, el){
  try{
    const res = await fetch('/api/style', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ name })
    });
    const d = await res.json();
    if (!d.ok) throw new Error(d.error || '读取失败');

    Object.keys(P).forEach(k => { P[k] = 0; });
    Object.entries(d.params || {}).forEach(([k, v]) => {
      if (k in P) P[k] = v;
    });

    document.querySelectorAll('#presets .preset').forEach(x => x.classList.remove('on'));
    if (el) el.classList.add('on');

    buildPanels();
    schedulePreview();
    $('status').textContent = '预设：' + name;
  }catch(err){
    $('status').textContent = '预设失败：' + err.message;
  }
}


fetch('/api/luts').then(r=>r.json()).then(d=>{
  const sel=$('lut');
  (d.luts||[]).forEach(n=>{
    const o=document.createElement('option'); o.value=n; o.textContent=n; sel.appendChild(o);
  });
});

$('fmt').onchange = () => {
  const f = $('fmt').value;
  $('gpsRow').style.display = f === 'jpeg' ? 'block' : 'none';
  $('qualityRow').style.display = (f === 'jpeg' || f === 'webp_lossy') ? '' : 'none';
};
$('quality').oninput = e => { $('qv').textContent = e.target.value; };

$('lutStrength').oninput = e => {
  const v = Number(e.target.value);
  $('lv').textContent = v + '%';
};

const b64 = buf => {
  const bytes=new Uint8Array(buf); let s=''; const chunk=0x8000;
  for(let i=0;i<bytes.length;i+=chunk) s+=String.fromCharCode.apply(null, bytes.subarray(i,i+chunk));
  return btoa(s);
};

$('pick').onclick = ()=> $('file').click();
$('file').onchange = e => {
  const f=e.target.files[0]; e.target.value='';
  if(f)openPhoto(f);
};
function openPhoto(f){
  studio.leave();
  if(picked){clearPhotoEdits();buildPanels();}
  const seq=++photoSeq;
  if(beforeUrl) URL.revokeObjectURL(beforeUrl);
  beforeUrl=null; $('save').disabled=true;
  imageKey=null; afterUrl=null; history.length=0; histIdx=-1; updateHistoryButtons();
  coach.photo(null);
  const r=new FileReader();
  r.onload=async ()=>{
    if(seq!==photoSeq) return;
    const data=b64(r.result);
    picked={name:f.name,data};
    $('keepGps').checked = false;
    const mobileGps = $('mobileGps');
    if (mobileGps) mobileGps.checked = false;
    beforeUrl=URL.createObjectURL(f);
    showImage(beforeUrl, false);
    $('filename').textContent=f.name;
    $('save').disabled=true;
    $('status').textContent='上传中…';
    const frame=document.createElement('div');
    frame.className='frame on';
    frame.innerHTML='<img src="'+beforeUrl+'"><span>原图</span>';
    $('film').innerHTML=''; $('film').appendChild(frame);
    const st=document.createElement('div'); st.className='status'; st.id='status';
    st.textContent='上传中…'; $('film').appendChild(st);

    try{
      const res=await fetch('/api/upload',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({name:f.name,data})});
      const d=await res.json();
      if(!d.ok) throw new Error(d.error||'上传失败');
      if(seq!==photoSeq) return;
      imageKey=d.key;
      const img=new Image();
      img.onload=()=>{
        if(seq!==photoSeq) return;
        coach.photo(img);studio.open(f,img,d.key);
      };
      img.src=d.thumbnail;
      history.push({image:d.thumbnail,state:editState()});
      histIdx=0;
      updateHistoryButtons();
      schedulePreview();
      $('status').textContent='就绪 · 原图（改动后自动预览）';
    }catch(err){ $('status').textContent='出错：'+err.message; }
  };
  r.readAsArrayBuffer(f);
};

/* ---------- 局部蒙版 ---------- */
const MASKS = [];
const MASK_SLIDERS = [
  ['exposure','曝光',-1,1,0.05,2],['contrast','对比',-100,100,1,0],
  ['highlights','高光',-100,100,1,0],['shadows','阴影',-100,100,1,0],
  ['temp','色温',-100,100,1,0],['tint','色调',-100,100,1,0],['saturation','饱和度',-100,100,1,0],
  ['clarity','清晰度',-100,100,1,0],['dehaze','去雾',-100,100,1,0],
  ['sharpness','锐化',0,100,1,0],['denoise','降噪',0,100,1,0],
];
let GLOBAL_PARAMS = null;

/* 当前编辑目标：整张图片=全局 P，其他蒙版=该蒙版的 params */
function targetIsGlobal(){ const m = MASKS[activeMask]; return !m || m.type === 'all'; }
function targetParams(){ const m = MASKS[activeMask]; if (!m || m.type === 'all') return P; if (!m.params) m.params = {}; return m.params; }
let activeMask = -1;        // -1 = 编辑全局参数
let maskSeq = 1;

function labelHtml(value){
  const span=document.createElement('span');span.textContent=value;return span.innerHTML;
}
function maskLabel(m){
  const inv = m.invert ? '（反选）' : '';
  if (m.type === 'all') return m.name;
  return m.name + ' ' + m.id + inv;
}

function selectMask(idx){
  // 离开前把当前曲线存回旧蒙版
  const prev = MASKS[activeMask];
  if (prev && prev.type !== 'all') prev.curves = cloneCurves(CURVES);

  activeMask = idx;
  const m = MASKS[idx];

  if (m && m.type !== 'all') {
    const c = m.curves ? cloneCurves(m.curves) : null;
    ['rgb','r','g','b'].forEach(k => {
      CURVES[k] = c ? c[k].map(p => [p[0], p[1]]) : [[0,0],[1,1]];
    });
  } else {
    ['rgb','r','g','b'].forEach(k => { CURVES[k] = [[0,0],[1,1]]; });
  }

  buildPanels();
  buildMaskPanel();
  overlaySync();
  flashMask(idx);
  schedulePreview();
}

/* 切换蒙版时，把选区闪 1 秒，方便确认范围 */
let flashTimer = null;
async function flashMask(idx){
  clearTimeout(flashTimer);
  const m = MASKS[idx];
  if (!m || m.type === 'all') { ovDraw(); return; }

  const ov = document.getElementById('maskOverlay');
  const img = $('canvasImg');
  if (!ov || !img) return;

  try {
    const res = await fetch('/api/mask', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ key: imageKey, masks: masksPayload() })
    });
    const d = await res.json();
    if (!d.ok) return;

    const order = MASKS.filter(x => x.type !== 'all');
    const pos = order.findIndex(x => x.id === m.id);
    const url = pos >= 0 ? d.masks[pos] : '';
    if (!url) return;

    ov.style.display = '';
    const r = img.getBoundingClientRect();
    const sr = $('canvas').getBoundingClientRect();
    ov.style.left = (r.left - sr.left) + 'px';
    ov.style.top = (r.top - sr.top) + 'px';
    ov.style.width = r.width + 'px';
    ov.style.height = r.height + 'px';
    ov.width = Math.round(r.width);
    ov.height = Math.round(r.height);
    ov.style.pointerEvents = 'none';

    const ctx = ov.getContext('2d');
    const im = new Image();
    im.onload = () => {
      ctx.clearRect(0, 0, ov.width, ov.height);
      // 红色蒙版：用选区当透明度
      const tmp = document.createElement('canvas');
      tmp.width = ov.width; tmp.height = ov.height;
      const tc = tmp.getContext('2d');
      tc.drawImage(im, 0, 0, ov.width, ov.height);
      const id = tc.getImageData(0, 0, ov.width, ov.height);
      for (let i = 0; i < id.data.length; i += 4) {
        const v = id.data[i];
        id.data[i] = 255; id.data[i+1] = 60; id.data[i+2] = 60; id.data[i+3] = v * 0.6;
      }
      tc.putImageData(id, 0, 0);
      ctx.drawImage(tmp, 0, 0);
    };
    im.src = url;

    flashTimer = setTimeout(() => { flashOn = false; overlaySync(); }, 1000);
  } catch (err) { /* 闪一下失败不影响使用 */ }
}

function syncMaskSliders(){
  if (activeMask >= 0 && MASKS[activeMask]) {
    const m = MASKS[activeMask];
    Object.keys(P).forEach(k => { P[k] = Number(m.params[k] || 0); });
  }
}

function removeMask(idx){
  MASKS.splice(idx, 1);
  if (MASKS.length === 0) activeMask = -1;
  else if (activeMask >= MASKS.length) activeMask = MASKS.length - 1;
  if (activeMask < 0) ensureDefaultMask();
  buildPanels();
  buildMaskPanel();
  overlaySync();
  flashMask(idx);
  schedulePreview();
}


const MASK_TYPES = [
  ['brush', '画笔'], ['linear', '线性'], ['radial', '径向'],
  ['sky', '天空'], ['luminance', '亮度'],
];

function ensureDefaultMask(){
  if (!MASKS.length) {
    MASKS.push({ id: 0, type: 'all', name: '整张图片', geo: {}, params: null, invert: false, brushOn: false });
    if (activeMask < 0) activeMask = 0;
  }
}

function buildMaskPanel(){
  ensureDefaultMask();
  const root = $('right');

  // 每次重建先清掉可能残留的旧区块，避免删了蒙版还留着
  ['maskAdjSec', 'maskExtraSec', 'maskOldSec'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.remove();
  });
  let bar = document.getElementById('maskBar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'maskBar';
    bar.style.cssText = 'padding:6px 8px;border-bottom:1px solid #2a2a2a;background:#202020';
    root.insertBefore(bar, root.firstChild);
  }

  // 顶部：蒙版列表 + 新建
  const chips = MASKS.map((m, i) => {
    const on = i === activeMask;
    const style = on
      ? 'background:#2a6cf0;border:1px solid #6fa3ff;color:#fff;font-weight:600;box-shadow:0 0 0 1px rgba(110,160,255,.35)'
      : 'background:#2a2a2a;border:1px solid #3a3a3a;color:#c0c0c0';
    return '<span class="mchip" data-mi="' + i + '" title="双击重命名" style="display:inline-flex;' +
      'align-items:center;gap:3px;padding:4px 8px;border-radius:999px;font-size:11px;' +
      'cursor:pointer;' + style + '">' +
      (m.type === 'all' ? '🌐 ' : '') + labelHtml(m.customName || maskLabel(m)) + '</span>';
  }).join('');

  bar.innerHTML =
    '<div style="display:flex;align-items:center;gap:4px;margin-bottom:6px">' +
      '<span style="font-size:10px;color:#7c7c85">蒙版</span>' +
      '<span style="flex:1"></span>' +
      '<button class="mbtn" id="maskAdd" style="flex:0 0 auto;padding:3px 8px">+ 新建</button>' +
    '</div>' +
    '<div style="display:flex;flex-wrap:wrap;gap:4px">' + chips + '</div>' +
    '<div id="maskTypeMenu" style="display:none;flex-wrap:wrap;gap:4px;margin-top:6px"></div>' +
    '';

  bar.querySelectorAll('[data-mi]').forEach(el => {
    const idx = Number(el.dataset.mi);
    el.onclick = () => { selectMask(idx); };
    el.ondblclick = (e) => {
      e.stopPropagation();
      const m = MASKS[idx];
      if (!m) return;
      const input = document.createElement('input');
      input.value = m.customName || maskLabel(m);
      input.style.cssText = 'width:96px;padding:2px 5px;font-size:11px;border-radius:4px;' +
        'border:1px solid #4a90d9;background:#111;color:#fff';
      const done = (ok) => {
        if (ok && input.value.trim()) m.customName = input.value.trim();
        buildMaskPanel();
      };
      input.onblur = () => done(true);
      input.onkeydown = (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); done(true); }
        if (ev.key === 'Escape') { ev.preventDefault(); done(false); }
      };
      el.replaceWith(input);
      input.focus();
      input.select();
    };
  });

  $('maskAdd').onclick = () => {
    const menu = $('maskTypeMenu');
    if (menu.style.display === 'flex') { menu.style.display = 'none'; return; }
    menu.style.display = 'flex';
    menu.innerHTML = MASK_TYPES.map(([t, n]) =>
      '<button class="mbtn" data-new="' + t + '">' + n + '</button>').join('');
    menu.querySelectorAll('[data-new]').forEach(b => {
      b.onclick = () => { addMask(b.dataset.new); menu.style.display = 'none'; };
    });
  };

  // 选中非全图蒙版时：下面所有滑杆直接作用于它（不再单独开一块）
  let adj = document.getElementById('maskAdjSec');
  if (adj) adj.remove();
  const m = MASKS[activeMask];
  if (!m || m.type === 'all') return;
  const extra = document.getElementById('maskExtraSec');
  if (extra) extra.remove();
  const sec2 = document.createElement('div');
  sec2.id = 'maskExtraSec';
  sec2.className = 'sec';
  sec2.innerHTML = '<h3><span class="tri">▼</span>' + labelHtml(m.customName || maskLabel(m)) + ' · 范围</h3><div class="body"></div>';
  const body2 = sec2.querySelector('.body');
  root.insertBefore(sec2, bar.nextSibling);

  if (m.type === 'brush') {
    const pen = document.createElement('button');
    pen.className = 'btn';
    pen.textContent = m.brushOn ? '✏️ 结束绘制' : '✏️ 开始绘制';
    pen.style.cssText = 'width:100%;font-size:11px;padding:6px;' +
      (m.brushOn ? 'background:#1f3a55;border-color:#4a90d9;color:#fff;' : '');
    pen.onclick = () => {
      m.brushOn = !m.brushOn;
      if (m.brushOn) MASKS.forEach(x => { if (x !== m) x.brushOn = false; });
      buildMaskPanel();
      overlaySync();
      $('status').textContent = m.brushOn ? '画笔已开启：在图上拖动涂抹（Alt 擦除）' : '画笔已关闭';
    };
    body2.appendChild(pen);

    const bs = document.createElement('div');
    bs.className = 's';
    bs.innerHTML = '<div class="head"><span class="name">画笔大小</span>' +
      '<span class="val" id="bsv">' + (m.brushSize || 60) + '</span></div>' +
      '<input type="range" min="10" max="200" value="' + (m.brushSize || 60) + '">';
    body2.appendChild(bs);
    bs.querySelector('input').oninput = (e) => { m.brushSize = Number(e.target.value); $('bsv').textContent = e.target.value; };

    const bh = document.createElement('div');
    bh.className = 's';
    bh.innerHTML = '<div class="head"><span class="name">硬度</span>' +
      '<span class="val" id="bhv">' + (m.brushHard || 80) + '</span></div>' +
      '<input type="range" min="0" max="100" value="' + (m.brushHard || 80) + '">';
    body2.appendChild(bh);
    bh.querySelector('input').oninput = (e) => { m.brushHard = Number(e.target.value); $('bhv').textContent = e.target.value; };
  }

  const clr = document.createElement('button');
  clr.className = 'btn';
  clr.textContent = '清空这个蒙版的调整';
  clr.style.cssText = 'width:100%;margin-top:6px;font-size:11px;padding:4px';
  clr.onclick = () => {
    m.params = {};
    m.curves = null;
    if (m.type === 'brush') { m.strokes = []; m.geo.image = ''; delete BRUSH[m.id]; }
    buildPanels();
    buildMaskPanel();
    schedulePreview();
  };
  body2.appendChild(clr);

  const del = document.createElement('button');
  del.className = 'btn';
  del.textContent = '删除这个蒙版';
  del.style.cssText = 'width:100%;margin-top:4px;font-size:11px;padding:4px;color:#e08a8a';
  del.onclick = () => removeMask(activeMask);
  body2.appendChild(del);
  return;
}

function _unusedMaskAdj(){
  let adj = document.getElementById('maskAdjSec');
  const m = MASKS[activeMask];
  const needAdj = m && m.type !== 'all';

  if (!needAdj) {
    if (adj) adj.remove();
    return;
  }

  if (!adj) {
    adj = document.createElement('div');
    adj.id = 'maskAdjSec';
    adj.className = 'sec';
    root.insertBefore(adj, bar.nextSibling);
  }
  adj.innerHTML = '';
  const head = document.createElement('h3');
  head.innerHTML = '<span class="tri">▼</span>' + labelHtml(maskLabel(m)) + ' · 调整';
  head.onclick = () => adj.classList.toggle('collapsed');
  adj.appendChild(head);

  const body = document.createElement('div');
  body.className = 'body';
  adj.appendChild(body);

  if (!m.params) m.params = {};

  MASK_SLIDERS.forEach(([key, label, min, max, step, dec]) => {
    const row = document.createElement('div');
    row.className = 's';
    const val = Number(m.params[key] || 0);
    row.innerHTML = '<div class="head"><span class="name">' + label +
      '</span><span class="val" id="mv_' + key + '">' + fmt(val, dec) + '</span></div>' +
      '<input type="range" id="mr_' + key + '" min="' + min + '" max="' + max +
      '" step="' + step + '" value="' + val + '">';
    body.appendChild(row);
    const inp = row.querySelector('input');
    inp.oninput = () => {
      m.params[key] = Number(inp.value);
      $('mv_' + key).textContent = fmt(m.params[key], dec);
      schedulePreview();
    };
  });

  if (m.type === 'brush') {
    const pen = document.createElement('button');
    pen.className = 'btn';
    pen.textContent = m.brushOn ? '✏️ 结束绘制' : '✏️ 开始绘制';
    pen.style.cssText = 'width:100%;font-size:11px;padding:6px;margin:6px 0 4px;' +
      (m.brushOn ? 'background:#1f3a55;border-color:#4a90d9;color:#fff;' : '');
    pen.onclick = () => {
      m.brushOn = !m.brushOn;
      if (m.brushOn) MASKS.forEach(x => { if (x !== m) x.brushOn = false; });
      buildMaskPanel();
      overlaySync();
      $('status').textContent = m.brushOn ? '画笔已开启：在图上拖动涂抹（Alt 擦除）' : '画笔已关闭';
    };
    body.appendChild(pen);

    const bs = document.createElement('div');
    bs.className = 's';
    bs.innerHTML = '<div class="head"><span class="name">画笔大小</span>' +
      '<span class="val" id="bsv">' + (m.brushSize || 60) + '</span></div>' +
      '<input type="range" min="10" max="200" value="' + (m.brushSize || 60) + '">';
    body.appendChild(bs);
    bs.querySelector('input').oninput = (e) => {
      m.brushSize = Number(e.target.value); $('bsv').textContent = e.target.value;
    };

    const bh = document.createElement('div');
    bh.className = 's';
    bh.innerHTML = '<div class="head"><span class="name">硬度</span>' +
      '<span class="val" id="bhv">' + (m.brushHard || 80) + '</span></div>' +
      '<input type="range" min="0" max="100" value="' + (m.brushHard || 80) + '">';
    body.appendChild(bh);
    bh.querySelector('input').oninput = (e) => {
      m.brushHard = Number(e.target.value); $('bhv').textContent = e.target.value;
    };
  }

  const clr = document.createElement('button');
  clr.className = 'btn';
  clr.textContent = '清空这个蒙版';
  clr.style.cssText = 'width:100%;margin-top:6px;font-size:11px;padding:4px';
  clr.onclick = () => { m.params = {}; if (m.type === 'brush') { m.strokes = []; m.geo.image = ''; delete BRUSH[m.id]; } buildMaskPanel(); schedulePreview(); };
  body.appendChild(clr);

  const del = document.createElement('button');
  del.className = 'btn';
  del.textContent = '删除蒙版';
  del.style.cssText = 'width:100%;margin-top:4px;font-size:11px;padding:4px;color:#e08a8a';
  del.onclick = () => removeMask(activeMask);
  body.appendChild(del);
}

function addMask(type){
  ensureDefaultMask();
  const geo = type === 'linear'
    ? { x1: 0.5, y1: 0.0, x2: 0.5, y2: 0.55, feather: 0.08 }
    : type === 'radial'
      ? { cx: 0.5, cy: 0.5, rx: 0.22, ry: 0.22, feather: 0.06 }
      : type === 'luminance'
        ? { lo: 0.0, hi: 0.45, softness: 0.1, feather: 0.02 }
        : { feather: 0.05 };

  MASKS.push({
    id: maskSeq++,
    type,
    name: { linear: '线性渐变', radial: '径向', brush: '画笔', sky: '天空', luminance: '亮度范围' }[type],
    geo,
    params: {},
    invert: false,
    brushOn: false,
  });
  activeMask = MASKS.length - 1;
  buildPanels();
  overlaySync();
  schedulePreview();
}

function masksPayload(){
  return MASKS.filter(m => m.type !== 'all').map(m => {
    const entry = { type: m.type, geo: m.geo, params: m.params || {}, invert: m.invert };
    if (m.curves) {
      const c = {};
      ['rgb','r','g','b'].forEach(k => {
        const pts = m.curves[k];
        const id = !pts || (pts.length === 2 && Math.abs(pts[0][0]) < 1e-6 && Math.abs(pts[0][1]) < 1e-6 &&
                    Math.abs(pts[1][0] - 1) < 1e-6 && Math.abs(pts[1][1] - 1) < 1e-6);
        if (!id) c[k] = pts;
      });
      if (Object.keys(c).length) entry.curves = c;
    }
    return entry;
  });
}

/* 图像上的蒙版编辑层：线性/径向拖拽，画笔涂抹 */
let painting = false, lastBrushPt = null;
const BRUSH = {};          // maskId -> {canvas, ctx, loaded}

function brushState(m){
  let b = BRUSH[m.id];
  if (!b) {
    const cv = document.createElement('canvas');
    cv.width = 512; cv.height = 512;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 512, 512);
    b = { canvas: cv, ctx, bg: null };
    BRUSH[m.id] = b;
  }
  if (!b.bg && m.geo && m.geo.image) {
    const im = new Image();
    im.onload = () => { b.bg = im; repaintBrush(m); };
    im.src = m.geo.image;
  }
  return b;
}

/* 用「笔画路径」重绘整个蒙版画布，保证任何速度都是连续的 */
function repaintBrush(m){
  const b = brushState(m);
  const ctx = b.ctx;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, 512, 512);
  if (b.bg) ctx.drawImage(b.bg, 0, 0, 512, 512);

  (m.strokes || []).forEach(st => {
    const color = st.erase ? '#000' : '#fff';
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = st.size;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 硬度 < 100 时用模糊滤镜做柔边（数值越小越柔）
    const hard = Number(m.brushHard === undefined ? 80 : m.brushHard) / 100;
    if (hard < 0.99) {
      const blurPx = Math.max(0.5, (1 - hard) * st.size * 0.45);
      try { ctx.filter = 'blur(' + blurPx.toFixed(1) + 'px)'; } catch (err) {}
    }
    const pts = st.points;
    if (!pts.length) return;
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0][0], pts[0][1], st.size / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.stroke();
    }
    ctx.restore();
  });
  ovDraw();
}

function overlaySetup(){
  const stage = $('canvasView');
  let ov = document.getElementById('maskOverlay');
  if (!ov) {
    ov = document.createElement('canvas');
    ov.id = 'maskOverlay';
    ov.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;touch-action:none;display:none';
    stage.appendChild(ov);
  }
  return ov;
}

function overlaySync(){
  const ov = document.getElementById('maskOverlay');
  const img = $('canvasImg');
  if (!ov || !img) { if (ov) ov.style.display = 'none'; return; }
  if (activeMask < 0) { ov.style.display = 'none'; return; }
  const m = MASKS[activeMask];
  if (!m) { ov.style.display = 'none'; return; }

  const needOverlay = (m.type === 'linear' || m.type === 'radial' ||
                       (m.type === 'brush'));
  if (!needOverlay) { ov.style.display = 'none'; return; }

  const r = img.getBoundingClientRect();
  const sr = $('canvas').getBoundingClientRect();
  const cw = Math.round(r.width), ch = Math.round(r.height);
  if (cw < 2 || ch < 2) { ov.style.display = 'none'; return; }

  ov.style.display = '';
  ov.style.left = (r.left - sr.left) + 'px';
  ov.style.top = (r.top - sr.top) + 'px';
  ov.style.width = cw + 'px';
  ov.style.height = ch + 'px';
  ov.style.zIndex = '5';
  if (m.type === 'brush' && !m.brushOn) {
    ov.style.pointerEvents = 'none';
    ov.style.cursor = 'default';
  } else {
    ov.style.pointerEvents = 'auto';
    ov.style.cursor = m.type === 'brush' ? 'crosshair' : 'move';
  }
  ov.width = cw;
  ov.height = ch;
  ovDraw();
}

function ovDraw(){
  const ov = document.getElementById('maskOverlay');
  if (!ov || ov.style.display === 'none') return;
  const W = ov.width, H = ov.height;
  if (!W || !H) return;
  const ctx = ov.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, W, H);
  if (activeMask < 0) return;
  const m = MASKS[activeMask];
  if (!m) return;
  const showArea = !$('maskShow') || $('maskShow').checked;

  if (m.type === 'linear') {
    const x1 = m.geo.x1 * W, y1 = m.geo.y1 * H, x2 = m.geo.x2 * W, y2 = m.geo.y2 * H;
    if (showArea) {
      const grd = ctx.createLinearGradient(x1, y1, x2, y2);
      grd.addColorStop(0, 'rgba(255,60,60,0)');
      grd.addColorStop(1, 'rgba(255,60,60,.38)');
      ctx.fillStyle = grd;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.strokeStyle = 'rgba(255,255,255,.9)';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,.95)';
    [[x1,y1],[x2,y2]].forEach(([x,y]) => { ctx.beginPath(); ctx.arc(x,y,4,0,7); ctx.fill(); });
  } else if (m.type === 'radial') {
    const cx = m.geo.cx * W, cy = m.geo.cy * H;
    const rx = Math.max(2, m.geo.rx * W), ry = Math.max(2, m.geo.ry * H);
    if (showArea) {
      const grd = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(rx, ry));
      grd.addColorStop(0, 'rgba(255,60,60,.38)');
      grd.addColorStop(1, 'rgba(255,60,60,0)');
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = grd;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
    ctx.strokeStyle = 'rgba(255,255,255,.9)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (m.type === 'brush') {
    if (!m.brushOn) return;      // 只有进入绘制状态才显示红色范围
    const b = brushState(m);
    if (!b) return;
    let src = null;
    try { src = b.ctx.getImageData(0, 0, 512, 512); } catch (err) { src = null; }
    if (!src || !src.data) return;
    const tint = ctx.createImageData(512, 512);
    if (!tint || !tint.data) return;
    let any = 0;
    for (let i = 0; i < src.data.length; i += 4) {
      const lum = src.data[i];
      if (lum > 8) any++;
      tint.data[i] = 255;
      tint.data[i + 1] = 60;
      tint.data[i + 2] = 60;
      tint.data[i + 3] = lum;
    }
    if (!any) return;
    if (!ov._tintCv || ov._tintCv.width !== 512) {
      ov._tintCv = document.createElement('canvas');
      ov._tintCv.width = 512;
      ov._tintCv.height = 512;
    }
    const tc = ov._tintCv.getContext('2d');
    tc.putImageData(tint, 0, 0);
    ctx.globalAlpha = 0.55;
    ctx.drawImage(ov._tintCv, 0, 0, W, H);
    ctx.globalAlpha = 1;
  }
}

let brushRAF = 0;
function brushPaint(e, erase){
  if (activeMask < 0) return;
  const m = MASKS[activeMask];
  if (!m || m.type !== 'brush') return;
  const ov = document.getElementById('maskOverlay');
  const r = ov.getBoundingClientRect();
  if (!r.width || !r.height) return;

  const x = ((e.clientX - r.left) / r.width) * 512;
  const y = ((e.clientY - r.top) / r.height) * 512;

  if (!m.strokes) m.strokes = [];
  let st = m.strokes[m.strokes.length - 1];
  if (!st || st.done) {
    const size = Number(m.brushSize || 60) * (512 / Math.max(r.width, 1));
    st = { erase: !!erase, size: Math.max(2, size), points: [], done: false };
    m.strokes.push(st);
  }
  st.points.push([x, y]);

  if (!brushRAF) {
    brushRAF = requestAnimationFrame(() => {
      brushRAF = 0;
      repaintBrush(m);
    });
  }
}

let brushTimer = null;
function brushCommit(){
  if (activeMask < 0) return;
  const m = MASKS[activeMask];
  if (!m || m.type !== 'brush') return;

  // 当前笔画收尾
  if (m.strokes && m.strokes.length) {
    m.strokes[m.strokes.length - 1].done = true;
  }
  const b = brushState(m);
  repaintBrush(m);
  m.geo.image = b.canvas.toDataURL('image/png');

  // 有调整参数才重渲染，否则只保留蒙版形状
  const hasAdjust = Object.keys(m.params || {}).some(k => Math.abs(Number(m.params[k] || 0)) > 0.001);
  if (!hasAdjust) {
    $('status').textContent = '蒙版已画好，拖下面的滑杆看效果';
    return;
  }

  clearTimeout(brushTimer);
  brushTimer = setTimeout(() => {
    $('status').textContent = '应用画笔蒙版…';
    schedulePreview();
  }, 500);
}

function overlayBind(){
  const ov = document.getElementById('maskOverlay');
  if (!ov || ov.dataset.bound) return;
  ov.dataset.bound = '1';

  let dragStart = null;

  ov.addEventListener('pointerdown', (e) => {
    try {
    if (activeMask < 0) return;
    const m = MASKS[activeMask];
    const r = ov.getBoundingClientRect();
    const nx = (e.clientX - r.left) / r.width;
    const ny = (e.clientY - r.top) / r.height;

    if (m.type === 'brush') {
      if (!m.brushOn) return;      // 没点「开始绘制」就不响应
      painting = true;
      lastBrushPt = null;
      brushPaint(e, e.altKey);
      try { ov.setPointerCapture(e.pointerId); } catch (err) {}
      return;
    }
    dragStart = { nx, ny };
    if (m.type === 'linear') { m.geo.x1 = nx; m.geo.y1 = ny; m.geo.x2 = nx; m.geo.y2 = ny; }
    if (m.type === 'radial') { m.geo.cx = nx; m.geo.cy = ny; m.geo.rx = 0.02; m.geo.ry = 0.02; }
    ovDraw();
    ov.setPointerCapture(e.pointerId);
    } catch (err) {
      $('status').textContent = '蒙版操作出错：' + err.message;
    }
  });

  ov.addEventListener('pointermove', (e) => {
    try {
    if (activeMask < 0) return;
    const m = MASKS[activeMask];
    const r = ov.getBoundingClientRect();
    const nx = (e.clientX - r.left) / r.width;
    const ny = (e.clientY - r.top) / r.height;

    if (m.type === 'brush') {
      if (painting) { brushPaint(e, e.altKey); }
      return;
    }
    if (!dragStart) return;

    if (m.type === 'linear') {
      m.geo.x2 = nx; m.geo.y2 = ny;
    } else if (m.type === 'radial') {
      m.geo.rx = Math.abs(nx - m.geo.cx);
      m.geo.ry = Math.abs(ny - m.geo.cy);
    }
    ovDraw();
    } catch (err) {
      $('status').textContent = '蒙版操作出错：' + err.message;
    }
  });

  ov.addEventListener('pointerup', (e) => {
    if (activeMask >= 0) {
      const m = MASKS[activeMask];
      if (m.type === 'brush') { painting = false; lastBrushPt = null; brushCommit(); }
      else if (dragStart) { dragStart = null; schedulePreview(); }
    }
  });

  ov.addEventListener('pointerleave', () => {
    if (painting && activeMask >= 0 && MASKS[activeMask] && MASKS[activeMask].type === 'brush') {
      painting = false; lastBrushPt = null; brushCommit();
    }
  });

  ov.addEventListener('pointercancel', () => {
    if (painting && activeMask >= 0 && MASKS[activeMask] && MASKS[activeMask].type === 'brush') {
      painting = false; lastBrushPt = null; brushCommit();
    }
  });
}

/* ---------- 曲线 ---------- */
const CURVES = {
  rgb: [[0, 0], [1, 1]],
  r: [[0, 0], [1, 1]],
  g: [[0, 0], [1, 1]],
  b: [[0, 0], [1, 1]],
};
let curveChannel = 'rgb';
let dragIdx = -1;

function cloneCurves(c){ const o = {}; ['rgb','r','g','b'].forEach(k => { o[k] = (c[k]||[[0,0],[1,1]]).map(p => [p[0], p[1]]); }); return o; }

function curveDirty(){
  const badge = $('curveBadge');
  if (!badge) return;
  badge.style.display = Object.keys(activeCurves()).length ? '' : 'none';
}

function activeCurves(){
  const out = {};
  ['rgb','r','g','b'].forEach(k => {
    const pts = CURVES[k];
    const identity = pts.length === 2
      && Math.abs(pts[0][0]) < 1e-6 && Math.abs(pts[0][1]) < 1e-6
      && Math.abs(pts[1][0] - 1) < 1e-6 && Math.abs(pts[1][1] - 1) < 1e-6;
    if (!identity) out[k] = pts.map(p => [Number(p[0].toFixed(4)), Number(p[1].toFixed(4))]);
  });
  return out;
}

/* 和服务器一致的单调三次插值（Fritsch–Carlson），
   两点恒等时必须画成直线，不能是 S 形 */
function evalCurve(pts, x){
  const n = pts.length;
  if (n < 2) return x;
  if (n === 2) {
    const [x0, y0] = pts[0], [x1, y1] = pts[1];
    if (x1 - x0 < 1e-9) return y1;
    return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
  }

  const h = [], d = [];
  for (let i = 0; i < n - 1; i++){
    h[i] = Math.max(1e-9, pts[i + 1][0] - pts[i][0]);
    d[i] = (pts[i + 1][1] - pts[i][1]) / h[i];
  }
  const m = new Array(n).fill(0);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = (d[i - 1] + d[i]) / 2;

  for (let i = 0; i < n - 1; i++){
    if (Math.abs(d[i]) < 1e-9){
      m[i] = 0; m[i + 1] = 0;
    } else {
      const a = m[i] / d[i], b = m[i + 1] / d[i];
      const s2 = a * a + b * b;
      if (s2 > 9){
        const t = 3 / Math.sqrt(s2);
        m[i] = t * a * d[i];
        m[i + 1] = t * b * d[i];
      }
    }
  }

  let i = 0;
  while (i < n - 2 && x > pts[i + 1][0]) i++;
  const t = (x - pts[i][0]) / h[i];
  const h00 = 2 * t ** 3 - 3 * t ** 2 + 1;
  const h10 = t ** 3 - 2 * t ** 2 + t;
  const h01 = -2 * t ** 3 + 3 * t ** 2;
  const h11 = t ** 3 - t ** 2;
  const y = h00 * pts[i][1] + h10 * h[i] * m[i] +
            h01 * pts[i + 1][1] + h11 * h[i] * m[i + 1];
  return Math.max(0, Math.min(1, y));
}

function curveCanvasSetup(){
  const cv = $('curveCanvas');
  if (!cv) return;
  const rect = () => cv.getBoundingClientRect();
  const toCanvas = (p) => [p[0] * cv.width, (1 - p[1]) * cv.height];
  const toNorm = (x, y) => [
    Math.min(1, Math.max(0, x / cv.width)),
    Math.min(1, Math.max(0, 1 - y / cv.height)),
  ];

  function draw(){
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.strokeStyle = '#2a2a2a';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++){
      ctx.beginPath(); ctx.moveTo(i * cv.width / 4, 0); ctx.lineTo(i * cv.width / 4, cv.height); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * cv.height / 4); ctx.lineTo(cv.width, i * cv.height / 4); ctx.stroke();
    }
    ctx.strokeStyle = '#3a3a3a';
    ctx.beginPath(); ctx.moveTo(0, cv.height); ctx.lineTo(cv.width, 0); ctx.stroke();

    const color = curveChannel === 'rgb' ? '#dcdcdc'
      : curveChannel === 'r' ? '#e05656'
      : curveChannel === 'g' ? '#4fbf5f' : '#5a8fe0';

    const pts = CURVES[curveChannel].slice().sort((a, b) => a[0] - b[0]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i <= 100; i++){
      const x = i / 100;
      const [cx, cy] = toCanvas([x, evalCurve(pts, x)]);
      i === 0 ? ctx.moveTo(cx, cy) : ctx.lineTo(cx, cy);
    }
    ctx.stroke();

    pts.forEach((p, i) => {
      const [cx, cy] = toCanvas(p);
      ctx.beginPath();
      ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#111';
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    });
  }

  function hitTest(x, y){
    let best = -1, bd = 14;
    CURVES[curveChannel].forEach((p, i) => {
      const [cx, cy] = toCanvas(p);
      const d = Math.hypot(cx - x, cy - y);
      if (d < bd){ bd = d; best = i; }
    });
    return best;
  }

  cv.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const r = rect();
    const x = (e.clientX - r.left) * (cv.width / r.width);
    const y = (e.clientY - r.top) * (cv.height / r.height);
    const pts = CURVES[curveChannel];
    let idx = hitTest(x, y);
    if (idx < 0){
      const [nx, ny] = toNorm(x, y);
      pts.push([nx, ny]);
      pts.sort((a, b) => a[0] - b[0]);
      idx = pts.findIndex(p => Math.abs(p[0] - nx) < 1e-6);
    }
    dragIdx = idx;
    draw();
    cv.setPointerCapture(e.pointerId);
  });

  cv.addEventListener('pointermove', (e) => {
    if (dragIdx < 0) return;
    const r = rect();
    const x = (e.clientX - r.left) * (cv.width / r.width);
    const y = (e.clientY - r.top) * (cv.height / r.height);
    const pts = CURVES[curveChannel];
    const [, ny] = toNorm(x, y);
    pts[dragIdx][1] = ny;
    const isEdge = dragIdx === 0 || dragIdx === pts.length - 1;
    if (!isEdge){
      const [nx] = toNorm(x, y);
      pts[dragIdx][0] = nx;
      const cur = pts[dragIdx];
      pts.sort((a, b) => a[0] - b[0]);
      dragIdx = pts.indexOf(cur);
    }
    draw();
    schedulePreview();
  });

  cv.addEventListener('pointerup', () => { dragIdx = -1; draw(); });
  cv.addEventListener('pointercancel', () => { dragIdx = -1; draw(); });

  cv.addEventListener('dblclick', (e) => {
    const r = rect();
    const x = (e.clientX - r.left) * (cv.width / r.width);
    const y = (e.clientY - r.top) * (cv.height / r.height);
    const idx = hitTest(x, y);
    const pts = CURVES[curveChannel];
    if (idx > 0 && idx < pts.length - 1){
      pts.splice(idx, 1);
      draw();
      schedulePreview();
    }
  });

  document.querySelectorAll('#curveSec .cbtn').forEach(btn => {
    if (!btn.dataset.ch) return;
    btn.onclick = () => {
      curveChannel = btn.dataset.ch;
      document.querySelectorAll('#curveSec .cbtn').forEach(b => {
        b.style.background = b === btn ? '#1f3a55' : '';
        b.style.borderColor = b === btn ? '#4a90d9' : '#3a3a3a';
      });
      draw();
    };
  });

  $('curveReset').onclick = () => {
    CURVES[curveChannel] = [[0, 0], [1, 1]];
    draw();
    schedulePreview();
  };

  draw();
}

function editState(){
  return JSON.stringify({params:P, masks:MASKS, active:activeMask, curves:CURVES, referenceLook,
    lut:$('lut').value, strength:$('lutStrength').value});
}
function restoreEdit(step){
  const data=JSON.parse(step.state);
  referenceLook=data.referenceLook||null;
  for(const k of Object.keys(BRUSH)) delete BRUSH[k];
  Object.assign(P,data.params);
  MASKS.splice(0,MASKS.length,...data.masks);
  maskSeq=Math.max(maskSeq,...MASKS.map(m=>m.id+1));
  activeMask=data.active;
  Object.assign(CURVES,data.curves);
  $('lut').value=data.lut; $('lutStrength').value=data.strength; $('lv').textContent=data.strength+'%';
  coach.reset();
  buildPanels(); buildMaskPanel(); overlaySync();
  afterUrl=step.image;
  studio.changed(); studio.refresh();
}
function schedulePreview(){
  if(!imageKey) return;
  studio.changed();
  clearTimeout(previewTimer);
  previewTimer=setTimeout(requestPreview,180);
}

async function requestPreview(){
  if(!imageKey) return;
  if(previewBusy){ previewPending=true; return; }
  previewBusy=true;
  const seq=photoSeq, state=editState();
  try{
    const res=await fetch('/api/preview',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({key:imageKey,prompt:'',ai:!!($('aiMode') && $('aiMode').checked),params:P,curves:activeCurves(),masks:masksPayload(),
        referenceLook,gpu:$('gpuNoise').checked,lut:$('lut').value,lutStrength:Number($('lutStrength').value)/100,
        region:($('region') ? $('region').value : '')})});
    const d=await res.json();
    if(!d.ok) throw new Error(d.error||'预览失败');
    if(seq!==photoSeq || state!==editState()) return;
    if(history[histIdx] && history[histIdx].state===state) history[histIdx].image=d.image;
    else {
      history.splice(histIdx + 1);
      history.push({image:d.image,state});
      if (history.length > 30) history.shift();
      histIdx = history.length - 1;
    }
    updateHistoryButtons();
    afterUrl=d.image;
    showImage(afterUrl,true);
    overlaySync();
    $('save').disabled=false;
    $('status').textContent='预览 · '+d.ms+' ms · 命中 '+(d.hits.join('、')||'无');
    if(d.reason) $('aiReason').textContent='AI：'+d.reason;
  }catch(err){
    $('status').textContent='预览失败：'+err.message;
  }finally{
    previewBusy=false;
    if(previewPending){ previewPending=false; requestPreview(); }
  }
}

/* ---------- 画布缩放 ---------- */
const ZOOM = { z: 1, x: 0, y: 0, userZoomed: false };

function zoomApply(){
  const img = $('canvasImg');
  if (!img) return;
  img.style.transformOrigin = 'center center';
  img.style.transform = 'translate(' + ZOOM.x + 'px,' + ZOOM.y + 'px) scale(' + ZOOM.z + ')';
  img.style.cursor = ZOOM.z > 1.01 ? 'grab' : 'default';
  const v = $('zoomVal');
  if (v) v.textContent = Math.round(ZOOM.z * 100) + '%';
  if (typeof overlaySync === 'function') overlaySync();
}

function zoomSet(z, cx, cy){
  const img = $('canvasImg');
  if (!img) return;
  const prev = ZOOM.z;
  let next = Math.min(8, Math.max(1, z));      // 最小就是适应窗口，不能再缩
  if (next <= 1.02) {                          // 回到适应尺寸时自动居中
    zoomFit();
    return;
  }
  if (Math.abs(next - prev) < 1e-4) return;

  if (cx !== undefined && cy !== undefined) {
    // 以鼠标位置为中心缩放
    const rect = img.getBoundingClientRect();
    const dx = (cx - (rect.left + rect.width / 2)) / prev;
    const dy = (cy - (rect.top + rect.height / 2)) / prev;
    ZOOM.x -= dx * (next - prev);
    ZOOM.y -= dy * (next - prev);
  }
  ZOOM.z = next;
  ZOOM.userZoomed = true;
  zoomApply();
}

function zoomFit(){
  ZOOM.z = 1; ZOOM.x = 0; ZOOM.y = 0; ZOOM.userZoomed = false;
  const img = $('canvasImg');
  if (img) {
    img.style.maxWidth = '100%';
    img.style.maxHeight = '100%';
  }
  zoomApply();
}

function zoomBind(){
  if (typeof isMobileView === 'function' && isMobileView()) return;   // 手机不做缩放
  const bar = $('zoombar');
  if (!bar || bar.dataset.bound) return;
  bar.dataset.bound = '1';

  $('zoomIn').onclick = () => zoomSet(ZOOM.z * 1.25);
  $('zoomOut').onclick = () => { if (ZOOM.z <= 1.25) zoomFit(); else zoomSet(ZOOM.z / 1.25); };
  $('zoomFit').onclick = zoomFit;
  $('zoomVal').onclick = zoomFit;

  const stage = $('canvas');
  stage.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) {
      // 普通滚轮也缩放，符合修图软件习惯
    }
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    zoomSet(ZOOM.z * factor, e.clientX, e.clientY);
  }, { passive: false });

  // 拖拽平移（仅在放大后、且没开蒙版画笔时）
  let dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
  stage.addEventListener('pointerdown', (e) => {
    if (ZOOM.z <= 1.01) return;
    const ov = document.getElementById('maskOverlay');
    if (ov && ov.style.pointerEvents === 'auto') return;   // 蒙版编辑时不抢
    if (e.button !== 0) return;
    dragging = true; sx = e.clientX; sy = e.clientY; ox = ZOOM.x; oy = ZOOM.y;
    stage.style.cursor = 'grabbing';
  });
  stage.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    ZOOM.x = ox + (e.clientX - sx);
    ZOOM.y = oy + (e.clientY - sy);
    zoomApply();
  });
  const stop = () => { if (dragging) { dragging = false; stage.style.cursor = ''; } };
  stage.addEventListener('pointerup', stop);
  stage.addEventListener('pointerleave', stop);
}

function showImage(url, isAfter){
  if (isAfter) { showingBefore = false; if ($('compare')) { $('compare').classList.remove('on'); $('compare').style.background=''; $('compare').style.borderColor=''; } }
  $('canvasView').innerHTML='<img id="canvasImg" src="'+url+'">';
  const img=$('canvasImg');
  // 换图会把蒙版编辑层冲掉，这里重新挂上；等图片真正布局好再贴一次
  if (typeof overlaySetup === 'function') {
    overlaySetup();
    overlayBind();
    overlaySync();
    if (img) {
      img.onload = () => { overlaySync(); if(isAfter && img===$('canvasImg')) studio.preview(img); };
      setTimeout(() => { overlaySync(); }, 60);
      setTimeout(() => { overlaySync(); }, 260);
    }
  }
  zoomFit();
  zoomBind();
}


/* ---------- 撤销 / 重做 ---------- */
function updateHistoryButtonsCore(){
  const u = $('undo'), r = $('redo');
  if (u) u.disabled = histIdx <= 0;
  if (r) r.disabled = histIdx < 0 || histIdx >= history.length - 1;
}

$('compare').onclick = ()=>{
  if (!beforeUrl) return;
  const img = $('canvasImg');
  if (!img) return;
  showingBefore = !showingBefore;
  img.src = showingBefore ? beforeUrl : (afterUrl || beforeUrl);
  $('compare').classList.toggle('on', showingBefore);
  $('compare').style.background = showingBefore ? '#2a6cf0' : '';
  $('compare').style.borderColor = showingBefore ? '#6fa3ff' : '';
  $('status').textContent = showingBefore ? '原图（再点一下回到效果）' : '';
};

$('undo').onclick = ()=>{
  if (histIdx <= 0) return;
  histIdx -= 1;
  restoreEdit(history[histIdx]);
  showImage(afterUrl, true);
  updateHistoryButtons();
  $('status').textContent = '撤销 · 第 ' + (histIdx + 1) + '/' + history.length + ' 步';
};

$('redo').onclick = ()=>{
  if (histIdx >= history.length - 1) return;
  histIdx += 1;
  restoreEdit(history[histIdx]);
  showImage(afterUrl, true);
  updateHistoryButtons();
  $('status').textContent = '重做 · 第 ' + (histIdx + 1) + '/' + history.length + ' 步';
};

document.addEventListener('keydown', (e)=>{
  if (!(e.ctrlKey || e.metaKey)) return;
  if (e.key === 'z' || e.key === 'Z') {
    e.preventDefault();
    if (e.shiftKey) { $('redo').click(); } else { $('undo').click(); }
  }
});

async function run(){
  if(!picked){ $('status').textContent='先选一张图'; return; }
  if(!imageKey){ $('status').textContent='图片还没上传完成'; return; }
  $('status').textContent='渲染中…';
  const t0=performance.now();
  try{
    const res=await fetch('/api/grade',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        name:picked.name, data:picked.data, prompt:'',
        referenceLook,gpu:$('gpuNoise').checked,lut:$('lut').value, lutStrength:Number($('lutStrength').value)/100,
        params:P, })
    });
    const d=await res.json();
    if(!d.ok) throw new Error(d.error||'失败');
    afterUrl=d.image;
    showImage(afterUrl, true);
    $('save').disabled=false;
    Object.keys(P).forEach(k=>{ if(d.params[k]!==undefined) P[k]=d.params[k]; });
    buildPanels();
    $('status').textContent = Math.round(performance.now()-t0)+' ms · 命中 '+(d.hits.join('、')||'无');
  }catch(err){
    $('status').textContent='出错：'+err.message;
  }
}

const coach = PhotoCoach.create({
  state: editState,
  recall(state){restoreEdit({state,image:afterUrl});schedulePreview();},
  async favorite(op,params){
    const value=params?{schema:1,state:JSON.stringify(params)}:null;
    const res=await fetch('/api/draft',{method:'POST',headers:{'Content-Type':'application/json','X-Yingye':'draft'},
      body:JSON.stringify({key:'favorite',op,value})});
    const data=await res.json();
    if(!data.ok)throw Error();
    return data.value?JSON.parse(data.value.state):null;
  },
  capture: () => ({params:{...P}, masks:MASKS.slice(), active:activeMask, ids:[]}),
  restore: base => Object.assign(P,base.params),
  apply(base, params, layers, amount, commit){
    Object.assign(P,params);
    if(layers.length){
      MASKS.splice(0,MASKS.length,...base.masks);
      activeMask=base.active;
      if(amount) for(const {zone,params} of layers){
        const type={sky:'sky',lower:'linear',center:'radial'}[zone];
        const geo=zone==='lower'?{x1:.5,y1:.35,x2:.5,y2:.85,feather:.08}:
          zone==='center'?{cx:.5,cy:.5,rx:.32,ry:.34,feather:.08}:{feather:.05};
        const index=MASKS.length-base.masks.length;
        if(!base.ids[index]) base.ids[index]=maskSeq++;
        MASKS.push({id:base.ids[index],type,geo,params,name:{sky:'天空',lower:'下半部',center:'中心'}[zone],invert:false,brushOn:false});
        activeMask=MASKS.length-1;
      }
    } else {
      activeMask=0;
    }
    if(commit){buildPanels();buildMaskPanel();overlaySync();}
    schedulePreview();
  },
  async settings(){
    const data=await (await fetch('/api/ai-settings')).json();
    if(!data.ok) throw Error('无法读取 AI 设置');
    return data;
  },
  async ask(cfg,messages){
    const res=await fetch('/api/coach',{method:'POST',headers:{'Content-Type':'application/json','X-Yingye':'coach'},
      body:JSON.stringify({base_url:cfg.base_url,model:cfg.model,messages})});
    const data=await res.json();
    if(!data.ok) throw Error(data.error);
    return data.content;
  },
  async fallback(text){
    const res=await fetch('/api/ai-apply',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({text,localOnly:true})});
    const d=await res.json();
    if(!d.ok) throw Error('未识别到可用参数');
    if(d.mode==='mask') d.zone=d.type==='sky'?'sky':d.type==='radial'?'center':'lower';
    return d;
  }
});
coach.mount($('coachDesktop'));

let exportBusy = false;
$('save').onclick = async ()=>{
  if(!imageKey || exportBusy){ return; }
  exportBusy = true;
  const format = $('fmt').value;
  const name = picked ? picked.name.replace(/\.[^.]+$/, '') : 'photo';
  $('save').disabled = true;
  $('status').textContent='正在导出全尺寸图片…';
  try{
    const res = await fetch('/api/export', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ key:imageKey, prompt:'', ai:!!($('aiMode') && $('aiMode').checked), params:P, curves:activeCurves(),masks:masksPayload(),
        referenceLook,gpu:$('gpuNoise').checked,lut:$('lut').value, lutStrength:Number($('lutStrength').value)/100,
        region:'all', format, keepGps:format==='jpeg' && $('keepGps').checked,
        quality:Number($('quality').value) })
    });
    const type = res.headers.get('content-type') || '';
    if(type.includes('application/json')) throw new Error((await res.json()).error || '无法生成图片');
    if(!res.ok || !type.startsWith('image/')) throw new Error('未收到有效图片');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=url;
    const extMap={png:'png',png16:'png',tiff16:'tif',jpeg:'jpg',webp:'webp',webp_lossy:'webp'};
    const ext=extMap[format]||'png';
    a.download=name+'_graded.'+ext;
    a.click();
    setTimeout(()=>URL.revokeObjectURL(url), 4000);
    $('status').textContent='已请求下载 '+a.download;
  }catch(err){
    $('status').textContent='导出失败：'+err.message;
  }finally{
    exportBusy = false;
    $('save').disabled = !imageKey;
  }
};
buildPanels(); buildPresets();

/* ---------- AI 设置（桌面 + 手机共用） ---------- */
let AI_CFG = { mode: 'rules', base_url: '', model: '', has_key: false };

async function aiCfgLoad(){
  try {
    const res = await fetch('/api/ai-settings');
    const d = await res.json();
    if (d.ok) AI_CFG = d;
  } catch (e) {}
  return AI_CFG;
}

function bindSettings(prefix, modalId, doneId, mobile){
  const field = name => $(prefix + name);
  const modal = $(modalId);
  if (!modal || modal.dataset.bound) return;
  modal.dataset.bound = '1';
  let mode;
  function choose(value){
    mode = value;
    field('ModeRules').classList.toggle('on', mode !== 'api');
    field('ModeApi').classList.toggle('on', mode === 'api');
    field('ApiFields').style.display = mode === 'api' ? '' : 'none';
  }
  function close(){
    field('Key').value = '';
    delete field('Delete').dataset.confirm;
    field('Delete').textContent = '删除密钥';
    modal.classList.remove('show');
  }
  modal.openSettings = async () => {
    await aiCfgLoad();
    choose(AI_CFG.mode);
    field('Base').value = AI_CFG.base_url;
    field('Model').value = AI_CFG.model;
    field('Key').value = '';
    field('KeyHint').textContent = ({legacy:'旧明文密钥，保存后迁移到系统凭据库',
      external:'使用环境变量或 key.txt',vault:'已存入系统凭据库，留空不修改',
      locked:'系统凭据库不可用'})[AI_CFG.source] || '尚未配置密钥';
    modal.classList.add('show');
  };
  field('ModeRules').onclick = () => choose('rules');
  field('ModeApi').onclick = () => choose('api');
  if (!mobile) $('aiCfgCancel').onclick = close;
  modal.addEventListener('click', e => { if (e.target === modal) close(); });
  for (const name of ['Flash','Pro']) field(name).onclick = () => {
    field('Base').value = 'https://api.deepseek.com';
    field('Model').value = name === 'Flash' ? 'deepseek-flash' : 'deepseek-v4-pro';
  };
  async function submit(action){
    if (action === 'delete' && !field('Delete').dataset.confirm) {
      const btn = field('Delete');
      btn.dataset.confirm = '1';
      btn.textContent = '再次点击删除并离线';
      setTimeout(() => { delete btn.dataset.confirm; btn.textContent = '删除密钥'; }, 4000);
      return;
    }
    const hint = field('KeyHint');
    const buttons = [$(doneId), field('Test'), field('Delete')];
    buttons.forEach(b => b.disabled = true);
    hint.textContent = action === 'test' ? '正在测试…' : '处理中…';
    try {
      const res = await fetch('/api/ai-settings', {method:'POST',
        headers:{'Content-Type':'application/json','X-Yingye':'settings'},
        body:JSON.stringify({action, mode, base_url:field('Base').value.trim(),
          model:field('Model').value.trim(), key:field('Key').value.trim()})});
      const d = await res.json();
      if (!d.ok) throw new Error(d.error);
      hint.textContent = d.message;
      if (action !== 'test') {
        await aiCfgLoad();
        coach.modeChanged();
        close();
        if (mobile) mRender();
        else $('aiReason').textContent = d.message;
      }
    } catch (err) { hint.textContent = err.message; if(mode === 'rules') alert(err.message); }
    finally { buttons.forEach(b => b.disabled = false); }
  }
  field('Test').onclick = () => submit('test');
  field('Delete').onclick = () => submit('delete');
  $(doneId).onclick = () => submit('save');
}

function aiCfgBind(){
  bindSettings('ai','aiCfgModal','aiCfgSave',false);
  $('aiCfgBtn').onclick = () => $('aiCfgModal').openSettings();
}

/* ================== 手机端界面（Lightroom Mobile 风格） ================== */
const M = { cat: null, sub: 'light', isMobile: false };

/* 编辑面板的二级分类（常驻一行，切换不消失） */
const M_SUBS = [
  ['light', '亮度'], ['color', '颜色'], ['effect', '效果'], ['detail', '细节'],
];

const M_SUB_SLIDERS = {
  light: [
    ['exposure', '曝光', -1, 1, 0.05, 2],
    ['contrast', '对比', -100, 100, 1, 0],
    ['highlights', '高光', -100, 100, 1, 0],
    ['shadows', '阴影', -100, 100, 1, 0],
    ['whites', '白色', -100, 100, 1, 0],
    ['blacks', '黑色', -100, 100, 1, 0],
  ],
  color: [
    ['temp', '色温', -100, 100, 1, 0],
    ['tint', '色调', -100, 100, 1, 0],
    ['vibrance', '自然饱和', -100, 100, 1, 0],
    ['saturation', '饱和', -100, 100, 1, 0],
  ],
  effect: [
    ['clarity', '清晰度', -100, 100, 1, 0],
    ['dehaze', '去雾', -100, 100, 1, 0],
    ['vignette', '暗角', -100, 100, 1, 0],
    ['grain', '颗粒', 0, 100, 1, 0],
    ['split_teal', '阴影·青', 0, 100, 1, 0],
    ['split_magenta', '高光·洋红', 0, 100, 1, 0],
    ['split_orange', '高光·橙', 0, 100, 1, 0],
  ],
  detail: [
    ['sharpness', '锐化', 0, 100, 1, 0],
    ['denoise', '降噪', 0, 100, 1, 0],
    ['chromaNR','彩噪抑制',0,100,1,0],['edgeBoost','边缘锐化',0,100,1,0],['lensLight','暗角补偿',0,100,1,0],['fadeFilm','胶片褪色',0,100,1,0],
  ],
};

function isMobileView(){
  try { if (window.matchMedia) return window.matchMedia('(max-width: 900px)').matches; } catch (e) {}
  return (window.innerWidth || 999) < 900;
}

function mInit(){
  M.isMobile = isMobileView();
  if (!M.isMobile) return;

  $('mPick').onclick = () => { mMenuHide(); $('file').click(); };
  $('mExportCfg').onclick = () => { mMenuHide(); mOpen('export', null); };
  $('mReset').onclick = () => { mMenuHide(); $('reset') && $('reset').click(); };
  $('mUndo').onclick = () => $('undo').click();
  $('mRedo').onclick = () => $('redo').click();
  $('mShare').onclick = () => $('save').click();
  $('mMore').onclick = (e) => {
    e.stopPropagation();
    $('mMenu').classList.toggle('show');
  };
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#mMenu') && !e.target.closest('#mMore')) mMenuHide();
  });

  document.querySelectorAll('#mBar .mb').forEach(b => {
    b.onclick = () => mOpen(b.dataset.cat, b);
  });
  $('mHandle').onclick = () => mClose();
  mLongPressBind();
  mAiCfgBind();
  mCurveBind();
  mGradeBind();
  mMixBind();
  mDragBind();
}


/* 按住面板顶部的小横条可以往上拉，临时加高 */
function mDragBind(){
  const sheet = $('mSheet');
  const handle = $('mHandle');
  if (!sheet || !handle || handle.dataset.drag) return;
  handle.dataset.drag = '1';

  let startY = 0, startH = 0, dragging = false;

  handle.addEventListener('pointerdown', (e) => {
    dragging = true;
    startY = e.clientY;
    startH = sheet.getBoundingClientRect().height;
    try { handle.setPointerCapture(e.pointerId); } catch (err) {}
    e.preventDefault();
  });

  handle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const delta = startY - e.clientY;          // 往上拉为正
    const h = Math.min(window.innerHeight * 0.62, Math.max(90, startH + delta));
    sheet.style.height = h + 'px';
  });

  handle.addEventListener('pointerup', () => { dragging = false; });
  handle.addEventListener('pointercancel', () => { dragging = false; });

  // 双击手柄复位到默认矮高度
  handle.addEventListener('dblclick', () => { sheet.style.height = ''; });
}

function mMenuHide(){ $('mMenu').classList.remove('show'); }

function mClose(){
  M.cat = null;
  const sh = $('mSheet');
  if (sh.classList.contains('show')) {
    sh.classList.add('closing');
    setTimeout(() => {
      sh.classList.remove('show', 'closing');
      if (typeof zoomFit === 'function') zoomFit();
    }, 240);
  } else {
    sh.classList.remove('show');
  }
  document.querySelectorAll('#mBar .mb').forEach(b => b.classList.remove('on'));
  document.body.classList.remove('mobile-sheet-open');
}

/* 面板收起（不阻塞） */
function closeSheetFast(){
  const sh = $('mSheet');
  if (!sh) return;
  sh.classList.add('closing');
  setTimeout(() => {
    sh.classList.remove('show', 'closing');
    document.body.classList.remove('mobile-sheet-open');
    document.querySelectorAll('#mBar .mb').forEach(b => b.classList.remove('on'));
  }, 180);
}

/* 浮层重播动画 */
function replayOverlay(id){
  const el = $(id);
  if (!el) return;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
}

function mReplay(){
  const sh = $('mSheet');
  if (!sh) return;
  sh.classList.remove('anim');
  void sh.offsetWidth;          // 强制重排，让动画能重播
  sh.classList.add('anim');
}

function mOpen(cat, btn){
  if (M.cat === cat) { mClose(); return; }
  M.cat = cat;
  $('mSheet').classList.toggle('coach-sheet',cat==='ai');
  document.querySelectorAll('#mBar .mb').forEach(b => b.classList.toggle('on', !!btn && b === btn));
  $('mSheet').classList.add('show');
  $('mSheetBody').scrollTop=0;
  document.body.classList.add('mobile-sheet-open');
  mReplay();
  mRender();
  setTimeout(() => { if (typeof zoomFit === 'function') zoomFit(); }, 60);
}

function mRow(key, label, min, max, step, dec){
  const tgt = targetParams();
  const v = Number(tgt[key] || 0);
  const row = document.createElement('div');
  row.className = 'mrow';
  row.innerHTML = '<label>' + label + '</label>' +
    '<input type="range" min="' + min + '" max="' + max + '" step="' + step + '" value="' + v + '">' +
    '<span class="val">' + fmt(v, dec) + '</span>';
  const inp = row.querySelector('input');
  const out = row.querySelector('.val');

  const sw = (typeof swatchFor === 'function') ? swatchFor(key) : null;
  if (sw) {
    inp.classList.add('cgrad');
    inp.style.setProperty('--c1', sw[0]);
    inp.style.setProperty('--c2', sw[1]);
  }

  inp.oninput = () => {
    const t = targetParams();
    t[key] = Number(inp.value);
    out.textContent = fmt(t[key], dec);
    mSyncDots();
    schedulePreview();
  };
  return row;
}

function mRender(){
  setTimeout(mSyncDots, 0);
  if ($('mSheet') && $('mSheet').classList.contains('show')) mReplay();
  const box = $('mSheetBody');
  const sub = $('mSubBar');
  box.innerHTML = '';
  sub.innerHTML = '';
  sub.classList.remove('show');

  if (M.cat === 'preset') {
    PRESETS.forEach(name => {
      const c = document.createElement('div');
      c.className = 'mchip2';
      c.textContent = name;
      const wrap = document.createElement('div');
      wrap.className = 'mchips';
      c.onclick = async () => {
        await applyPreset(name);
        mSyncDots();
        mClose();
      };
      if (!box.firstChild) box.appendChild(wrap);
      box.firstChild.appendChild(c);
    });
    return;
  }

  if (M.cat === 'edit') {
    sub.classList.add('show');
    M_SUBS.forEach(([k, n]) => {
      const b = document.createElement('button');
      b.className = 'msub' + (M.sub === k ? ' on' : '');
      b.textContent = n;
      b.onclick = () => { M.sub = k; mRender(); };
      sub.appendChild(b);
    });

    // 颜色档：分级 / 混色（与四个分类用不同样式区分）
    if (M.sub === 'color') {
      const sep = document.createElement('span');
      sep.style.cssText = 'flex:0 0 1px;height:18px;background:#3a3a3a;margin:0 4px 0 auto';
      sub.appendChild(sep);

      const gb = document.createElement('button');
      gb.className = 'msub action';
      gb.textContent = '分级';
      gb.onclick = () => mGradeOpen();
      sub.appendChild(gb);

      const mb = document.createElement('button');
      mb.className = 'msub action';
      mb.textContent = '混色';
      mb.onclick = () => mMixOpen();
      sub.appendChild(mb);
    }

    // 「曲线」入口：只在亮度档显示（和 LR 一致）
    if (M.sub === 'light') {
      const cb = document.createElement('button');
      cb.className = 'msub';
      cb.style.marginLeft = 'auto';
      cb.innerHTML = '∿ 曲线';
      cb.onclick = () => mCurveOpen();
      sub.appendChild(cb);
    }
    (M_SUB_SLIDERS[M.sub] || []).forEach(([k, l, a, b2, st, d]) => box.appendChild(mRow(k, l, a, b2, st, d)));
    return;
  }

  if (M.cat === 'export') {
    const h = document.createElement('div');
    h.className = 'mh';
    h.textContent = '导出格式';
    box.appendChild(h);

    const grid = document.createElement('div');
    grid.className = 'mgrid';
    [['png', 'PNG 无损'], ['png16', 'PNG 16 位'], ['tiff16', 'TIFF 16 位'], ['jpeg', 'JPEG'],
     ['webp', 'WebP 无损'], ['webp_lossy', 'WebP 有损']].forEach(([v, n]) => {
      const b = document.createElement('button');
      b.className = 'mbtn2' + ($('fmt').value === v ? ' primary' : '');
      b.textContent = n;
      b.onclick = () => {
        $('fmt').value = v;
        $('fmt').dispatchEvent(new Event('change'));
        mRender();
      };
      grid.appendChild(b);
    });
    box.appendChild(grid);

    if ($('fmt').value === 'jpeg' || $('fmt').value === 'webp_lossy') {
      const q = document.createElement('div');
      q.className = 'mrow';
      q.innerHTML = '<label>质量</label>' +
        '<input type="range" min="60" max="100" step="1" value="' + ($('quality').value || 95) + '">' +
        '<span class="val">' + ($('quality').value || 95) + '</span>';
      const inp = q.querySelector('input');
      const out = q.querySelector('.val');
      inp.oninput = () => {
        $('quality').value = inp.value;
        $('quality').dispatchEvent(new Event('input'));
        out.textContent = inp.value;
      };
      box.appendChild(q);
    }

    if ($('fmt').value === 'jpeg') {
      const label = document.createElement('label');
      label.innerHTML = '<input type="checkbox"> 保留原图 GPS 位置';
      const check = label.firstChild;
      check.id = 'mobileGps';
      check.checked = $('keepGps').checked;
      check.onchange = () => { $('keepGps').checked = check.checked; };
      box.appendChild(label);
    }
    const go = document.createElement('button');
    go.className = 'mbtn2 primary';
    go.style.width = '100%';
    go.style.marginTop = '6px';
    go.textContent = '导出这张照片';
    go.onclick = () => { $('save').click(); };
    box.appendChild(go);

    const tip = document.createElement('div');
    tip.className = 'mh';
    tip.textContent = 'PNG / TIFF 无损，适合存档；JPEG / WebP 有损，体积更小';
    box.appendChild(tip);
    return;
  }

  if (M.cat === 'ai') {
    const root=document.createElement('div');
    box.appendChild(root);
    coach.mount(root);

    const cfg = document.createElement('button');
    cfg.className = 'mbtn2';
    cfg.style.cssText = 'width:100%;margin-top:6px';
    cfg.textContent = '⚙ AI 设置（词表 / 接入 API）';
    cfg.onclick = () => mAiCfgOpen();
    box.appendChild(cfg);

    return;
  }

  if (M.cat === 'mask') {
    const chips = document.createElement('div');
    chips.className = 'mchips';
    MASKS.forEach((m, i) => {
      const c = document.createElement('div');
      c.className = 'mchip2' + (i === activeMask ? ' on' : '');
      c.textContent = (m.type === 'all' ? '🌐 ' : '') + (m.customName || maskLabel(m));
      c.onclick = () => { selectMask(i); mRender(); };
      chips.appendChild(c);
    });
    box.appendChild(chips);

    const grid = document.createElement('div');
    grid.className = 'mgrid';
    grid.style.marginTop = '8px';
    [['brush','画笔'],['linear','线性'],['radial','径向'],['sky','天空'],['luminance','亮度']].forEach(([t, n]) => {
      const b = document.createElement('button');
      b.className = 'mbtn2';
      b.textContent = '+ ' + n;
      b.onclick = () => { addMask(t); mRender(); };
      grid.appendChild(b);
    });
    box.appendChild(grid);

    const m = MASKS[activeMask];

    // 画笔：开始/结束绘制
    if (m && m.type === 'brush') {
      const pen = document.createElement('button');
      pen.className = 'mbtn2' + (m.brushOn ? ' on' : '');
      pen.style.width = '100%';
      pen.textContent = m.brushOn ? '✏️ 结束绘制' : '✏️ 开始绘制';
      pen.onclick = () => {
        m.brushOn = !m.brushOn;
        if (m.brushOn) MASKS.forEach(x => { if (x !== m) x.brushOn = false; });
        overlaySync(); mRender();
      };
      box.appendChild(pen);
    }

    // 手动调整：跳到「编辑」面板，滑杆就作用在当前蒙版上
    const row = document.createElement('div');
    row.className = 'mgrid';
    row.style.marginTop = '6px';

    const editBtn = document.createElement('button');
    editBtn.className = 'mbtn2 primary';
    editBtn.textContent = '去「编辑」调当前蒙版';
    editBtn.onclick = () => {
      M.sub = 'light';
      const eb = document.querySelector('#mBar .mb[data-cat="edit"]');
      if (eb) mOpen('edit', eb);
    };
    row.appendChild(editBtn);

    if (m && m.type !== 'all') {
      const delBtn = document.createElement('button');
      delBtn.className = 'mbtn2';
      delBtn.style.color = '#e08a8a';
      delBtn.textContent = '删除蒙版';
      delBtn.onclick = () => {
        removeMask(activeMask);
        setTimeout(() => mRender(), 60);
      };
      row.appendChild(delBtn);
    }
    box.appendChild(row);

    const tip = document.createElement('div');
    tip.className = 'mh';
    tip.textContent = (m && m.type !== 'all')
      ? '当前选中「' + (m.customName || maskLabel(m)) + '」，编辑里的滑杆只作用于它'
      : '当前是整张图片，编辑里的滑杆调全图';
    box.appendChild(tip);

    return;
  }
}

/* ---------- 手机端：一键自动 ---------- */
async function mAutoTone(){
  if (!imageKey) { $('status').textContent = '先导入一张照片'; return; }
  $('status').textContent = '自动分析中…';
  try {
    const res = await fetch('/api/auto', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ key: imageKey })
    });
    const d = await res.json();
    if (!d.ok) throw new Error(d.error || '分析失败');
    const t = targetParams();
    Object.entries(d.params || {}).forEach(([k, v]) => {
      if (k in P) t[k] = Number(t[k] || 0) + Number(v);
    });
    mRender();
    schedulePreview();
    const st = d.stats || {};
    $('status').textContent = '自动完成：曝光 ' + d.params.exposure +
      '，对比 ' + d.params.contrast + '，自然饱和 ' + d.params.vibrance;
  } catch (err) {
    $('status').textContent = '自动失败：' + err.message;
  }
}

/* ---------- 手机端：AI 修图 ---------- */
function mAiCfgOpen(){ $('mAiCfg').openSettings(); }
function mAiCfgBind(){ bindSettings('mAi','mAiCfg','mAiCfgDone',true); }

/* ---------- 手机端：颜色分级 ---------- */
const MG = { zone: 'shadow', bound: false, hue: 0, sat: 0 };

const MG_KEYS = {
  shadow: ['grade_shadow_hue', 'grade_shadow_sat'],
  mid: ['grade_mid_hue', 'grade_mid_sat'],
  high: ['grade_high_hue', 'grade_high_sat'],
};

function mGradeOpen(){
  closeSheetFast();
  document.body.classList.add('grade-open');
  $('mCurve').classList.remove('show');
  replayOverlay('mGrade');
  mGradeLoadZone();
  requestAnimationFrame(() => { mGradeResize(); });
}

function mGradeClose(){
  const el = $('mGrade');
  el.classList.add('closing');
  setTimeout(() => {
    el.classList.remove('show', 'closing');
    document.body.classList.remove('grade-open');
  }, 220);
  schedulePreview();
}

function mGradeLoadZone(){
  const t = targetParams();
  const [hk, sk] = MG_KEYS[MG.zone];
  MG.hue = Number(t[hk] !== undefined ? t[hk] : 0);
  MG.sat = Number(t[sk] !== undefined ? t[sk] : 0);
  $('mGradeSat').value = MG.sat;
  $('mGradeSatVal').textContent = Math.round(MG.sat);
  document.querySelectorAll('#mGrade .gtab').forEach(b => b.classList.toggle('on', b.dataset.zone === MG.zone));
  mGradeDraw();
}

function mGradeResize(){
  const cv = $('mGradeWheel');
  if (!cv) return;
  const r = cv.getBoundingClientRect();
  cv.width = Math.max(120, Math.round(r.width));
  cv.height = Math.max(120, Math.round(r.height));
  mGradeDraw();
}

function mGradeDraw(){
  const cv = $('mGradeWheel');
  if (!cv || !cv.width) return;
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height, cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - 2;
  ctx.clearRect(0, 0, W, H);

  const step = 2;
  for (let x = -R; x <= R; x += step) {
    for (let y = -R; y <= R; y += step) {
      const d = Math.hypot(x, y);
      if (d > R) continue;
      const hue = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
      const sat = d / R;
      ctx.fillStyle = 'hsl(' + hue + ',100%,' + (60 - sat * 10) + '%)';
      ctx.globalAlpha = sat * 0.95;
      ctx.fillRect(cx + x, cy + y, step, step);
    }
  }
  ctx.globalAlpha = 1;
  // 白色底
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
  ctx.globalCompositeOperation = 'source-over';

  // 当前位置
  if (MG.sat > 0.5) {
    const a = MG.hue * Math.PI / 180;
    const d = (MG.sat / 100) * R;
    const px = cx + Math.cos(a) * d, py = cy + Math.sin(a) * d;
    ctx.beginPath(); ctx.arc(px, py, 10, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.fill();
    ctx.strokeStyle = '#111'; ctx.lineWidth = 2; ctx.stroke();
  }
}

let mGradeTimer = null;
function mGradeLive(){
  clearTimeout(mGradeTimer);
  mGradeTimer = setTimeout(() => { schedulePreview(); }, 240);
}

function mGradeBind(){
  if (MG.bound) return;
  MG.bound = true;
  const cv = $('mGradeWheel');

  const pick = (e) => {
    const r = cv.getBoundingClientRect();
    const x = e.clientX - r.left - r.width / 2;
    const y = e.clientY - r.top - r.height / 2;
    const R = Math.min(r.width, r.height) / 2;
    const sat = Math.min(1, Math.hypot(x, y) / R);
    const hue = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    MG.hue = Math.round(hue);
    MG.sat = Math.round(sat * 100);

    const t = targetParams();
    const [hk, sk] = MG_KEYS[MG.zone];
    t[hk] = MG.hue;
    t[sk] = MG.sat;
    $('mGradeSat').value = MG.sat;
    $('mGradeSatVal').textContent = MG.sat;
    mGradeDraw();
  };

  cv.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    pick(e);
    try { cv.setPointerCapture(e.pointerId); } catch (err) {}
  });
  cv.addEventListener('pointermove', (e) => {
    if (!e.buttons) return;
    pick(e);
    mGradeLive();
  });
  cv.addEventListener('pointerup', () => schedulePreview());

  $('mGradeSat').oninput = (e) => {
    MG.sat = Number(e.target.value);
    $('mGradeSatVal').textContent = MG.sat;
    const t = targetParams();
    t[MG_KEYS[MG.zone][1]] = MG.sat;
    mGradeDraw();
    schedulePreview();
  };

  document.querySelectorAll('#mGrade .gtab').forEach(b => {
    b.onclick = () => { MG.zone = b.dataset.zone; mGradeLoadZone(); };
  });

  $('mGradeReset').onclick = () => {
    const t = targetParams();
    t[MG_KEYS[MG.zone][1]] = 0;
    MG.sat = 0;
    $('mGradeSat').value = 0;
    $('mGradeSatVal').textContent = 0;
    mGradeDraw();
    schedulePreview();
  };

  $('mGradeDone').onclick = () => mGradeClose();
}

/* ---------- 手机端：混色（HSL） ---------- */
const MIX_COLORS = [
  ['red', '红', '#ff4d4d'], ['orange', '橙', '#ff9a3c'], ['yellow', '黄', '#ffd93b'],
  ['green', '绿', '#3ddc63'], ['aqua', '青', '#2fd6c3'], ['blue', '蓝', '#3d8bfd'],
  ['purple', '紫', '#9b5cf6'], ['magenta', '洋红', '#ff5ac8'],
];
const MM = { color: 'red', bound: false };

function shiftHue(hex, deg){
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  h = ((h * 360 + deg) % 360 + 360) % 360 / 360;
  const hue2rgb = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  let rr, gg, bb;
  if (s === 0) { rr = gg = bb = l; }
  else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    rr = hue2rgb(p, q, h + 1 / 3);
    gg = hue2rgb(p, q, h);
    bb = hue2rgb(p, q, h - 1 / 3);
  }
  const to = (v) => Math.round(v * 255).toString(16).padStart(2, '0');
  return '#' + to(rr) + to(gg) + to(bb);
}

function mMixOpen(){
  closeSheetFast();
  document.body.classList.add('mix-open');
  $('mCurve').classList.remove('show');
  replayOverlay('mMix');
  mMixRender();
}

function mMixClose(){
  const el = $('mMix');
  el.classList.add('closing');
  setTimeout(() => {
    el.classList.remove('show', 'closing');
    document.body.classList.remove('mix-open');
  }, 220);
  schedulePreview();
}

function mMixRender(){
  const chips = $('mMixChips');
  chips.innerHTML = '';
  MIX_COLORS.forEach(([k, n, c]) => {
    const b = document.createElement('button');
    b.className = 'mmchip' + (MM.color === k ? ' on' : '');
    b.title = n;
    b.style.background = c;
    b.onclick = () => { MM.color = k; mMixRender(); };
    chips.appendChild(b);
  });

  const body = $('mMixBody');
  body.innerHTML = '';
  [['_hue', '色相', -100, 100], ['_sat', '饱和', -100, 100], ['_lum', '明度', -100, 100]]
    .forEach(([suffix, label, min, max]) => {
      const key = MM.color + suffix;
      const t = targetParams();
      const v = Number(t[key] || 0);
      const row = document.createElement('div');
      row.className = 'mrow';
      row.innerHTML = '<label>' + label + '</label>' +
        '<input type="range" min="' + min + '" max="' + max + '" step="1" value="' + v + '">' +
        '<span class="val">' + v + '</span>';
      body.appendChild(row);
      const inp = row.querySelector('input');
      const out = row.querySelector('.val');

      const c = (MIX_COLORS.find(x => x[0] === MM.color) || [])[2] || '#888';
      if (suffix === '_hue') {
        inp.classList.add('cgrad');
        inp.style.setProperty('--c1', shiftHue(c, -35));
        inp.style.setProperty('--c2', shiftHue(c, 35));
      } else if (suffix === '_sat') {
        inp.classList.add('cgrad');
        inp.style.setProperty('--c1', '#8a8a8a');
        inp.style.setProperty('--c2', c);
      } else {
        inp.classList.add('cgrad3');
        inp.style.setProperty('--c1', '#101010');
        inp.style.setProperty('--c2', c);
        inp.style.setProperty('--c3', '#ffffff');
      }

      inp.oninput = () => {
        const tt = targetParams();
        tt[key] = Number(inp.value);
        out.textContent = inp.value;
        schedulePreview();
      };
    });
}

function mMixBind(){
  if (MM.bound) return;
  MM.bound = true;
  $('mMixDone').onclick = () => mMixClose();
}


/* ---------- 改动标记（小圆点） ---------- */
const M_GROUPS = {
  light: ['exposure','contrast','highlights','shadows','whites','blacks'],
  color: ['temp','tint','vibrance','saturation'],
  effect: ['clarity','dehaze','vignette','grain','split_teal','split_magenta','split_orange',
           'grade_shadow_sat','grade_mid_sat','grade_high_sat'],
  detail: ['sharpness','denoise','chromaNR','edgeBoost','lensLight','fadeFilm'],
};

function mGroupDirty(){
  const t = targetParams() || {};
  const out = {};
  Object.entries(M_GROUPS).forEach(([k, keys]) => {
    out[k] = keys.some(x => Math.abs(Number(t[x] || 0)) > 0.001);
  });
  out.mask = MASKS.some(m => m.type !== 'all' &&
    (Object.keys(m.params || {}).some(k => Math.abs(Number(m.params[k] || 0)) > 0.001) ||
     (m.curves && JSON.stringify(m.curves) !== JSON.stringify({rgb:[[0,0],[1,1]],r:[[0,0],[1,1]],g:[[0,0],[1,1]],b:[[0,0],[1,1]]}))));
  out.preset = Object.keys(P).some(k => Math.abs(Number(P[k] || 0)) > 0.001);
  out.grade = ['grade_shadow_sat','grade_mid_sat','grade_high_sat'].some(k => Math.abs(Number(t[k] || 0)) > 0.001);
  out.mix = ['red','orange','yellow','green','aqua','blue','purple','magenta']
    .some(c => ['_hue','_sat','_lum'].some(s => Math.abs(Number(t[c + s] || 0)) > 0.001));
  return out;
}

function mSyncDots(){
  if (!M.isMobile) return;
  const d = mGroupDirty();

  document.querySelectorAll('#mBar .mb').forEach(b => {
    const cat = b.dataset.cat;
    const on = cat === 'mask' ? d.mask : (cat === 'preset' ? d.preset : true);
    b.classList.toggle('hasdot', cat === 'mask' ? d.mask : false);
  });

  document.querySelectorAll('#mSubBar .msub').forEach(b => {
    const txt = b.textContent.trim();
    if (txt === '亮度') b.classList.toggle('hasdot', d.light);
    else if (txt === '颜色') b.classList.toggle('hasdot', d.color);
    else if (txt === '效果') b.classList.toggle('hasdot', d.effect);
    else if (txt === '细节') b.classList.toggle('hasdot', d.detail);
    else if (txt === '分级') b.classList.toggle('hasdot', d.grade);
    else if (txt === '混色') b.classList.toggle('hasdot', d.mix);
  });
}

/* ---------- 手机端曲线编辑器 ---------- */
const MC = { ch: 'rgb', drag: -1, bound: false };

function mCurveOpen(){
  document.body.classList.add('curve-open');
  $('mCurve').classList.add('show');
  MC.ch = 'rgb';
  document.querySelectorAll('#mCurve .mcCh').forEach(b => b.classList.toggle('on', b.dataset.ch === 'rgb'));
  requestAnimationFrame(() => { mCurveResize(); mCurveDraw(); });
}

let mCurveTimer = null;
function mCurveLive(){
  clearTimeout(mCurveTimer);
  mCurveTimer = setTimeout(() => { schedulePreview(); }, 220);
}

function mCurveClose(){
  document.body.classList.remove('curve-open');
  $('mCurve').classList.remove('show');
  schedulePreview();
}

function mCurveResize(){
  const cv = $('mCurveCanvas');
  const stage = cv.parentElement.getBoundingClientRect();
  cv.width = Math.round(stage.width);
  cv.height = Math.round(stage.height);
}

function mCurvePts(){
  return (CURVES[MC.ch] || [[0,0],[1,1]]).slice().sort((a,b) => a[0]-b[0]);
}

function mCurveDraw(){
  const cv = $('mCurveCanvas');
  if (!cv || !cv.width) return;
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);

  // 网格
  ctx.strokeStyle = 'rgba(255,255,255,.14)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath(); ctx.moveTo(i * W / 4, 0); ctx.lineTo(i * W / 4, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i * H / 4); ctx.lineTo(W, i * H / 4); ctx.stroke();
  }
  // 对角线
  ctx.strokeStyle = 'rgba(255,255,255,.22)';
  ctx.beginPath(); ctx.moveTo(0, H); ctx.lineTo(W, 0); ctx.stroke();

  const color = MC.ch === 'rgb' ? '#ffffff'
    : MC.ch === 'r' ? '#ff5a5a' : MC.ch === 'g' ? '#4fbf5f' : '#4a90d9';

  const pts = mCurvePts();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i <= 120; i++) {
    const x = i / 120;
    const y = (typeof evalCurve === 'function') ? evalCurve(pts, x) : x;
    const px = x * W, py = (1 - y) * H;
    i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
  }
  ctx.stroke();

  pts.forEach(p => {
    ctx.beginPath();
    ctx.arc(p[0] * W, (1 - p[1]) * H, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#111';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
  });
}

function mCurveBind(){
  if (MC.bound) return;
  MC.bound = true;
  const cv = $('mCurveCanvas');

  const norm = (e) => {
    const r = cv.getBoundingClientRect();
    return [
      Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height)),
    ];
  };
  const hit = (e) => {
    const r = cv.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    let best = -1, bd = 22;
    mCurvePts().forEach((p, i) => {
      const d = Math.hypot(p[0] * r.width - x, (1 - p[1]) * r.height - y);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  };

  cv.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const pts = CURVES[MC.ch];
    let idx = hit(e);
    if (idx < 0) {
      const [nx, ny] = norm(e);
      pts.push([nx, ny]);
      pts.sort((a, b) => a[0] - b[0]);
      idx = pts.findIndex(p => Math.abs(p[0] - nx) < 1e-6);
    }
    MC.drag = idx;
    try { cv.setPointerCapture(e.pointerId); } catch (err) {}
    mCurveDraw();
  });

  cv.addEventListener('pointermove', (e) => {
    if (MC.drag < 0) return;
    const pts = CURVES[MC.ch];
    const [nx, ny] = norm(e);
    pts[MC.drag][1] = ny;
    const edge = MC.drag === 0 || MC.drag === pts.length - 1;
    if (!edge) {
      pts[MC.drag][0] = nx;
      const cur = pts[MC.drag];
      pts.sort((a, b) => a[0] - b[0]);
      MC.drag = pts.indexOf(cur);
    }
    mCurveDraw();
    mCurveLive();
  });

  cv.addEventListener('pointerup', () => { MC.drag = -1; mCurveDraw(); });
  cv.addEventListener('pointercancel', () => { MC.drag = -1; mCurveDraw(); });

  cv.addEventListener('dblclick', (e) => {
    const idx = hit(e);
    const pts = CURVES[MC.ch];
    if (idx > 0 && idx < pts.length - 1) {
      pts.splice(idx, 1);
      mCurveDraw();
      mCurveLive();
    }
  });

  document.querySelectorAll('#mCurve .mcCh').forEach(b => {
    b.onclick = () => {
      MC.ch = b.dataset.ch;
      document.querySelectorAll('#mCurve .mcCh').forEach(x => x.classList.toggle('on', x === b));
      mCurveDraw();
    };
  });

  $('mCurveReset').onclick = () => {
    CURVES[MC.ch] = [[0,0],[1,1]];
    mCurveDraw();
    mCurveLive();
  };

  $('mCurveDone').onclick = () => mCurveClose();

  window.addEventListener('resize', () => {
    if ($('mCurve').classList.contains('show')) { mCurveResize(); mCurveDraw(); }
  });
}

/* 顶部按钮状态随历史变化 */
function mSyncTop(){
  if (!$('mUndo')) return;
  $('mUndo').disabled = histIdx <= 0;
  $('mRedo').disabled = histIdx < 0 || histIdx >= history.length - 1;
}

function updateHistoryButtons(){
  updateHistoryButtonsCore();
  if (M.isMobile) mSyncTop();
}

/* 长按画布看原图 */
function mLongPressBind(){
  const view = $('canvasView');
  if (!view || view.dataset.lp) return;
  view.dataset.lp = '1';
  let timer = null, showing = false;

  const start = (e) => {
    if (!beforeUrl || !afterUrl) return;
    timer = setTimeout(() => {
      const img = $('canvasImg');
      if (!img) return;
      showing = true;
      img.src = beforeUrl;
      $('status').textContent = '原图（松开恢复）';
    }, 320);
  };
  const end = () => {
    clearTimeout(timer);
    if (showing) {
      const img = $('canvasImg');
      if (img && afterUrl) img.src = afterUrl;
      showing = false;
      $('status').textContent = '';
    }
  };
  view.addEventListener('pointerdown', start);
  view.addEventListener('pointerup', end);
  view.addEventListener('pointerleave', end);
  view.addEventListener('pointercancel', end);
}

/* 换图后同步标题/分享按钮 */
const _origShowImage2 = showImage;
showImage = function(url, isAfter){
  _origShowImage2(url, isAfter);
  if ($('mTitle')) {
    const n = $('filename') ? $('filename').textContent : '';
    $('mTitle').textContent = (n && n !== '未选择文件') ? n : '影野';
  }
  if ($('mShare')) $('mShare').disabled = !isAfter;
  if (M.isMobile && M.cat && M.cat !== 'ai') mRender();
};

window.addEventListener('resize', () => {
  const mobile = isMobileView();
  if (mobile !== M.isMobile) { M.isMobile = mobile; if (mobile) mInit(); else coach.mount($('coachDesktop')); }
});

function clearPhotoEdits(){
  Object.keys(P).forEach(k=>P[k]=0);
  for(const k of ['rgb','r','g','b']) CURVES[k]=[[0,0],[1,1]];
  for(const k of Object.keys(BRUSH)) delete BRUSH[k];
  MASKS.length=0;activeMask=-1;ensureDefaultMask();
  referenceLook=null; $('lut').value='';$('lutStrength').value=80;$('lv').textContent='80%';
  coach.reset();studio.refresh();
}
function bootInit(){
  studio=Studio.create({
    drop:openPhoto,fit:()=>{if(imageKey)overlaySync();},
    look:()=>referenceLook,
    setLook(ref){referenceLook=ref;schedulePreview();},
    snapshot:editState,
    restore(state){restoreEdit({state,image:afterUrl});schedulePreview();},
    async draft(key,op,value){
      const response=await fetch('/api/draft',{method:'POST',headers:{'Content-Type':'application/json','X-Yingye':'draft'},
        body:JSON.stringify({key,op,value}),keepalive:op==='write' && value.state.length<20000});
      const data=await response.json();
      if(!data.ok)throw Error('工程存储不可用');
      return data.value;
    },
    add(m){
      ensureDefaultMask(); if(MASKS.length>8)return false;
      MASKS.push({...m,id:maskSeq++});
      activeMask=MASKS.length-1;buildPanels();schedulePreview();flashMask(activeMask);return true;
    },
    batch(include,format){
      const settings=JSON.stringify({params:P,curves:activeCurves(),masks:include?masksPayload():[],
        referenceLook,lut:$('lut').value,lutStrength:Number($('lutStrength').value)/100,format,quality:95});
      return async file=>{
        const data=b64(await file.arrayBuffer());
        const res=await fetch('/api/batch',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({...JSON.parse(settings),name:file.name,data})});
        if(!(res.headers.get('content-type')||'').startsWith('image/'))throw Error((await res.json()).error||'导出失败');
        return res.blob();
      };
    }
  });
  aiCfgBind();
  mInit();
  mSyncTop();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootInit);
} else {
  bootInit();
}
</script>

<div class="cfgMask" id="aiCfgModal">
  <div class="cfgCard">
    <div class="cfgTitle"><span class="cfgIco">⚙</span>AI 设置</div>

    <div class="cfgField">
      <label>理解方式</label>
      <div class="cfgSeg">
        <button id="aiModeRules">词表理解</button>
        <button id="aiModeApi">接入 API</button>
      </div>
    </div>

    <div id="aiApiFields" style="display:none">
      <div class="cfgField">
        <label>接口地址</label>
        <input id="aiBase" placeholder="https://api.deepseek.com" spellcheck="false">
      </div>
      <div class="cfgField">
        <label>模型名</label>
        <input id="aiModel" placeholder="deepseek-flash" spellcheck="false">
      </div>
      <div class="cfgField">
        <label>API Key</label>
        <input id="aiKey" type="password" placeholder="sk-..." spellcheck="false">
        <div class="cfgHint" id="aiKeyHint"></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin:10px 0">
      <button class="cfgBtn" id="aiFlash">Flash</button><button class="cfgBtn" id="aiPro">Pro</button>
      <button class="cfgBtn" id="aiTest">测试连接</button>
      <button class="cfgBtn" id="aiDelete" style="color:#ff8585">删除密钥</button></div>
      <div style="font-size:12px;color:#aaa">快选会切换到 DeepSeek。测试仅发送短文本，可能产生少量费用。</div>
      </div>
    </div>

    <div class="cfgActions">
      <button class="cfgBtn" id="aiCfgCancel">取消</button>
      <button class="cfgBtn primary" id="aiCfgSave">保存</button>
    </div>
  </div>
</div>

<div id="mTop">
  <button class="mImport" id="mPick">＋ 导入</button>
  <span class="mtitle" id="mTitle">影野</span>
  <button class="mico" id="mUndo" title="撤销">↶</button>
  <button class="mico" id="mRedo" title="重做">↷</button>
  <button class="mico" id="mShare" title="导出" disabled>⤓</button>
  <button class="mico" id="mMore" title="更多">⋯</button>
</div>

<div id="mMenu">
  <button class="mMenuItem" id="mExportCfg">导出设置</button>
  <button class="mMenuItem" id="mReset">重置全部参数</button>
</div>

<div id="mBar">
  <button class="yyLaunch" type="button"><span>▥</span>工作台</button>
  <button class="mb" data-cat="preset"><span class="ic">◐</span>预设</button>
  <button class="mb" data-cat="edit"><span class="ic">☰</span>编辑</button>
  <button class="mb" data-cat="mask"><span class="ic">◑</span>蒙版</button>
  <button class="mb" data-cat="ai"><span class="ic">✦</span>AI 修图</button>
</div>

<div class="cfgMask mobile" id="mAiCfg">
  <div class="cfgCard">
    <div class="cfgHead">
      <span class="cfgTitle" style="margin:0">AI 设置</span>
      <button class="cfgDone" id="mAiCfgDone">完成</button>
    </div>

    <div class="cfgField">
      <label>理解方式</label>
      <div class="cfgSeg">
        <button id="mAiModeRules">词表理解</button>
        <button id="mAiModeApi">接入 API</button>
      </div>
    </div>

    <div id="mAiApiFields" style="display:none">
      <div class="cfgField">
        <label>接口地址</label>
        <input id="mAiBase" placeholder="https://api.deepseek.com" spellcheck="false">
      </div>
      <div class="cfgField">
        <label>模型名</label>
        <input id="mAiModel" placeholder="deepseek-flash" spellcheck="false">
      </div>
      <div class="cfgField">
        <label>API Key</label>
        <input id="mAiKey" type="password" placeholder="sk-..." spellcheck="false">
        <div class="cfgHint" id="mAiKeyHint"></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin:10px 0">
      <button class="cfgBtn" id="mAiFlash">Flash</button><button class="cfgBtn" id="mAiPro">Pro</button>
      <button class="cfgBtn" id="mAiTest">测试连接</button>
      <button class="cfgBtn" id="mAiDelete" style="color:#ff8585">删除密钥</button></div>
      <div style="font-size:12px;color:#aaa">快选会切换到 DeepSeek。测试仅发送短文本，可能产生少量费用。</div>
      </div>
    </div>
  </div>
</div>

<div id="mGrade">
  <div class="mcTop"><span class="t">颜色分级</span><button id="mGradeDone">完成</button></div>
  <div class="mcTabs">
    <button class="gtab on" data-zone="shadow">阴影</button>
    <button class="gtab" data-zone="mid">中间调</button>
    <button class="gtab" data-zone="high">高光</button>
  </div>
  <div class="mcStage"><canvas id="mGradeWheel"></canvas></div>
  <div class="mcBottom">
    <div class="mrow" style="flex:1;margin:0 14px">
      <label>饱和</label>
      <input type="range" id="mGradeSat" min="0" max="100" value="0">
      <span class="val" id="mGradeSatVal">0</span>
    </div>
    <button class="mcReset" id="mGradeReset">↺</button>
  </div>
</div>

<div id="mMix">
  <div class="mcTop"><span class="t">混色</span><button id="mMixDone">完成</button></div>
  <div class="mcTabs mcMixChips" id="mMixChips"></div>
  <div id="mMixBody" style="padding:6px 14px 0"></div>
</div>

<div id="mCurve">
  <div class="mcTop">
    <span class="t">曲线</span>
    <button id="mCurveDone">完成</button>
  </div>
  <div class="mcStage"><canvas id="mCurveCanvas"></canvas></div>
  <div class="mcBottom">
    <button class="mcCh on" data-ch="rgb"></button>
    <button class="mcCh" data-ch="r"></button>
    <button class="mcCh" data-ch="g"></button>
    <button class="mcCh" data-ch="b"></button>
    <button class="mcReset" id="mCurveReset">↺</button>
  </div>
</div>

<div id="mSheet">
  <div class="handle" id="mHandle"></div>
  <div id="mSubBar"></div>
  <div id="mSheetBody"></div>
</div>

</body></html>
'''


RAW_EXTS = {".cr2", ".cr3", ".nef", ".arw", ".dng", ".raf", ".orf", ".rw2", ".pef", ".srw"}
HEIC_EXTS = {".heic", ".heif"}


def _load_heic(raw):
    """iPhone 的 HEIC：用 pillow-heif 解码，转成 BGR"""
    import pillow_heif
    from PIL import Image
    pillow_heif.register_heif_opener()
    im = Image.open(io.BytesIO(raw))
    im = im.convert("RGB")
    arr = np.array(im)
    return cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)


def _load_raw(raw):
    """保留 RAW 解码后的 16 位 sRGB 数据。"""
    import rawpy

    with rawpy.imread(io.BytesIO(raw)) as rp:
        try:
            rgb16 = rp.postprocess(
                use_camera_wb=True,
                no_auto_bright=False,
                output_bps=16,
                gamma=(2.222, 4.5),
                output_color=rawpy.ColorSpace.sRGB,
                highlight_mode=rawpy.HighlightMode.Blend,          # 混合式高光恢复
                demosaic_algorithm=rawpy.DemosaicAlgorithm.AHD,
            )
        except Exception:
            # 老机型 / 特殊压缩：退回默认参数
            rgb16 = rp.postprocess(use_camera_wb=True, output_bps=16)

    if rgb16.dtype != np.uint16:
        raise ValueError("解码器没有返回 16 位图像")
    return cv2.cvtColor(rgb16, cv2.COLOR_RGB2BGR)


def preview8(img):
    if img.dtype == np.uint8:
        return img
    return cv2.convertScaleAbs(img, alpha=1/257)


def load_image(raw, name=""):
    ext = ""
    if name and "." in name:
        ext = os.path.splitext(name)[1].lower()

    if ext in RAW_EXTS:
        try:
            return _load_raw(raw)
        except Exception as exc:
            raise ValueError(
                "RAW 解码失败（可能是太新的机型）：" + str(exc)[:100]
                + "。可先用佳能 DPP / Adobe DNG Converter 转成 DNG 再导入"
            )

    if ext in HEIC_EXTS:
        try:
            return _load_heic(raw)
        except Exception as exc:
            raise ValueError("HEIC 解码失败：" + str(exc)[:80])

    img = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_ANYDEPTH)
    if img is not None:
        if img.dtype not in (np.uint8, np.uint16):
            raise ValueError("目前仅支持 8 位或 16 位整数图像")
        return img

    # 没有扩展名 / OpenCV 不认识时，再试 HEIC 和 RAW
    try:
        return _load_heic(raw)
    except Exception:
        pass
    try:
        return _load_raw(raw)
    except Exception:
        pass

    raise ValueError("这张图读不了（支持 JPG/PNG/WebP/TIFF/BMP/HEIC/RAW）")


with open(os.path.join(os.path.dirname(__file__), "coach.js"), encoding="utf8") as coach_source:
    PAGE = PAGE.replace("/*__PHOTO_COACH__*/", coach_source.read())


with open(os.path.join(os.path.dirname(__file__), "studio.js"), encoding="utf8") as studio_source:
    PAGE = PAGE.replace("/*__STUDIO__*/", studio_source.read())


def encode_jpeg(img, quality=92):
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    return buf.tobytes()


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, ctype="text/html; charset=utf-8", extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store, max-age=0")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj):
        self._send(200, json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                   "application/json; charset=utf-8")

    def do_GET(self):
        path = self.path.split("?")[0]
        if path in ("/", "/index.html"):
            self._send(200, PAGE.encode("utf-8"))
        elif path == "/api/ai-settings":
            self._ai_settings()
        elif path == "/api/luts":
            names = list(BUILTIN.keys())
            for f in os.listdir(LUT_DIR):
                if f.lower().endswith(".cube"):
                    names.append(f)
            self._json({"luts": names})
        else:
            self._send(404, b"not found", "text/plain")

    def do_POST(self):
        path = self.path.split("?")[0]
        if path == "/api/draft":
            self._draft()
            return
        if path == "/api/batch":
            self._export(batch=True)
            return
        if path == "/api/upload":
            self._upload()
            return

        if path == "/api/preview":
            self._preview()
            return

        if path == "/api/auto":
            self._auto()
            return

        if path == "/api/ai-settings":
            self._ai_settings()
            return

        if path == "/api/coach":
            self._coach()
            return
        if path == "/api/ai-apply":
            self._ai_apply()
            return

        if path == "/api/ai-mask":
            self._ai_mask()
            return

        if path == "/api/mask":
            self._mask_preview()
            return

        if path == "/api/style":
            self._style()
            return

        if path == "/api/ai":
            self._ai()
            return

        if path == "/api/export":
            self._export()
            return

        if path != "/api/grade":
            self._json({"ok": False, "error": "未知接口"})
            return

        try:
            payload = self._read_json()
            raw = base64.b64decode(payload.get("data", ""))
            img = load_image(raw, payload.get("name", ""))

            out, params, hits = self._render(img, payload, 1600)
            data = encode_jpeg(out)

            os.makedirs(OUT, exist_ok=True)
            cv2.imwrite(os.path.join(OUT, "last_out.jpg"), out, [int(cv2.IMWRITE_JPEG_QUALITY), 95])

            self._json({
                "ok": True, "hits": hits, "params": params,
                "image": "data:image/jpeg;base64," + base64.b64encode(data).decode(),
            })
        except Exception as exc:  # noqa: BLE001
            self._json({"ok": False, "error": str(exc)})

    def _read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        return json.loads(self.rfile.read(length) or b"{}")

    def _draft(self):
        try:
            host = self.headers.get("Host", "")
            if (self.headers.get("X-Yingye") != "draft" or
                    host.split(":")[0] not in ("127.0.0.1", "localhost") or
                    self.headers.get("Origin", "http://" + host) != "http://" + host):
                raise ValueError()
            payload = self._read_json()
            key = payload.get("key", "")
            if key != "favorite" and not re.fullmatch("[0-9a-f]{16}", key):
                raise ValueError()
            path = ai_mod._CONF.parent / "drafts" / (key + ".json")
            op = payload.get("op")
            value = None
            with CACHE_LOCK:
                if op == "read":
                    if path.exists():
                        value = json.loads(path.read_text("utf8"))
                elif op == "write":
                    record = payload["value"]
                    if record.get("schema") != 1 or not isinstance(record.get("state"), str):
                        raise ValueError()
                    ai_mod._write(path, record)
                elif op == "delete":
                    path.unlink(missing_ok=True)
                else:
                    raise ValueError()
            self._json({"ok": True, "value": value})
        except Exception:
            self._json({"ok": False, "error": "本机工程无法读写"})

    def _upload(self):
        try:
            payload = self._read_json()
            raw = base64.b64decode(payload.get("data", ""))
            img = load_image(raw, payload.get("name", ""))
            key = hashlib.sha1(raw).hexdigest()[:16]
            with CACHE_LOCK:
                CACHE[key] = img
                _remember_meta(key, raw)
                if key in CACHE_ORDER:
                    CACHE_ORDER.remove(key)
                CACHE_ORDER.append(key)
                while len(CACHE_ORDER) > 1 and (len(CACHE_ORDER) > 3 or
                        sum(frame.nbytes for frame in CACHE.values()) > 384 * 1024**2):
                    expired = CACHE_ORDER.pop(0)
                    CACHE.pop(expired, None)
                    META.pop(expired, None)

            h, w = img.shape[:2]
            scale = min(1, 512 / max(w, h))
            small = cv2.resize(img, (max(1, round(w*scale)), max(1, round(h*scale))), interpolation=cv2.INTER_AREA)
            thumb = "data:image/jpeg;base64," + base64.b64encode(encode_jpeg(preview8(small), 85)).decode()
            self._json({"ok": True, "key": key, "width": w, "height": h, "thumbnail": thumb})
        except Exception as exc:  # noqa: BLE001
            self._json({"ok": False, "error": str(exc)})

    def _params_from(self, payload):
        prompt = payload.get("prompt", "")
        reason = ""
        if payload.get("ai") and prompt.strip() and ai_mod.available():
            if prompt in AI_CACHE:
                ai_params, reason = AI_CACHE[prompt]
            else:
                try:
                    ai_params, reason = ai_mod.ask(prompt)
                    AI_CACHE[prompt] = (ai_params, reason)
                except Exception as exc:  # 没网/没 key 就退回规则
                    ai_params, reason = {}, "AI 不可用：" + str(exc)[:60]
            nl_params = {k: float(v) for k, v in ai_params.items() if k in DEFAULTS}
            hits = (["AI：" + prompt] if ai_params else []) or ["AI(回退规则)"]
            if not ai_params:
                nl_params, hits = parse(prompt)
            self._last_reason = reason
            merged = dict(DEFAULTS)
            merged.update(nl_params)
            for k, v in (payload.get("params") or {}).items():
                if k in DEFAULTS and abs(float(v)) > 1e-6:
                    merged[k] = merged.get(k, 0.0) + float(v)
            return merged, hits

        nl_params, hits = parse(prompt)
        merged = dict(DEFAULTS)
        merged.update({k: float(v) for k, v in nl_params.items() if k in DEFAULTS})
        for k, v in (payload.get("params") or {}).items():
            if k in DEFAULTS and abs(float(v)) > 1e-6:
                merged[k] = merged.get(k, 0.0) + float(v)
        return merged, hits

    def _render(self, img, payload, max_side, *, depth=8, strip_pixels=1_500_000):
        h, w = img.shape[:2]
        if max(h, w) > max_side:
            sc = max_side / max(h, w)
            img = cv2.resize(img, (max(1, round(w*sc)), max(1, round(h*sc))),
                             interpolation=cv2.INTER_AREA)
            h, w = img.shape[:2]
        params, hits = self._params_from(payload)
        ctx = render_context(img, params)
        layers = payload.get("masks") or []
        mode = payload.get("region")
        proxy = preview8(img) if layers or mode in ("sky", "ground") else None
        result = np.empty((h, w, 3), dtype=np.float32)
        lut = payload.get("lut")
        strength = float(payload.get("lutStrength", 1))

        def develop(settings, curves, alpha=None, local=False):
            # Context is global. Include the support of every spatial filter.
            shared = render_context(img, settings) if local else ctx
            shared["gpu"] = payload.get("gpu") is True
            rows = max(1, strip_pixels // w)
            halo = 19
            if settings.get("clarity"):
                halo += int(np.ceil(4*shared["sigma"]))
                rows = max(rows, 2*halo)
            if any(settings.get(k, 0) > .5 for k in ("face_smooth","face_slim","face_eyes","face_nose")):
                rows = h  # Face landmarks use full-image coordinates.
            for start in range(0, h, rows):
                stop = min(h, start+rows)
                if local and not alpha[start:stop].any():
                    continue
                y = max(0, start-halo)
                area = img[y:min(h,stop+halo)]
                block = grade(area, settings, context=shared, top=y, floating=True)
                block = finish_detail(block, settings, y, h)[start-y:stop-y]
                if lut:
                    block = apply_lut(block, lut, strength)
                if alpha is not None and not local:
                    a = alpha[start:stop, :, None]
                    block = normalized(img[start:stop])*(1-a) + block*a
                groups = [payload.get("curves") or {}, curves] if local else [curves]
                for group in groups:
                    for name, channel in (("rgb", None), ("r", 0), ("g", 1), ("b", 2)):
                        if group.get(name):
                            block = apply_curve(block, group[name], channel=channel)
                target = result[start:stop]
                if local:
                    a = alpha[start:stop, :, None]
                    target += (block-target)*a
                else:
                    target[:] = block

        region = sky_mask(proxy) if mode in ("sky", "ground") else None
        if mode == "ground":
            region = 1-region
        develop(params, payload.get("curves") or {}, region)
        for layer in layers[:8]:
            alpha = mask_mod.build(layer, proxy)
            if not alpha.any():
                continue
            settings = dict(params)
            for key, value in (layer.get("params") or {}).items():
                if key in DEFAULTS:
                    settings[key] = settings.get(key, 0) + float(value)
            develop(settings, layer.get("curves") or {}, alpha, True)
            del alpha
        ref = payload.get("referenceLook")
        if ref and ref.get("strength"):
            lut = np.asarray(ref["curves"], dtype=np.float32)
            if lut.shape != (3, 256) or not np.isfinite(lut).all():
                raise ValueError("参考图曲线无效")
            amount = max(0, min(1, float(ref["strength"])/100))
            for top in range(0, h, 256):
                for channel in range(3):
                    x = result[top:top+256, :, channel]
                    t = np.clip(x, 0, 1)*255
                    idx = np.minimum(t.astype(np.int32), 254)
                    row = lut[2-channel]
                    mapped = row[idx] + (row[idx+1]-row[idx])*(t-idx.astype(np.float32))
                    x += amount*(mapped-x)
        np.clip(result, 0, 1, out=result)
        result *= 65535 if depth == 16 else 255
        np.rint(result, out=result)
        return result.astype(np.uint16 if depth == 16 else np.uint8), params, hits

    def _auto(self):
        """按直方图给一组「自动」参数：曝光归中、对比补足、饱和度适度。"""
        try:
            payload = self._read_json()
            img = CACHE.get(payload.get("key", ""))
            if img is None:
                self._json({"ok": False, "error": "图片缓存失效"})
                return

            h, w = img.shape[:2]
            small = cv2.resize(img, (min(320, w), max(1, int(min(320, w) * h / w))), interpolation=cv2.INTER_AREA)
            small = preview8(small)
            gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
            hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV).astype(np.float32)

            mean = float(gray.mean())
            std = float(gray.std())
            sat = float(hsv[..., 1].mean()) / 255.0

            exposure = 0.0
            if mean < 0.42:
                exposure = min(0.8, (0.45 - mean) * 2.2)
            elif mean > 0.62:
                exposure = max(-0.6, (0.55 - mean) * 1.8)

            contrast = 0.0
            if std < 0.16:
                contrast = min(30.0, (0.18 - std) * 180)
            elif std > 0.30:
                contrast = max(-15.0, (0.28 - std) * 90)

            vibrance = 0.0
            if sat < 0.22:
                vibrance = min(35.0, (0.26 - sat) * 160)
            elif sat > 0.55:
                vibrance = max(-20.0, (0.5 - sat) * 80)

            self._json({
                "ok": True,
                "params": {
                    "exposure": round(exposure, 2),
                    "contrast": round(contrast, 1),
                    "vibrance": round(vibrance, 1),
                },
                "stats": {"mean": round(mean, 3), "std": round(std, 3), "sat": round(sat, 3)},
            })
        except Exception as exc:  # noqa: BLE001
            self._json({"ok": False, "error": str(exc)[:120]})

    def _ai_settings(self):
        try:
            if self.command == "GET":
                st = ai_mod.load_settings()
                self._json({
                    "ok": True,
                    "mode": st.get("mode", "rules"),
                    "base_url": st.get("base_url", ""),
                    "model": st.get("model", ""),
                    "has_key": bool(st.get("key")), "source": st["source"],
                })
                return

            host = self.headers.get("Host", "")
            if (self.headers.get("X-Yingye") != "settings" or
                    host.split(":")[0] not in ("127.0.0.1", "localhost") or
                    self.headers.get("Origin", "http://" + host) != "http://" + host):
                raise ValueError("请从本机打开 AI 设置")
            patch = self._read_json()
            message = ai_mod.configure(patch, patch.get("action", "save"))
            if patch.get("action") != "test":
                AI_CACHE.clear()
            self._json({"ok": True, "message": message})
        except ValueError as exc:
            self._json({"ok": False, "error": str(exc)[:120]})
        except Exception:
            self._json({"ok": False, "error": "请检查系统凭据库和配置文件写入权限"})

    def _coach(self):
        try:
            host = self.headers.get("Host", "")
            if (self.headers.get("X-Yingye") != "coach" or
                    host.split(":")[0] not in ("127.0.0.1", "localhost") or
                    self.headers.get("Origin", "http://" + host) != "http://" + host):
                raise ValueError("请从本机使用 AI 修图")
            self._json({"ok": True, "content": ai_mod.coach(self._read_json())})
        except ValueError as exc:
            self._json({"ok": False, "error": str(exc)[:100]})
        except Exception:
            self._json({"ok": False, "error": "连接失败，请检查模型能力和网络"})

    def _ai_apply(self):
        try:
            payload = self._read_json()
            text = (payload.get("text") or "").strip()
            if not text:
                self._json({"ok": False, "error": "说一句想怎么修，比如「整体通透一点」"})
                return
            self._json({"ok": True, **ai_mod.analyze(text, local_only=payload.get("localOnly") is True)})
        except Exception as exc:  # noqa: BLE001
            self._json({"ok": False, "error": str(exc)[:120]})

    def _ai_mask(self):
        try:
            payload = self._read_json()
            text = (payload.get("text") or "").strip()
            if not text:
                self._json({"ok": False, "error": "说一句想调哪里，比如「把天空提亮」"})
                return

            # 有大模型 key 时优先让它判断区域，否则用规则
            result = None
            if ai_mod.available():
                try:
                    result = ai_mod.mask_from_llm(text)
                except Exception:
                    result = None
            if result is None:
                result = ai_mod.mask_from_text(text)

            self._json({"ok": True, **result})
        except Exception as exc:  # noqa: BLE001
            self._json({"ok": False, "error": str(exc)[:120]})

    def _mask_preview(self):
        """把每个蒙版的选区渲染成小图，前端切换蒙版时闪一下用"""
        try:
            payload = self._read_json()
            key = payload.get("key", "")
            img = CACHE.get(key)
            if img is None:
                self._json({"ok": False, "error": "图片缓存失效"})
                return

            h, w = img.shape[:2]
            scale = min(1.0, 320.0 / max(h, w))
            small = cv2.resize(img, (max(2, int(w * scale)), max(2, int(h * scale))),
                               interpolation=cv2.INTER_AREA) if scale < 1.0 else img

            out = []
            for m in (payload.get("masks") or [])[:8]:
                try:
                    mk = mask_mod.build(m, preview8(small))
                    mk8 = np.clip(mk * 255, 0, 255).astype(np.uint8)
                    ok, buf = cv2.imencode(".png", mk8)
                    out.append("data:image/png;base64," + base64.b64encode(buf.tobytes()).decode())
                except Exception:
                    out.append("")
            self._json({"ok": True, "masks": out})
        except Exception as exc:  # noqa: BLE001
            self._json({"ok": False, "error": str(exc)})

    def _style(self):
        try:
            payload = self._read_json()
            name = (payload.get("name") or "").strip()
            films = {"暖阳负片": {"temp": 13, "tint": 4, "saturation": -9, "contrast": -8, "grain": 16, "fadeFilm": 24}, "冷杉反转片": {"temp": -8, "tint": -5, "saturation": 12, "contrast": 16, "grain": 7, "fadeFilm": 4}, "银盐灰阶": {"temp": 0, "tint": 0, "saturation": -100, "contrast": 19, "grain": 23, "fadeFilm": 15}}
            params, hits = (films[name], [name]) if name in films else parse(name)
            self._json({"ok": True, "params": params, "hits": hits})
        except Exception as exc:  # noqa: BLE001
            self._json({"ok": False, "error": str(exc)})

    def _ai(self):
        try:
            payload = self._read_json()
            text = (payload.get("text") or "").strip()
            if not text:
                self._json({"ok": False, "error": "说点什么再试"})
                return
            if not ai_mod.available():
                self._json({"ok": False, "error": "请在 AI 设置中配置密钥"})
                return
            if text in AI_CACHE:
                params, reason = AI_CACHE[text]
            else:
                params, reason = ai_mod.ask(text)
                AI_CACHE[text] = (params, reason)
            self._json({"ok": True, "params": params, "reason": reason})
        except Exception as exc:  # noqa: BLE001
            self._json({"ok": False, "error": str(exc)[:120]})

    def _export(self, batch=False):
        try:
            payload = self._read_json()
            key = "" if batch else payload.get("key", "")
            if batch:
                raw = base64.b64decode(payload.pop("data"))
                img = load_image(raw, payload.get("name", ""))
                del raw
            else:
                img = CACHE.get(key)
            if img is None:
                self._json({"ok": False, "error": "图片缓存失效，请重新选图"})
                return

            fmt = str(payload.get("format", "png")).lower()
            depth = 16 if fmt in ("tiff16", "png16") else 8
            out, params, hits = self._render(img, payload, max(img.shape[:2]), depth=depth)
            quality = int(payload.get("quality", 95))

            if fmt == "jpg":
                fmt = "jpeg"

            if fmt == "jpeg":
                q = max(60, min(100, quality))
                params = [int(cv2.IMWRITE_JPEG_QUALITY), q]
                # 高质量时关闭色度抽样（4:4:4），保住色彩细节
                if q >= 90:
                    params += [int(cv2.IMWRITE_JPEG_SAMPLING_FACTOR),
                               int(cv2.IMWRITE_JPEG_SAMPLING_FACTOR_444)]
                ok, buf = cv2.imencode(".jpg", out, params)
                data = buf.tobytes()
                data = _attach_metadata(data, key, payload.get("keepGps") is True)
                ctype, ext = "image/jpeg", "jpg"
            elif fmt == "tiff16":
                ok, buf = cv2.imencode(".tiff", out)
                data = buf.tobytes()
                ctype, ext = "image/tiff", "tif"
            elif fmt == "webp":
                ok, buf = cv2.imencode(".webp", out, [int(cv2.IMWRITE_WEBP_QUALITY), 100])
                data = buf.tobytes()
                ctype, ext = "image/webp", "webp"
            elif fmt == "webp_lossy":
                ok, buf = cv2.imencode(".webp", out, [int(cv2.IMWRITE_WEBP_QUALITY), max(50, min(99, quality))])
                data = buf.tobytes()
                ctype, ext = "image/webp", "webp"
            else:
                ok, buf = cv2.imencode(".png", out)
                data = buf.tobytes()
                ctype, ext = "image/png", "png"

            self._send(200, data, ctype, {
                "Content-Disposition": 'attachment; filename="graded.' + ext + '"',
            })
        except Exception as exc:  # noqa: BLE001
            self._json({"ok": False, "error": str(exc)})

    def _preview(self):
        try:
            t0 = time.time()
            payload = self._read_json()
            key = payload.get("key", "")
            img = CACHE.get(key)
            if img is None:
                self._json({"ok": False, "error": "图片缓存失效，请重新选图"})
                return

            out, params, hits = self._render(img, payload, 1600)
            data = encode_jpeg(out, 95)
            self._json({
                "ok": True, "hits": hits, "params": params,
                "reason": getattr(self, "_last_reason", ""),
                "ms": int((time.time() - t0) * 1000),
                "image": "data:image/jpeg;base64," + base64.b64encode(data).decode(),
            })
        except Exception as exc:  # noqa: BLE001
            self._json({"ok": False, "error": str(exc)})

    def log_message(self, fmt, *args):
        print("[grade]", fmt % args)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8901"))
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"影野: http://127.0.0.1:{port}")
    server.serve_forever()
