(function(){
"use strict";
/* 影野 · 手机本地渲染引擎（纯 JS，无依赖）
 * 输入/输出都是 Uint8ClampedArray RGBA。
 */

const HUES = ['red','orange','yellow','green','aqua','blue','purple','magenta'];

/* ---------- 工具 ---------- */
function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0, l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h, s, l];
}

function hue2rgb(p, q, t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(h, s, l) {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)];
}

const HUE_CENTER = { red: 0, orange: 30, yellow: 60, green: 120, aqua: 180, blue: 220, purple: 280, magenta: 320 };

/* ---------- 曲线 LUT ---------- */
function monotoneCurve(points, n) {
  const pts = points.slice().sort((a, b) => a[0] - b[0]);
  if (pts.length < 2) return new Float32Array(n).map((_, i) => i / (n - 1));
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const m = xs.length;
  const dys = [], dxs = [], ms = [];
  for (let i = 0; i < m - 1; i++) {
    dxs[i] = xs[i + 1] - xs[i];
    dys[i] = (ys[i + 1] - ys[i]) / (dxs[i] || 1e-6);
  }
  ms[0] = dys[0];
  for (let i = 1; i < m - 1; i++) {
    if (dys[i - 1] * dys[i] <= 0) ms[i] = 0;
    else ms[i] = (dys[i - 1] + dys[i]) / 2;
  }
  ms[m - 1] = dys[m - 2];
  for (let i = 0; i < m - 1; i++) {
    if (dys[i] === 0) { ms[i] = 0; ms[i + 1] = 0; continue; }
    const a = ms[i] / dys[i], b = ms[i + 1] / dys[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      ms[i] = t * a * dys[i];
      ms[i + 1] = t * b * dys[i];
    }
  }
  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const x = k / (n - 1);
    let j = 0;
    while (j < m - 2 && x > xs[j + 1]) j++;
    const h = xs[j + 1] - xs[j] || 1e-6;
    const t = (x - xs[j]) / h;
    const t2 = t * t, t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    out[k] = clamp01(h00 * ys[j] + h10 * h * ms[j] + h01 * ys[j + 1] + h11 * h * ms[j + 1]);
  }
  return out;
}


/* ---------- LUT (.cube) ---------- */
function parseCube(text) {
  let size = 0;
  const table = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('TITLE') || line.startsWith('DOMAIN')) continue;
    if (line.startsWith('LUT_3D_SIZE')) { size = parseInt(line.split(/\s+/)[1], 10); continue; }
    if (line.startsWith('LUT_1D_SIZE')) { size = parseInt(line.split(/\s+/)[1], 10); continue; }
    const parts = line.split(/\s+/);
    if (parts.length === 3 && !isNaN(parseFloat(parts[0]))) {
      table.push(parseFloat(parts[0]), parseFloat(parts[1]), parseFloat(parts[2]));
    }
  }
  if (!size || table.length < size * size * size * 3) return null;
  return { size, table: new Float32Array(table) };
}

function applyLutPixel(lut, r, g, b) {
  const n = lut.size, t = lut.table;
  const R = clamp01(r) * (n - 1), G = clamp01(g) * (n - 1), B = clamp01(b) * (n - 1);
  const r0 = Math.floor(R), g0 = Math.floor(G), b0 = Math.floor(B);
  const r1 = Math.min(n - 1, r0 + 1), g1 = Math.min(n - 1, g0 + 1), b1 = Math.min(n - 1, b0 + 1);
  const fr = R - r0, fg = G - g0, fb = B - b0;
  const idx = (ri, gi, bi) => ((bi * n + gi) * n + ri) * 3;
  const mix = (a, bb, f) => a + (bb - a) * f;
  const sample = (ri, gi, bi) => {
    const o = idx(ri, gi, bi);
    return [t[o], t[o + 1], t[o + 2]];
  };
  const c000 = sample(r0, g0, b0), c100 = sample(r1, g0, b0);
  const c010 = sample(r0, g1, b0), c110 = sample(r1, g1, b0);
  const c001 = sample(r0, g0, b1), c101 = sample(r1, g0, b1);
  const c011 = sample(r0, g1, b1), c111 = sample(r1, g1, b1);
  const out = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const c00 = mix(c000[k], c100[k], fr);
    const c10 = mix(c010[k], c110[k], fr);
    const c01 = mix(c001[k], c101[k], fr);
    const c11 = mix(c011[k], c111[k], fr);
    const c0 = mix(c00, c10, fg);
    const c1 = mix(c01, c11, fg);
    out[k] = mix(c0, c1, fb);
  }
  return out;
}

/* ---------- 蒙版权重 ---------- */
function maskWeight(mask, x, y, w, h, px) {
  const g = mask.geo || {};
  if (mask.type === 'linear') {
    const ang = (Number(g.angle || 0) * Math.PI) / 180;
    const cx = Number(g.x ?? 0.5) * w, cy = Number(g.y ?? 0.5) * h;
    const dx = x - cx, dy = y - cy;
    const proj = (dx * Math.cos(ang) + dy * Math.sin(ang)) / Math.max(w, h);
    const t = proj * 2.2 + 0.5;
    return Math.min(1, Math.max(0, t));
  }
  if (mask.type === 'radial') {
    const cx = Number(g.x ?? 0.5) * w, cy = Number(g.y ?? 0.5) * h;
    const rx = Math.max(1, Number(g.rx ?? 0.3) * w), ry = Math.max(1, Number(g.ry ?? 0.3) * h);
    const d = Math.sqrt(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2);
    const feather = Number(g.feather ?? 0.4);
    return Math.min(1, Math.max(0, (1 - d) / Math.max(feather, 0.02)));
  }
  if (mask.type === 'sky') {
    // 天空：上方 + 偏蓝/偏亮
    const ny = y / h;
    const top = Math.min(1, Math.max(0, (0.62 - ny) / 0.42));
    let support = 0.5;
    if (px) {
      const r = px[0] / 255, g = px[1] / 255, b = px[2] / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const blueness = Math.max(0, (b - r) * 3);
      const bright = Math.max(0, (lum - 0.35) * 2.5);
      support = Math.min(1, 0.35 + blueness * 0.8 + bright * 0.5);
    }
    return Math.min(1, Math.max(0, top * support));
  }
  if (mask.type === 'brush') {
    const alpha = mask.alpha || buildBrushAlpha(mask);
    if (!alpha) return 0;
    const rows = alpha.length, cols = alpha[0].length;
    const px = Math.min(cols - 1, Math.max(0, Math.floor((x / w) * cols)));
    const py = Math.min(rows - 1, Math.max(0, Math.floor((y / h) * rows)));
    return alpha[py][px] / 255;
  }
  if (mask.type === 'brush' && mask.alpha) {
    const ax = Math.min(mask.alpha.length, 512) - 1;
    const bx = Math.min(mask.alpha[0] ? mask.alpha[0].length : 512, 512) - 1;
    const px = Math.round((x / w) * bx), py = Math.round((y / h) * ax);
    return (mask.alpha[py] && mask.alpha[py][px]) ? mask.alpha[py][px] / 255 : 0;
  }
  return 1;
}


/* ---------- 画笔蒙版 ---------- */
function buildBrushAlpha(mask, cols, rows) {
  const pts = (mask.brush && mask.brush.points) || [];
  if (!pts.length) return null;
  const W = cols || 160;
  const H = rows || 160;
  const grid = new Float32Array(W * H);
  const defSize = Number((mask.brush && mask.brush.size) || 0.06);

  const stamp = (nx, ny, size, erase) => {
    const radius = Math.max(0.004, size) * Math.max(W, H);
    const cx = nx * W, cy = ny * H;
    const x0 = Math.max(0, Math.floor(cx - radius)), x1 = Math.min(W - 1, Math.ceil(cx + radius));
    const y0 = Math.max(0, Math.floor(cy - radius)), y1 = Math.min(H - 1, Math.ceil(cy + radius));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x - cx, y - cy) / radius;
        if (d > 1) continue;
        const v = (1 - d * d) * (1 - d * d);
        const i = y * W + x;
        grid[i] = erase ? Math.max(0, grid[i] - v) : Math.min(1, grid[i] + v);
      }
    }
  };

  const pt = (i) => {
    const a = pts[i];
    if (Array.isArray(a) && a.length >= 2) {
      return [Number(a[0]), Number(a[1]), Number(a[2] || defSize), !!a[3]];
    }
    return [Number(a.x), Number(a.y), defSize, false];
  };

  for (let i = 0; i < pts.length; i++) {
    const [nx, ny, size, erase] = pt(i);
    if (i === 0) { stamp(nx, ny, size, erase); continue; }
    const [px, py, psize, perase] = pt(i - 1);
    const steps = Math.max(1, Math.ceil(Math.hypot(nx - px, ny - py) * 220));
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      stamp(px + (nx - px) * t, py + (ny - py) * t,
            psize + (size - psize) * t, erase || perase);
    }
  }

  const out = [];
  for (let y = 0; y < H; y++) {
    const row = new Uint8Array(W);
    for (let x = 0; x < W; x++) row[x] = Math.round(grid[y * W + x] * 255);
    out.push(row);
  }
  return out;
}

/* ---------- 主处理 ---------- */
function processImage(src, w, h, p) {
  const out = new Uint8ClampedArray(src.length);
  const n = w * h;

  const exposure = Number(p.exposure || 0);
  const contrast = Number(p.contrast || 0) / 100;
  const highlights = Number(p.highlights || 0) / 100;
  const shadows = Number(p.shadows || 0) / 100;
  const whites = Number(p.whites || 0) / 100;
  const blacks = Number(p.blacks || 0) / 100;
  const temp = Number(p.temp || 0) / 100;
  const tint = Number(p.tint || 0) / 100;
  const vibrance = Number(p.vibrance || 0) / 100;
  const saturation = Number(p.saturation || 0) / 100;
  const clarity = Number(p.clarity || 0) / 100;
  const dehaze = Number(p.dehaze || 0) / 100;
  const vignette = Number(p.vignette || 0) / 100;
  const grain = Number(p.grain || 0) / 100;
  const sharpness = Number(p.sharpness || 0) / 100;

  // 中位亮度当对比枢轴
  let sum = 0;
  for (let i = 0; i < n; i++) sum += (src[i * 4] * 0.2126 + src[i * 4 + 1] * 0.7152 + src[i * 4 + 2] * 0.0722) / 255;
  const pivot = sum / n;

  const curveLut = new Float32Array(256);
  for (let i = 0; i < 256; i++) curveLut[i] = i / 255;
  const curve = p.curves && p.curves.rgb;
  if (curve && curve.length > 2) {
    const lut = monotoneCurve(curve, 256);
    for (let i = 0; i < 256; i++) curveLut[i] = lut[i];
  }

  const rLut = new Float32Array(256), gLut = new Float32Array(256), bLut = new Float32Array(256);
  for (let i = 0; i < 256; i++) { rLut[i] = curveLut[i]; gLut[i] = curveLut[i]; bLut[i] = curveLut[i]; }
  for (const ch of ['r', 'g', 'b']) {
    const pts = p.curves && p.curves[ch];
    if (pts && pts.length > 2) {
      const lut = monotoneCurve(pts, 256);
      const tgt = ch === 'r' ? rLut : ch === 'g' ? gLut : bLut;
      for (let i = 0; i < 256; i++) tgt[i] = lut[i];
    }
  }

  const gradShSat = Number(p.grade_shadow_sat || 0) / 100;
  const gradMidSat = Number(p.grade_mid_sat || 0) / 100;
  const gradHiSat = Number(p.grade_high_sat || 0) / 100;
  const gradShHue = Number(p.grade_shadow_hue || 220) / 360;
  const gradMidHue = Number(p.grade_mid_hue || 40) / 360;
  const gradHiHue = Number(p.grade_high_hue || 45) / 360;

  const hueShift = Number(p.hue_shift || 0) / 360;

  // 曝光用 LUT，省掉每像素 pow
  const expLut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    if (exposure === 0) { expLut[i] = i / 255; continue; }
    const v = Math.pow(i / 255, 2.2) * Math.pow(2, exposure);
    expLut[i] = Math.pow(v, 1 / 2.2);
  }

  // 有没有 HSL / 分级要算
  let anyHsl = false;
  for (const hue of HUES) {
    if (Number(p[hue + '_hue'] || 0) || Number(p[hue + '_sat'] || 0) || Number(p[hue + '_lum'] || 0)) {
      anyHsl = true; break;
    }
  }
  const anyGrade = gradShSat > 0.001 || gradMidSat > 0.001 || gradHiSat > 0.001;

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    let r = src[o] / 255, g = src[o + 1] / 255, b = src[o + 2] / 255;

    // 1) 曝光（查表）
    if (exposure !== 0) {
      r = expLut[Math.round(clamp01(r) * 255)];
      g = expLut[Math.round(clamp01(g) * 255)];
      b = expLut[Math.round(clamp01(b) * 255)];
    }

    let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;

    // 2) 对比（围绕枢轴）
    if (contrast !== 0) {
      const k = 1 + contrast;
      r = (r - pivot) * k + pivot;
      g = (g - pivot) * k + pivot;
      b = (b - pivot) * k + pivot;
      lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }

    // 3) 高光 / 阴影 / 白 / 黑
    if (highlights !== 0) {
      const wgt = Math.max(0, (lum - 0.5) / 0.5);
      const d = highlights * wgt * 0.35;
      r += d; g += d; b += d;
    }
    if (shadows !== 0) {
      const wgt = Math.max(0, (0.5 - lum) / 0.5);
      const d = shadows * wgt * 0.35;
      r += d; g += d; b += d;
    }
    if (whites !== 0) { const d = whites * (lum > 0.75 ? 1 : 0) * 0.25; r += d; g += d; b += d; }
    if (blacks !== 0) { const d = blacks * (lum < 0.25 ? 1 : 0) * 0.25; r += d; g += d; b += d; }

    // 4) 白平衡
    if (temp !== 0 || tint !== 0) {
      r += temp * 0.12 + tint * 0.03;
      b -= temp * 0.12;
      g -= tint * 0.05;
    }

    // 5) 色相偏移
    if (hueShift !== 0) {
      let [hh, ss, ll] = rgbToHsl(clamp01(r), clamp01(g), clamp01(b));
      hh = (hh + hueShift + 1) % 1;
      const c = hslToRgb(hh, ss, ll);
      r = c[0]; g = c[1]; b = c[2];
    }

    // 6) 曲线
    r = rLut[Math.round(clamp01(r) * 255)];
    g = gLut[Math.round(clamp01(g) * 255)];
    b = bLut[Math.round(clamp01(b) * 255)];

    // 7) 饱和度 / 自然饱和
    lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (saturation !== 0) {
      r = lum + (r - lum) * (1 + saturation);
      g = lum + (g - lum) * (1 + saturation);
      b = lum + (b - lum) * (1 + saturation);
    }
    if (vibrance !== 0) {
      let [hh2, ss2, ll2] = rgbToHsl(clamp01(r), clamp01(g), clamp01(b));
      const boost = vibrance * (1 - ss2) * 0.8;
      ss2 = clamp01(ss2 + boost);
      const c2 = hslToRgb(hh2, ss2, ll2);
      r = c2[0]; g = c2[1]; b = c2[2];
    }

    // 8) HSL 分色（只在有 HSL 参数时计算）
    if (anyHsl) {
    let [hs, sat2, l2] = rgbToHsl(clamp01(r), clamp01(g), clamp01(b));
    let touched = false;
    for (const hue of HUES) {
      const hueDeg = hs * 360;
      const center = HUE_CENTER[hue];
      let diff = Math.abs(((hueDeg - center + 540) % 360) - 180);
      diff = 180 - diff;
      if (diff > 40) continue;
      const wgt = 1 - diff / 40;
      const dh = Number(p[hue + '_hue'] || 0) / 100;
      const ds = Number(p[hue + '_sat'] || 0) / 100;
      const dl = Number(p[hue + '_lum'] || 0) / 100;
      if (dh === 0 && ds === 0 && dl === 0) continue;
      hs = (hs + dh * 0.12 * wgt + 1) % 1;
      sat2 = clamp01(sat2 + ds * 0.5 * wgt);
      l2 = clamp01(l2 + dl * 0.25 * wgt);
      touched = true;
    }
    if (touched) {
      const c3 = hslToRgb(hs, sat2, l2);
      r = c3[0]; g = c3[1]; b = c3[2];
    }
    }

    // 9) 颜色分级（阴影/中间调/高光）
    if (anyGrade) {
      lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const shW = Math.max(0, (0.5 - lum) / 0.5) ** 1.4;
      const hiW = Math.max(0, (lum - 0.5) / 0.5) ** 1.4;
      const midW = Math.max(0, 1 - Math.abs(lum - 0.5) / 0.28) ** 1.2;
      const apply = (hue, sat, wgt) => {
        if (sat <= 0.001) return;
        const c = hslToRgb(hue, 1, 0.5);
        const cl = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        r += (c[0] - cl) * sat * wgt * 0.55;
        g += (c[1] - cl) * sat * wgt * 0.55;
        b += (c[2] - cl) * sat * wgt * 0.55;
      };
      apply(gradShHue, gradShSat, shW);
      apply(gradMidHue, gradMidSat, midW);
      apply(gradHiHue, gradHiSat, hiW);
    }

    // 10) 去雾
    if (dehaze !== 0) {
      const k = 1 + dehaze * 0.35;
      r = (r - 0.5) * k + 0.5;
      g = (g - 0.5) * k + 0.5;
      b = (b - 0.5) * k + 0.5;
    }

    // 11) 暗角
    if (vignette !== 0) {
      const x = (i % w) / w - 0.5;
      const y = Math.floor(i / w) / h - 0.5;
      const d = Math.sqrt(x * x + y * y) / 0.707;
      const f = 1 - vignette * 0.6 * Math.max(0, d - 0.35) / 0.65;
      r *= f; g *= f; b *= f;
    }

    out[o] = clamp01(r) * 255;
    out[o + 1] = clamp01(g) * 255;
    out[o + 2] = clamp01(b) * 255;
    out[o + 3] = src[o + 3];
  }

  // 11.5) LUT
  if (p.lut && p.lut.table && p.lut.size) {
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const c = applyLutPixel(p.lut, out[o] / 255, out[o + 1] / 255, out[o + 2] / 255);
      out[o] = c[0] * 255; out[o + 1] = c[1] * 255; out[o + 2] = c[2] * 255;
    }
  }

  // 11.6) 蒙版：对选区内做额外调整（曝光/对比/饱和/色温）
  if (Array.isArray(p.masks) && p.masks.length) {
    for (const mask of p.masks) {
      const mp = mask.params || {};
      const mExp = Number(mp.exposure || 0);
      const mCon = Number(mp.contrast || 0) / 100;
      const mSat = Number(mp.saturation || 0) / 100;
      const mTemp = Number(mp.temp || 0) / 100;
      if (!mExp && !mCon && !mSat && !mTemp) continue;

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const o = (y * w + x) * 4;
          const wt = maskWeight(mask, x, y, w, h, [out[o], out[o + 1], out[o + 2]]);
          if (wt <= 0.002) continue;
          let r = out[o] / 255, g = out[o + 1] / 255, b = out[o + 2] / 255;
          let nr = r, ng = g, nb = b;

          if (mExp) {
            const k = Math.pow(2, mExp);
            nr = Math.pow(Math.max(0, nr) ** 2.2 * k, 1 / 2.2);
            ng = Math.pow(Math.max(0, ng) ** 2.2 * k, 1 / 2.2);
            nb = Math.pow(Math.max(0, nb) ** 2.2 * k, 1 / 2.2);
          }
          if (mCon) {
            nr = (nr - 0.5) * (1 + mCon) + 0.5;
            ng = (ng - 0.5) * (1 + mCon) + 0.5;
            nb = (nb - 0.5) * (1 + mCon) + 0.5;
          }
          if (mTemp) { nr += mTemp * 0.12; nb -= mTemp * 0.12; }
          if (mSat) {
            const l = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
            nr = l + (nr - l) * (1 + mSat);
            ng = l + (ng - l) * (1 + mSat);
            nb = l + (nb - l) * (1 + mSat);
          }

          out[o] = (r + (clamp01(nr) - r) * wt) * 255;
          out[o + 1] = (g + (clamp01(ng) - g) * wt) * 255;
          out[o + 2] = (b + (clamp01(nb) - b) * wt) * 255;
        }
      }
    }
  }


  // 12) 清晰度 / 锐化：简单的反锐化掩膜
  if (clarity !== 0 || sharpness !== 0) {
    const amount = clarity * 0.6 + sharpness * 0.8;
    const blurred = boxBlur(out, w, h, 2);
    for (let i = 0; i < out.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        out[i + c] = clamp01((out[i + c] / 255) + (out[i + c] - blurred[i + c]) / 255 * amount) * 255;
      }
    }
  }

  // 13) 颗粒
  if (grain > 0.001) {
    for (let i = 0; i < out.length; i += 4) {
      const nz = (Math.random() - 0.5) * grain * 26;
      out[i] += nz; out[i + 1] += nz; out[i + 2] += nz;
    }
  }

  return out;
}

function boxBlur(data, w, h, radius) {
  const tmp = new Uint8ClampedArray(data);
  const out = new Uint8ClampedArray(data);
  const r = radius;
  const count = r * 2 + 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sr = 0, sg = 0, sb = 0;
      for (let dx = -r; dx <= r; dx++) {
        const xx = Math.min(w - 1, Math.max(0, x + dx));
        const o = (y * w + xx) * 4;
        sr += tmp[o]; sg += tmp[o + 1]; sb += tmp[o + 2];
      }
      const o2 = (y * w + x) * 4;
      out[o2] = sr / count; out[o2 + 1] = sg / count; out[o2 + 2] = sb / count;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let sr = 0, sg = 0, sb = 0;
      for (let dy = -r; dy <= r; dy++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy));
        const o = (yy * w + x) * 4;
        sr += out[o]; sg += out[o + 1]; sb += out[o + 2];
      }
      const o2 = (y * w + x) * 4;
      tmp[o2] = sr / count; tmp[o2 + 1] = sg / count; tmp[o2 + 2] = sb / count;
    }
  }
  return tmp;
}


/* ---------- 人像处理 ---------- */
function skinMask(data, w, h) {
  const m = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    const r = data[o], g = data[o + 1], b = data[o + 2];
    // YCrCb 近似
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    const cr = (r - y) * 0.713 + 128;
    const cb = (b - y) * 0.564 + 128;
    if (cr > 132 && cr < 180 && cb > 72 && cb < 132) m[i] = 255;
  }
  return m;
}

function faceBBox(mask, w, h) {
  let minX = w, minY = h, maxX = 0, maxY = 0, count = 0;
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      if (mask[y * w + x]) {
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (count < (w * h) / 400) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function portraitPass(data, w, h, p) {
  const smooth = Number(p.face_smooth || 0) / 100;
  const slim = Number(p.face_slim || 0) / 100;
  const eyes = Number(p.face_eyes || 0) / 100;

  const mask = skinMask(data, w, h);
  let box = null, eyePts = null;

  // 原生 Vision 关键点（归一化坐标）
  const hint = p.faceHint;
  if (hint && hint.box && hint.eyes && hint.eyes.length === 2) {
    box = {
      x: hint.box.x * w, y: hint.box.y * h,
      w: hint.box.w * w, h: hint.box.h * h,
    };
    eyePts = hint.eyes.map(([ex, ey]) => [ex * w, ey * h]);
  } else {
    box = faceBBox(mask, w, h);
  }

  // 磨皮
  if (smooth > 0.005) {
    const blurred = boxBlur(data, w, h, 3);
    for (let i = 0; i < w * h; i++) {
      const a = (mask[i] / 255) * smooth * 0.9;
      if (a <= 0.004) continue;
      const o = i * 4;
      data[o] = data[o] * (1 - a) + blurred[o] * a;
      data[o + 1] = data[o + 1] * (1 - a) + blurred[o + 1] * a;
      data[o + 2] = data[o + 2] * (1 - a) + blurred[o + 2] * a;
    }
  }

  if (!box) return;

  // 瘦脸 / 大眼：几何重采样
  if (slim > 0.005 || eyes > 0.005) {
    const src = new Uint8ClampedArray(data);
    const cx = box.x + box.w / 2;
    const eyeR = Math.max(6, box.w * 0.13);
    const eyeK = eyes * 0.26;
    const eyeC = eyePts || [[box.x + box.w * 0.32, box.y + box.h * 0.40],
                            [box.x + box.w * 0.68, box.y + box.h * 0.40]];
    const slimK = slim * 0.13;

    for (let y = 0; y < h; y++) {
      const ny = (y - box.y) / Math.max(box.h, 1);
      const wY = Math.min(1, Math.max(0, (ny - 0.35) / 0.5)) *
                 Math.min(1, Math.max(0, (1.2 - ny) / 0.35));
      for (let x = 0; x < w; x++) {
        let sx = x, sy = y;

        if (slimK > 0 && wY > 0) {
          const dx = x - cx;
          sx = cx + dx * (1 - slimK * wY);
        }

        if (eyeK > 0) {
          for (const [ex, ey] of eyeC) {
            const dx = sx - ex, dy = sy - ey;
            const d = Math.sqrt(dx * dx + dy * dy);
            if (d < eyeR) {
              const t = 1 - d / eyeR;
              const scale = 1 - eyeK * t * t;
              sx = ex + dx * scale;
              sy = ey + dy * scale;
            }
          }
        }

        const x0 = Math.max(0, Math.min(w - 2, Math.floor(sx)));
        const y0 = Math.max(0, Math.min(h - 2, Math.floor(sy)));
        const fx = sx - x0, fy = sy - y0;
        const o = (y * w + x) * 4;
        const i00 = (y0 * w + x0) * 4, i10 = (y0 * w + x0 + 1) * 4;
        const i01 = ((y0 + 1) * w + x0) * 4, i11 = ((y0 + 1) * w + x0 + 1) * 4;
        for (let c = 0; c < 3; c++) {
          const top = src[i00 + c] * (1 - fx) + src[i10 + c] * fx;
          const bot = src[i01 + c] * (1 - fx) + src[i11 + c] * fx;
          data[o + c] = top * (1 - fy) + bot * fy;
        }
      }
    }
  }
}


/* ================= 参数 ================= */
const P = {
  exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  temp: 0, tint: 0, vibrance: 0, saturation: 0,
  clarity: 0, dehaze: 0, vignette: 0, grain: 0, sharpness: 0, denoise: 0,
  split_teal: 0, split_magenta: 0, split_orange: 0,
  grade_shadow_hue: 220, grade_shadow_sat: 0,
  grade_mid_hue: 40, grade_mid_sat: 0,
  grade_high_hue: 45, grade_high_sat: 0,
  curves: { rgb: [[0,0],[1,1]], r: [[0,0],[1,1]], g: [[0,0],[1,1]], b: [[0,0],[1,1]] },
  masks: [], lut: null, faceHint: null,
};
for (const c of ['red','orange','yellow','green','aqua','blue','purple','magenta']) {
  P[c+'_hue'] = 0; P[c+'_sat'] = 0; P[c+'_lum'] = 0;
}

const GROUPS = [
  ['亮度', [
    ['exposure','曝光',-1,1,0.05,2],['contrast','对比',-100,100,1,0],
    ['highlights','高光',-100,100,1,0],['shadows','阴影',-100,100,1,0],
    ['whites','白色',-100,100,1,0],['blacks','黑色',-100,100,1,0],
  ]],
  ['颜色', [
    ['temp','色温',-100,100,1,0],['tint','色调',-100,100,1,0],
    ['vibrance','自然饱和',-100,100,1,0],['saturation','饱和',-100,100,1,0],
  ]],
  ['效果', [
    ['clarity','清晰度',-100,100,1,0],['dehaze','去雾',-100,100,1,0],
    ['vignette','暗角',-100,100,1,0],['grain','颗粒',0,100,1,0],
  ]],
  ['细节', [
    ['sharpness','锐化',0,100,1,0],['denoise','降噪',0,100,1,0],
  ]],
];

const PRESETS = {
  '日系清新': { exposure: .12, contrast: -6, highlights: -8, shadows: 14, temp: -6, vibrance: 10 },
  '黄昏暖调': { exposure: .08, temp: 26, tint: 4, highlights: -10, shadows: 10, vibrance: 14 },
  '电影感':   { contrast: 14, highlights: -16, shadows: 8, saturation: -6,
               grade_shadow_hue: 220, grade_shadow_sat: 22,
               grade_high_hue: 40, grade_high_sat: 18, vignette: 18 },
  '胶片':     { contrast: -4, saturation: -8, grain: 22, vignette: 14, temp: 8 },
  '天空更蓝': { blue_sat: 28, blue_lum: -8, aqua_sat: 12 },
  '去灰通透': { dehaze: 22, contrast: 12, clarity: 10 },
  '黑白':     { saturation: -100, contrast: 10 },
};

const SWATCH = {
  exposure: ['#111','#f0f0f0'], contrast: ['#3a3a3a','#dcdcdc'],
  highlights: ['#202020','#f5f5f5'], shadows: ['#131313','#d6d6d6'],
  whites: ['#333','#fff'], blacks: ['#000','#4a4a4a'],
  temp: ['#2b6cff','#ffd23b'], tint: ['#3fbf5f','#d94fbf'],
  vibrance: ['#8f8f8f','#e0562f'], saturation: ['#8a8a8a','#e14b4b'],
  clarity: ['#2e2e2e','#cfcfcf'], dehaze: ['#9aa3ad','#2b6a9c'],
  vignette: ['#cfcfcf','#101010'], grain: ['#3a3a3a','#bdbdbd'],
  sharpness: ['#3a3a3a','#e0e0e0'], denoise: ['#7a7a7a','#e6e6e6'],
};

/* ================= 状态 ================= */
let imgCanvas = null, srcData = null, previewW = 0, previewH = 0;
let fileBlob = null, fileName = '';
let activeMask = -1;
let M = { cat: null, sub: 0 };
let history = [], histIdx = -1;
let queue = null, liveTimer = null;
const BRUSH = { on: false, mask: -1, drawing: false };
let guideTimer = null;

const $ = (id) => document.getElementById(id);

/* ================= 渲染 ================= */
function targetParams() {
  return (activeMask >= 0 && P.masks[activeMask]) ? P.masks[activeMask].params : P;
}

function snapshot() {
  return JSON.stringify({ P: { ...P, masks: P.masks, lut: null }, mask: activeMask });
}

function pushHistory() {
  const s = snapshot();
  if (history[histIdx] === s) return;
  history = history.slice(0, histIdx + 1);
  history.push(s);
  histIdx = history.length - 1;
  syncTop();
}

function undo() {
  if (histIdx <= 0) return;
  histIdx--;
  applySnapshot(history[histIdx]);
}
function redo() {
  if (histIdx >= history.length - 1) return;
  histIdx++;
  applySnapshot(history[histIdx]);
}
function applySnapshot(s) {
  const d = JSON.parse(s);
  Object.keys(P).forEach(k => { if (k in d.P) P[k] = d.P[k]; });
  activeMask = d.mask;
  renderPanel();
  schedule();
}

function syncTop() {
  $('undo').disabled = histIdx <= 0;
  $('redo').disabled = histIdx >= history.length - 1;
}

function schedule() {
  clearTimeout(liveTimer);
  liveTimer = setTimeout(render, 60);
}

function render() {
  if (!srcData) return;
  const out = processImage(srcData.data, previewW, previewH, P);
  const cv = $('view');
  cv.width = previewW;
  cv.height = previewH;
  const ctx = cv.getContext('2d');
  ctx.putImageData(new ImageData(out, previewW, previewH), 0, 0);
  drawMaskOverlay(ctx);
}

/* 叠加显示当前蒙版范围（红色） */
let guideVisible = false;
let guideTimer2 = null;

function showMaskGuide(duration) {
  guideVisible = true;
  clearTimeout(guideTimer2);
  render();
  if (duration !== 0) {
    guideTimer2 = setTimeout(() => {
      guideVisible = false;
      render();
    }, duration || 1200);
  }
}

function drawMaskOverlay(ctx) {
  if (!guideVisible) return;
  if (M.cat !== 'mask' || activeMask < 0) return;
  const mk = P.masks[activeMask];
  if (!mk) return;

  ctx.save();
  ctx.strokeStyle = 'rgba(255,70,70,.85)';
  ctx.lineWidth = Math.max(2, previewW / 260);

  if (mk.type === 'linear') {
    const a = (Number(mk.geo.angle || 0) * Math.PI) / 180;
    const cx = Number(mk.geo.x ?? 0.5) * previewW;
    const cy = Number(mk.geo.y ?? 0.5) * previewH;
    const R = Math.max(previewW, previewH);
    const nx = -Math.sin(a), ny = Math.cos(a);
    const dx = Math.cos(a), dy = Math.sin(a);

    // 羽化渐变填充（从分界线往上到 30% 处淡出）
    const farX = cx + nx * R * 0.6, farY = cy + ny * R * 0.6;
    const g = ctx.createLinearGradient(cx, cy, farX, farY);
    g.addColorStop(0, 'rgba(255,60,60,.42)');
    g.addColorStop(1, 'rgba(255,60,60,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(cx - dx * R, cy - dy * R);
    ctx.lineTo(cx + dx * R, cy + dy * R);
    ctx.lineTo(cx + dx * R + nx * R, cy + dy * R + ny * R);
    ctx.lineTo(cx - dx * R + nx * R, cy - dy * R + ny * R);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(cx - dx * R, cy - dy * R);
    ctx.lineTo(cx + dx * R, cy + dy * R);
    ctx.stroke();
  } else if (mk.type === 'radial') {
    const cx = Number(mk.geo.x ?? 0.5) * previewW;
    const cy = Number(mk.geo.y ?? 0.5) * previewH;
    const rx = Math.max(4, Number(mk.geo.rx ?? 0.25) * previewW);
    const ry = Math.max(4, Number(mk.geo.ry ?? 0.25) * previewH);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(rx, ry));
    g.addColorStop(0, 'rgba(255,60,60,.40)');
    g.addColorStop(0.75, 'rgba(255,60,60,.30)');
    g.addColorStop(1, 'rgba(255,60,60,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (mk.type === 'sky') {
    const g = ctx.createLinearGradient(0, 0, 0, previewH * 0.62);
    g.addColorStop(0, 'rgba(255,60,60,.34)');
    g.addColorStop(1, 'rgba(255,60,60,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, previewW, previewH * 0.62);
  } else if (mk.type === 'brush') {
    const cv = mk._canvas;
    if (cv) {
      // 用笔迹画布生成红色叠加
      const tmp = document.createElement('canvas');
      tmp.width = cv.width;
      tmp.height = cv.height;
      const tctx = tmp.getContext('2d');
      tctx.fillStyle = 'rgba(255,55,55,1)';
      tctx.fillRect(0, 0, tmp.width, tmp.height);
      tctx.globalCompositeOperation = 'destination-in';
      tctx.drawImage(cv, 0, 0);
      ctx.globalAlpha = 0.42;
      ctx.drawImage(tmp, 0, 0, previewW, previewH);
      ctx.globalAlpha = 1;
    }
  }
  ctx.restore();
}



/* ================= 画笔（画布式，连贯笔迹） ================= */
function brushCanvasFor(mk) {
  if (mk._canvas && mk._cw === 512 && mk._ch > 0) return mk._canvas;
  const iw = previewW || 1;
  const ih = previewH || 1;
  const cw = 512;
  const ch = Math.max(64, Math.round(cw * ih / iw));
  const cv = document.createElement('canvas');
  cv.width = cw;
  cv.height = ch;
  mk._canvas = cv;
  mk._cw = cw;
  mk._ch = ch;
  return cv;
}

function replayBrush(mk) {
  const cv = brushCanvasFor(mk);
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const pts = (mk.brush && mk.brush.points) || [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const x = p[0] * cv.width;
    const y = p[1] * cv.height;
    const w = Math.max(2, (p[2] || 0.06) * cv.width);
    if (p[3]) {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0,0,0,1)';
      ctx.beginPath();
      ctx.arc(x, y, w / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = 'rgba(255,255,255,1)';
      ctx.fillStyle = 'rgba(255,255,255,1)';
      ctx.lineWidth = w;
      if (i > 0) {
        const q = pts[i - 1];
        ctx.beginPath();
        ctx.moveTo(q[0] * cv.width, q[1] * cv.height);
        ctx.lineTo(x, y);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(x, y, w / 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.globalCompositeOperation = 'source-over';
  commitBrushAlpha(mk);
}

function commitBrushAlpha(mk) {
  const cv = brushCanvasFor(mk);
  const ctx = cv.getContext('2d');
  const img = ctx.getImageData(0, 0, cv.width, cv.height);
  const rows = [];
  const stepX = 1;
  for (let y = 0; y < cv.height; y += 2) {
    const row = new Uint8Array(cv.width);
    for (let x = 0; x < cv.width; x += stepX) {
      row[x] = img.data[(y * cv.width + x) * 4 + 3];
    }
    rows.push(row);
  }
  mk.alpha = rows;
  mk.alphaStep = 2;
}

function viewPoint(e) {
  const cv = $('view');
  const r = cv.getBoundingClientRect();
  const iw = cv.width || previewW || 1;
  const ih = cv.height || previewH || 1;
  const scale = Math.min(r.width / iw, r.height / ih);
  const dispW = iw * scale;
  const dispH = ih * scale;
  const ox = (r.width - dispW) / 2;
  const oy = (r.height - dispH) / 2;
  return [
    Math.min(1, Math.max(0, (e.clientX - r.left - ox) / dispW)),
    Math.min(1, Math.max(0, (e.clientY - r.top - oy) / dispH)),
  ];
}

function brushPoint(e) {
  const [nx, ny] = viewPoint(e);
  const mk = (activeMask >= 0) ? P.masks[activeMask] : null;
  const b = (mk && mk.brush) || {};
  return [nx, ny, Number(b.size || 0.06), !!b.erase];
}

function brushBind() {
  const view = $('view');

  view.addEventListener('pointerdown', (e) => {
    if (!BRUSH.on || M.cat !== 'mask' || activeMask < 0) return;
    const mk = P.masks[activeMask];
    if (!mk || mk.type !== 'brush') return;
    e.preventDefault();
    BRUSH.drawing = true;
    guideVisible = true;
    clearTimeout(guideTimer2);
    mk.brush.points = mk.brush.points || [];
    const cv = brushCanvasFor(mk);
    const ctx = cv.getContext('2d');
    const w = Math.max(2, (mk.brush.size || 0.06) * cv.width);
    const pt = brushPoint(e);
    mk.brush.points.push(pt);
    const x = pt[0] * cv.width, y = pt[1] * cv.height;

    if (mk.brush.erase) {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = '#000';
      ctx.beginPath();
      ctx.arc(x, y, w / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(x, y, w / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
    BRUSH.last = pt;
    try { view.setPointerCapture(e.pointerId); } catch (err) {}
    render();
  });

  view.addEventListener('pointermove', (e) => {
    if (!BRUSH.drawing || !BRUSH.on) return;
    const mk = P.masks[activeMask];
    if (!mk || !BRUSH.last) return;
    const pt = brushPoint(e);
    const cv = brushCanvasFor(mk);
    const ctx = cv.getContext('2d');
    const w = Math.max(2, (pt[2] || 0.06) * cv.width);
    const x0 = BRUSH.last[0] * cv.width, y0 = BRUSH.last[1] * cv.height;
    const x1 = pt[0] * cv.width, y1 = pt[1] * cv.height;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = w;
    if (mk.brush.erase) {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = 'rgba(255,255,255,1)';
    }
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';

    mk.brush.points.push(pt);
    BRUSH.last = pt;
    render();
  });

  const stop = () => {
    if (!BRUSH.drawing) return;
    BRUSH.drawing = false;
    BRUSH.last = null;
    const mk = P.masks[activeMask];
    if (mk) commitBrushAlpha(mk);
    schedule();
    pushHistory();
    showMaskGuide(1200);
  };
  view.addEventListener('pointerup', stop);
  view.addEventListener('pointercancel', stop);
  view.addEventListener('pointerleave', stop);
}

/* ================= 载入图片 ================= */
$('file').onchange = (e) => loadFile(e.target.files[0]);

const nativeBridge = (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.yingye) || null;
const androidBridge = window.yingyeNative || null;
const nativeCbs = {};
window.__nativeResult = function (id, payload) {
  const cb = nativeCbs[id];
  if (cb) { delete nativeCbs[id]; cb(payload); }
};
function nativeCall(action, data, timeoutMs) {
  return new Promise((resolve) => {
    if (!nativeBridge) { resolve(null); return; }
    const id = 'r' + Math.random().toString(36).slice(2);
    nativeCbs[id] = resolve;
    nativeBridge.postMessage({ action, id, data });
    setTimeout(() => { if (nativeCbs[id]) { delete nativeCbs[id]; resolve(null); } }, timeoutMs || 20000);
  });
}
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const s = String(fr.result);
      resolve(s.includes(',') ? s.split(',')[1] : s);
    };
    fr.onerror = reject;
    fr.readAsDataURL(file);
  });
}

async function loadFile(file) {
  if (!file) return;
  fileBlob = file;
  fileName = file.name;

  let source = file;
  if (nativeBridge) {
    try {
      const b64 = await fileToBase64(file);
      const res = await nativeCall('decode', { b64, name: file.name }, 25000);
      if (res && res.ok && res.dataUrl) {
        source = await (await fetch(res.dataUrl)).blob();
      }
    } catch (err) {}
  }

  let bmp;
  try {
    bmp = await createImageBitmap(source);
  } catch (err) {
    if (androidBridge) {
      try {
        const b64 = await fileToBase64(file);
        const url = androidBridge.decodeImage(b64);
        if (url) bmp = await createImageBitmap(await (await fetch(url)).blob());
      } catch (e2) {}
    }
    if (!bmp) { alert('这个格式解不开：' + file.name); return; }
  }

  imgCanvas = document.createElement('canvas');
  const scale = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  previewW = Math.round(bmp.width * scale);
  previewH = Math.round(bmp.height * scale);
  imgCanvas.width = previewW;
  imgCanvas.height = previewH;
  const ctx = imgCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, previewW, previewH);
  srcData = ctx.getImageData(0, 0, previewW, previewH);

  // Vision 关键点
  if (nativeBridge) {
    try {
      const res = await nativeCall('face', { b64: imgCanvas.toDataURL('image/jpeg', .8) }, 8000);
      if (res && res.ok && res.box) P.faceHint = { box: res.box, eyes: res.eyes || null };
    } catch (err) {}
  }

  $('empty').style.display = 'none';
  $('name').textContent = file.name;
  $('share').disabled = false;
  history = []; histIdx = -1;
  pushHistory();
  render();
}

/* ================= 顶栏 ================= */
$('pick').onclick = () => $('file').click();
$('undo').onclick = undo;
$('redo').onclick = redo;
$('share').onclick = () => openCat('export', null);
$('more').onclick = (e) => {
  e.stopPropagation();
  $('menu').classList.toggle('show');
};
document.addEventListener('click', (e) => {
  if (!e.target.closest('#menu') && !e.target.closest('#more')) $('menu').classList.remove('show');
});
const exportCfgBtn = $('exportCfg');
if (exportCfgBtn) {
  exportCfgBtn.onclick = () => {
    $('menu').classList.remove('show');
    openCat('export', null);
  };
}

$('reset').onclick = () => {
  Object.keys(P).forEach(k => {
    if (typeof P[k] === 'number') P[k] = (k.startsWith('grade_') && k.endsWith('_hue')) ? P[k] : 0;
  });
  P.masks = [];
  P.curves = { rgb: [[0,0],[1,1]], r: [[0,0],[1,1]], g: [[0,0],[1,1]], b: [[0,0],[1,1]] };
  activeMask = -1;
  renderPanel(); schedule(); pushHistory();
};

/* ================= 底部 ================= */
document.querySelectorAll('#mBar .mb').forEach(b => {
  b.onclick = () => openCat(b.dataset.cat, b);
});

function openCat(cat, btn) {
  if (M.cat === cat) { closeSheet(); return; }
  M.cat = cat;
  document.querySelectorAll('#mBar .mb').forEach(x => x.classList.toggle('on', !!btn && x === btn));
  $('mSheet').classList.toggle('tall', cat === 'ai' || cat === 'export');
  $('mSheet').classList.toggle('three', cat === 'edit');
  if (cat !== 'edit') {
    document.documentElement.style.removeProperty('--sheet-h');
    document.documentElement.style.removeProperty('--sheet-max');
    $('mSheet').dataset.userHeight = '';
    $('sheetBody').style.height = '';
    $('sheetBody').style.maxHeight = '';
  }
  $('mSheet').classList.add('show');
  document.body.classList.add('mobile-sheet-open');
  replayAnim();
  renderPanel();
  if (cat === 'mask') setTimeout(() => showMaskGuide(1200), 30);
}

function closeSheet() {
  M.cat = null;
  BRUSH.on = false;
  const sh = $('mSheet');
  sh.classList.add('closing');
  setTimeout(() => {
    sh.classList.remove('show', 'closing');
    document.body.classList.remove('mobile-sheet-open');
  }, 220);
  document.querySelectorAll('#mBar .mb').forEach(x => x.classList.remove('on'));
  schedule();
}

function replayAnim() {
  const sh = $('mSheet');
  sh.classList.remove('anim');
  void sh.offsetWidth;
  sh.classList.add('anim');
}

/* ================= 面板 ================= */
/* 面板高度可拖拽（pointer 事件挂到 document，手指移出手柄也能跟上） */
function sheetDragBind() {
  const sheet = $('mSheet');
  const handle = sheet && sheet.querySelector('.handle');
  if (!sheet || !handle || handle.dataset.drag) return;
  handle.dataset.drag = '1';

  let startY = 0, startH = 0, dragging = false;

  function apply(clientY) {
    const delta = startY - clientY;
    const maxH = Math.round(window.innerHeight * 0.72);
    const h = Math.min(maxH, Math.max(120, startH + delta));
    document.documentElement.style.setProperty('--sheet-h', h + 'px');
    document.documentElement.style.setProperty('--sheet-max', 'none');
    const body = $('sheetBody');
    if (body) { body.style.height = ''; body.style.maxHeight = 'none'; }
  }

  function begin(clientY) {
    startY = clientY;
    startH = sheet.getBoundingClientRect().height;
    dragging = true;
    sheet.dataset.userHeight = '1';
    document.body.style.userSelect = 'none';
  }

  function finish() {
    if (!dragging) return;
    dragging = false;
    document.body.style.userSelect = '';
  }

  // Pointer
  handle.addEventListener('pointerdown', (e) => {
    begin(e.clientY);
    try { handle.setPointerCapture(e.pointerId); } catch (err) {}
    e.preventDefault();
  });

  document.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    e.preventDefault();
    apply(e.clientY);
  }, { passive: false });

  document.addEventListener('pointerup', finish);
  document.addEventListener('pointercancel', finish);

  // 触摸兜底（部分旧 WebView）
  handle.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    begin(e.touches[0].clientY);
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!dragging || e.touches.length !== 1) return;
    e.preventDefault();
    apply(e.touches[0].clientY);
  }, { passive: false });

  document.addEventListener('touchend', finish);
  document.addEventListener('touchcancel', finish);

  // 双击复位
  handle.addEventListener('dblclick', () => {
    document.documentElement.style.removeProperty('--sheet-h');
    document.documentElement.style.removeProperty('--sheet-max');
    sheet.dataset.userHeight = '';
    const body = $('sheetBody');
    if (body) { body.style.height = ''; body.style.maxHeight = ''; }
    limitRows();
  });
}

function renderPanel() {
  setTimeout(syncDots, 0);
  const subbar = $('subBar');
  const body = $('sheetBody');
  subbar.innerHTML = '';
  body.innerHTML = '';
  subbar.classList.remove('show');

  if (!M.cat) return;

  if (M.cat === 'preset') {
    const wrap = document.createElement('div');
    wrap.className = 'mchips';
    Object.keys(PRESETS).forEach(n => {
      const c = document.createElement('div');
      c.className = 'mchip2';
      c.textContent = n;
      c.onclick = () => {
        Object.keys(PRESETS[n]).forEach(k => { P[k] = PRESETS[n][k]; });
        renderPanel(); schedule(); pushHistory();
      };
      wrap.appendChild(c);
    });
    body.appendChild(wrap);

    const tip = document.createElement('div');
    tip.className = 'mh';
    tip.textContent = '点一下直接套用，之后还能继续调';
    body.appendChild(tip);
    return;
  }

  if (M.cat === 'edit') {
    subbar.classList.add('show');
    setTimeout(limitRows, 20);
    GROUPS.forEach(([name], i) => {
      const b = document.createElement('button');
      b.className = 'msub' + (i === M.sub ? ' on' : '');
      b.textContent = name;
      b.onclick = () => { M.sub = i; renderPanel(); };
      subbar.appendChild(b);
    });
    if (M.sub === 0) {
      const cb = document.createElement('button');
      cb.className = 'msub action';
      cb.textContent = '∿ 曲线';
      cb.onclick = () => curveOpen();
      subbar.appendChild(cb);
    }
    if (M.sub === 1) {
      const gb = document.createElement('button');
      gb.className = 'msub action';
      gb.textContent = '分级';
      gb.onclick = () => gradeOpen();
      subbar.appendChild(gb);
      const mb = document.createElement('button');
      mb.className = 'msub action';
      mb.textContent = '混色';
      mb.onclick = () => mixOpen();
      subbar.appendChild(mb);
    }
    if (activeMask >= 0) {
      const hint = document.createElement('div');
      hint.className = 'mh';
      hint.textContent = '正在调整：蒙版 ' + (activeMask + 1) + '（只影响选区）';
      body.appendChild(hint);
    }
    GROUPS[M.sub][1].forEach(([key,label,min,max,step,dec]) => {
      body.appendChild(sliderRow(key, label, min, max, step, dec));
    });
    return;
  }

  if (M.cat === 'mask') {
    const chips = document.createElement('div');
    chips.className = 'mchips';
    const all = document.createElement('div');
    all.className = 'mchip2' + (activeMask < 0 ? ' on' : '');
    all.textContent = '🌐 整张图片';
    all.onclick = () => { activeMask = -1; renderPanel(); schedule(); };
    chips.appendChild(all);
    P.masks.forEach((mk, i) => {
      const c = document.createElement('div');
      c.className = 'mchip2' + (activeMask === i ? ' on' : '');
      const nm = mk.type === 'linear' ? '线性' : mk.type === 'radial' ? '径向'
                : mk.type === 'sky' ? '天空' : '画笔';
      c.textContent = nm + ' ' + (i + 1);
      c.onclick = () => { activeMask = i; renderPanel(); schedule(); showMaskGuide(1200); };
      chips.appendChild(c);
    });
    body.appendChild(chips);

    const grid = document.createElement('div');
    grid.className = 'mgrid';
    [['linear','+ 线性'],['radial','+ 径向'],['sky','+ 天空'],['brush','+ 画笔']].forEach(([t,n]) => {
      const b = document.createElement('button');
      b.className = 'mbtn2';
      b.textContent = n;
      b.onclick = () => {
        P.masks.push({
          type: t,
          geo: t === 'linear' ? { angle: 0, x: .5, y: .5 }
                              : t === 'radial' ? { x: .5, y: .5, rx: .25, ry: .25, feather: .5 }
                              : {},
          brush: t === 'brush' ? { size: 0.06, erase: false, points: [] } : undefined,
          params: { exposure: 0, contrast: 0, saturation: 0, temp: 0 },
        });
        activeMask = P.masks.length - 1;
        renderPanel(); pushHistory();
        showMaskGuide(1200);
      };
      grid.appendChild(b);
    });
    body.appendChild(grid);

    if (activeMask >= 0 && P.masks[activeMask].type === 'brush') {
      const mk = P.masks[activeMask];
      mk.brush = mk.brush || { size: 0.06, erase: false, points: [] };

      const pen = document.createElement('button');
      pen.className = 'mbtn2';
      pen.style.cssText = 'width:100%;' + (BRUSH.on ? 'background:#1f3a55;border-color:#4a90d9;color:#fff' : '');
      pen.textContent = BRUSH.on ? '✏️ 结束绘制' : '✏️ 开始绘制';
      pen.onclick = () => {
        BRUSH.on = !BRUSH.on;
        BRUSH.mask = activeMask;
        renderPanel();
        if (BRUSH.on) showMaskGuide();
      };
      body.appendChild(pen);

      const sz = document.createElement('div');
      sz.className = 'mrow';
      sz.innerHTML = '<label>笔刷</label>' +
        '<input type="range" min="1" max="20" step="1" value="' + Math.round(mk.brush.size * 100) + '">' +
        '<span class="val">' + Math.round(mk.brush.size * 100) + '</span>';
      const inp = sz.querySelector('input');
      const out = sz.querySelector('.val');
      inp.oninput = () => {
        mk.brush.size = Number(inp.value) / 100;
        out.textContent = inp.value;
      };
      body.appendChild(sz);

      const er = document.createElement('button');
      er.className = 'mbtn2';
      er.style.width = '100%';
      er.textContent = mk.brush.erase ? '橡皮：开' : '橡皮：关';
      er.onclick = () => { mk.brush.erase = !mk.brush.erase; renderPanel(); };
      body.appendChild(er);

      const clr = document.createElement('button');
      clr.className = 'mbtn2';
      clr.style.cssText = 'width:100%;color:#e08a8a';
      clr.textContent = '清空笔迹';
      clr.onclick = () => {
        mk.brush.points = [];
        mk.alpha = null;
        if (mk._canvas) {
          const c = mk._canvas.getContext('2d');
          c.clearRect(0, 0, mk._canvas.width, mk._canvas.height);
        }
        schedule();
        render();
      };
      body.appendChild(clr);
    }

    if (activeMask >= 0) {
      const go = document.createElement('button');
      go.className = 'mbtn2';
      go.style.cssText = 'width:100%;background:#ffd54a;border-color:#ffd54a;color:#111;font-weight:600';
      go.textContent = '去「编辑」调这个蒙版';
      go.onclick = () => {
        M.sub = 0;
        const btn = document.querySelector('#mBar .mb[data-cat="edit"]');
        openCat('edit', btn);
      };
      body.appendChild(go);

      const del = document.createElement('button');
      del.className = 'mbtn2';
      del.style.cssText = 'width:100%;color:#e08a8a;margin-top:6px';
      del.textContent = '删除蒙版';
      del.onclick = () => {
        P.masks.splice(activeMask, 1);
        activeMask = P.masks.length ? 0 : -1;
        renderPanel(); schedule(); pushHistory();
      };
      body.appendChild(del);
    }

    const tip = document.createElement('div');
    tip.className = 'mh';
    tip.textContent = activeMask >= 0
      ? '当前蒙版：编辑里的滑杆只作用于这块选区'
      : '当前是整张图片，编辑里的滑杆调全图';
    body.appendChild(tip);
    return;
  }

  if (M.cat === 'export') {
    const grid = document.createElement('div');
    grid.className = 'mgrid';
    [['png','PNG 无损'],['jpeg','JPEG 高清']].forEach(([v,n]) => {
      const b = document.createElement('button');
      b.className = 'mbtn2' + (EXPORT.kind === v ? ' primary' : '');
      b.textContent = n;
      b.onclick = () => { EXPORT.kind = v; renderPanel(); };
      grid.appendChild(b);
    });
    body.appendChild(grid);

    const q = document.createElement('div');
    q.className = 'mrow';
    q.innerHTML = '<label>质量</label>' +
      '<input type="range" min="70" max="100" step="1" value="' + EXPORT.quality + '">' +
      '<span class="val">' + EXPORT.quality + '</span>';
    const inp = q.querySelector('input');
    const out = q.querySelector('.val');
    inp.oninput = () => { EXPORT.quality = Number(inp.value); out.textContent = inp.value; };
    body.appendChild(q);

    const go = document.createElement('button');
    go.className = 'mbtn2';
    go.style.cssText = 'width:100%;background:#ffd54a;border-color:#ffd54a;color:#111;font-weight:600';
    go.textContent = '导出这张照片';
    go.onclick = () => doExport(EXPORT.kind);
    body.appendChild(go);

    const tip = document.createElement('div');
    tip.className = 'mh';
    tip.id = 'exportTip';
    tip.textContent = '按原图尺寸重新计算，保存到相册';
    body.appendChild(tip);
    return;
  }

  if (M.cat === 'ai') {
    const ta = document.createElement('textarea');
    ta.id = 'aiText';
    ta.rows = 2;
    ta.placeholder = '说说想怎么修，比如：整体通透一点、天空更蓝';
    ta.style.cssText = 'width:100%;padding:8px;font-size:13px;border-radius:8px;' +
      'background:#111;border:1px solid #3a3a3a;color:#e6e6e6;resize:none;margin-bottom:8px';
    body.appendChild(ta);

    const go = document.createElement('button');
    go.className = 'mbtn2';
    go.style.cssText = 'width:100%;background:#ffd54a;border-color:#ffd54a;color:#111;font-weight:600';
    go.textContent = '✦ 让 AI 修图';
    go.onclick = () => aiApply(ta.value);
    body.appendChild(go);

    const cfg = document.createElement('button');
    cfg.className = 'mbtn2';
    cfg.style.cssText = 'width:100%;margin-top:6px';
    cfg.textContent = '⚙ AI 设置（词表 / 接入 API）';
    cfg.onclick = () => aiCfgOpen();
    body.appendChild(cfg);

    const tip = document.createElement('div');
    tip.className = 'mh';
    tip.id = 'aiTip';
    tip.textContent = '当前：' + (AI_CFG.mode === 'api' ? '接入 API' : '词表理解（离线）');
    body.appendChild(tip);
    return;
  }
}

function sliderRow(key, label, min, max, step, dec, target) {
  const obj = target || P;
  const row = document.createElement('div');
  row.className = 'mrow';
  row.innerHTML = `<label>${label}</label>
    <input type="range" min="${min}" max="${max}" step="${step}" value="${obj[key] || 0}">
    <span class="val">${fmt(obj[key] || 0, dec)}</span>`;
  const inp = row.querySelector('input');
  const out = row.querySelector('.val');
  const sw = SWATCH[key];
  if (sw) {
    inp.classList.add('cgrad');
    inp.style.setProperty('--c1', sw[0]);
    inp.style.setProperty('--c2', sw[1]);
  }
  inp.oninput = () => {
    obj[key] = Number(inp.value);
    out.textContent = fmt(obj[key], dec);
    syncDots();
    schedule();
  };
  inp.onchange = () => pushHistory();
  return row;
}

/* 只露三行，但内容少时不留空 */
function limitRows() {
  const body = $('sheetBody');
  const sheet = $('mSheet');
  if (!body || !sheet) return;
  if (sheet.dataset.userHeight === '1') return;

  body.style.height = '';
  body.style.maxHeight = 'none';
  sheet.style.height = '';
  sheet.style.maxHeight = '';

  requestAnimationFrame(() => {
    const rows = body.querySelectorAll('.mrow');
    if (!rows.length) return;

    const visible = Math.min(3, rows.length);
    let h;
    if (rows.length <= 3) {
      h = body.scrollHeight + 2;
    } else {
      const first = rows[0];
      const rowH = first.offsetHeight + 8;      // 行高 + 间距
      h = visible * rowH + 2;
    }
    body.style.height = h + 'px';
    body.style.maxHeight = 'none';
    body.style.overflowY = 'auto';
  });
}



function fmt(v, d) { return (Number(v) >= 0 ? '+' : '') + Number(v).toFixed(d); }

/* ================= AI（本地规则） ================= */
const AI_RULES = [
  [/天空/, 'sky'], [/下半|地面|下面/, 'lower'], [/主体|中间/, 'center'],
  [/通透|去灰/, 'clear'], [/电影/, 'cinema'], [/日系/, 'jp'], [/黑白/, 'bw'],
  [/暖|黄昏/, 'warm'], [/冷|蓝/, 'cool'],
];


/* 把 AI 返回的 params / masks 落到引擎参数里 */
function applyAiResult(r) {
  let changed = 0;
  if (r.params) {
    Object.entries(r.params).forEach(([k, v]) => {
      if (typeof P[k] === 'number' && typeof v === 'number') { P[k] = v; changed++; }
    });
  }
  const masks = Array.isArray(r.masks) ? r.masks : [];
  masks.forEach(m => {
    if (!m || !m.type) return;
    const geo = Object.assign({}, m.geo || {});
    if (m.type === 'linear') {
      if (geo.angle === undefined) geo.angle = 0;
      if (geo.y === undefined) geo.y = 0.5;
      if (geo.x === undefined) geo.x = 0.5;
    } else if (m.type === 'radial') {
      geo.x = geo.x === undefined ? 0.5 : geo.x;
      geo.y = geo.y === undefined ? 0.5 : geo.y;
      geo.rx = geo.rx === undefined ? 0.25 : geo.rx;
      geo.ry = geo.ry === undefined ? 0.25 : geo.ry;
      geo.feather = geo.feather === undefined ? 0.5 : geo.feather;
    }
    const params = {};
    Object.entries(m.params || {}).forEach(([k, v]) => {
      if (typeof v === 'number') params[k] = v;
    });
    P.masks.push({ type: m.type, geo, params, brushOn: false });
    activeMask = P.masks.length - 1;
    changed++;
  });
  return changed ? '' : '没有可应用的参数';
}

async function aiApply(text) {
  const t = (text || '').trim();
  const tip = $('aiTip');
  if (!t) { tip.textContent = '先说一句想怎么修'; return; }
  if (AI_CFG.mode === 'api' && AI_CFG.key) {
    tip.textContent = 'AI 理解中…';
    const r = await aiAsk(t);
    if (r) {
      const done = applyAiResult(r);
      tip.textContent = 'AI：' + (r.reason || ('已应用' + done));
      renderPanel(); schedule(); pushHistory();
      return;
    }
    tip.textContent = 'API 调用失败，改用离线词表';
  }

  const hits = [];
  AI_RULES.forEach(([re, key]) => { if (re.test(t)) hits.push(key); });

  // 强度
  let k = 1;
  if (/稍微|一点|淡一点/.test(t)) k = 0.6;
  if (/很|非常|大幅|明显/.test(t)) k = 1.5;

  let acted = false;
  hits.forEach(h => {
    if (h === 'clear') { P.dehaze += 18 * k; P.contrast += 10 * k; acted = true; }
    if (h === 'cinema') { Object.assign(P, PRESETS['电影感']); acted = true; }
    if (h === 'jp') { Object.assign(P, PRESETS['日系清新']); acted = true; }
    if (h === 'bw') { P.saturation = -100; acted = true; }
    if (h === 'warm') { P.temp = Math.min(100, P.temp + 25 * k); acted = true; }
    if (h === 'cool') { P.temp = Math.max(-100, P.temp - 25 * k); acted = true; }
    if (h === 'sky' || h === 'lower' || h === 'center') {
      P.masks.push(
        h === 'sky'
          ? { type: 'sky', geo: {}, params: { exposure: 0.08 * k, saturation: 0.06 * k, de: 0, temp: 6 * k }, brushOn: false }
          : { type: 'linear', geo: { angle: 0, x: .5, y: h === 'lower' ? .8 : .5 }, params: { exposure: h === 'lower' ? .12 * k : 0 }, brushOn: false }
      );
      activeMask = P.masks.length - 1;
      acted = true;
    }
  });

  if (!acted) {
    P.exposure += 0.1 * k;
    tip.textContent = '没听懂「' + t + '」，先轻微提亮了一下（可用词：磨皮/瘦脸/大眼/去灰/电影/日系/暖/冷/黑白/天空）';
  } else {
    tip.textContent = '已应用：' + hits.map(h => ({
      smooth: '磨皮', slim: '瘦脸', eyes: '大眼', clear: '去灰通透',
      cinema: '电影感', jp: '日系', bw: '黑白', warm: '偏暖', cool: '偏冷',
      sky: '天空蒙版', lower: '下半蒙版', center: '中心蒙版',
    }[h] || h)).join(' + ');
  }
  renderPanel(); schedule(); pushHistory();
}


/* ================= AI 设置 ================= */
let AI_CFG = (() => {
  try {
    return Object.assign({ mode: 'rules', base_url: 'https://api.deepseek.com',
                           model: 'deepseek-flash', key: '' },
                         JSON.parse(localStorage.getItem('aiCfg') || '{}'));
  } catch (e) {
    return { mode: 'rules', base_url: 'https://api.deepseek.com', model: 'deepseek-flash', key: '' };
  }
})();

function aiCfgSave(patch) {
  AI_CFG = Object.assign(AI_CFG, patch);
  localStorage.setItem('aiCfg', JSON.stringify(AI_CFG));
}

function aiCfgOpen() {
  $('aiCfg').classList.add('show');
  aiCfgFill();
}

function aiCfgFill() {
  const isApi = AI_CFG.mode === 'api';
  $('aiModeRules').classList.toggle('on', !isApi);
  $('aiModeApi').classList.toggle('on', isApi);
  $('aiApiFields').style.display = isApi ? '' : 'none';
  $('aiBase').value = AI_CFG.base_url || '';
  $('aiModel').value = AI_CFG.model || '';
  $('aiKey').value = '';
}

function aiCfgBind() {
  $('aiModeRules').onclick = () => { AI_CFG.mode = 'rules'; aiCfgFill(); };
  $('aiModeApi').onclick = () => { AI_CFG.mode = 'api'; aiCfgFill(); };
  $('aiCfgDone').onclick = () => {
    const key = $('aiKey').value.trim();
    aiCfgSave({
      mode: AI_CFG.mode,
      base_url: $('aiBase').value.trim(),
      model: $('aiModel').value.trim(),
      key: key || AI_CFG.key,
    });
    $('aiCfg').classList.remove('show');
    renderPanel();
  };
}


const SYS_PROMPT = [
  '你是专业照片调色助手。用户用中文描述需求，你输出 JSON，不要解释。',
  '格式：{"params":{...},"masks":[{"type":"linear|radial|sky","geo":{...},"params":{...}}],"reason":"一句话"}',
  'params 可用键（数值，没提到就不要写）：',
  'exposure(-1~1), contrast(-100~100), highlights, shadows, whites, blacks,',
  'temp(-100~100), tint, vibrance, saturation, clarity, dehaze, vignette(0~100), grain(0~100),',
  'sharpness(0~100), denoise(0~100), ',
  'split_teal(0~100), split_magenta(0~100), split_orange(0~100),',
  'grade_shadow_hue(0~360), grade_shadow_sat(0~100), grade_mid_hue, grade_mid_sat, grade_high_hue, grade_high_sat,',
  'red_hue/red_sat/red_lum 等 8 个颜色（red,orange,yellow,green,aqua,blue,purple,magenta，取值 -100~100）。',
  'masks 只用于局部：',
  'type=sky 表示天空（不用 geo）；type=linear 需要 geo {angle:0,y:0.5}，y=0 是画面上方；',
  'type=radial 需要 geo {x,y,rx,ry,feather}，x/y 是 0~1 的相对位置。',
  '每个 mask 的 params 用同样的键，表示只在该区域生效。',
  '整张图统一调整时不要给 masks。reason 用中文简短说明。',
].join(' ');

/* 调大模型；失败返回 null */
async function aiAsk(text) {
  if (!AI_CFG.key) return null;
  const base = (AI_CFG.base_url || '').replace(/\/+$/, '');
  const url = base + '/chat/completions';
  const body = {
    model: AI_CFG.model || 'deepseek-flash',
    messages: [
      { role: 'system', content: SYS_PROMPT },
      { role: 'user', content: text },
    ],
    temperature: 0.3,
  };
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + AI_CFG.key },
      body: JSON.stringify(body),
    });
    const d = await res.json();
    const content = d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content;
    if (!content) return null;
    const m = content.match(/\{[\s\S]*\}/);
    return m ? JSON.parse(m[0]) : null;
  } catch (e) {
    return null;
  }
}


/* ================= 改动标记 ================= */
const GROUPS_KEYS = {
  light: ['exposure','contrast','highlights','shadows','whites','blacks'],
  color: ['temp','tint','vibrance','saturation'],
  effect: ['clarity','dehaze','vignette','grain','split_teal','split_magenta','split_orange'],
  detail: ['sharpness','denoise'],
};

function groupDirty() {
  const t = targetParams();
  const out = {};
  Object.entries(GROUPS_KEYS).forEach(([k, keys]) => {
    out[k] = keys.some(x => Math.abs(Number(t[x] || 0)) > 0.001);
  });
  out.edit = Object.values(out).some(Boolean);
  out.mask = P.masks.some(mk => Object.values(mk.params || {}).some(v => Math.abs(Number(v)) > 0.001));
  const AMP = ['exposure','contrast','highlights','shadows','whites','blacks','temp','tint',
               'vibrance','saturation','clarity','dehaze','vignette','grain','sharpness','denoise',
               'grade_shadow_sat','grade_mid_sat','grade_high_sat'];
  out.preset = AMP.some(k => Math.abs(Number(P[k] || 0)) > 0.001);
  out.grade = ['grade_shadow_sat','grade_mid_sat','grade_high_sat'].some(k => Math.abs(Number(P[k] || 0)) > 0.001);
  out.mix = ['red','orange','yellow','green','aqua','blue','purple','magenta']
    .some(c => ['_hue','_sat','_lum'].some(sf => Math.abs(Number(P[c + sf] || 0)) > 0.001));
  return out;
}

function syncDots() {
  const d = groupDirty();
  document.querySelectorAll('#mBar .mb').forEach(b => {
    const cat = b.dataset.cat;
    b.classList.toggle('hasdot', cat === 'mask' ? d.mask : cat === 'edit' ? d.edit : false);
  });
  document.querySelectorAll('#mSubBar .msub').forEach(b => {
    const t = b.textContent.trim();
    if (t === '亮度') b.classList.toggle('hasdot', d.light);
    else if (t === '颜色') b.classList.toggle('hasdot', d.color);
    else if (t === '效果') b.classList.toggle('hasdot', d.effect);
    else if (t === '细节') b.classList.toggle('hasdot', d.detail);
    else if (t === '∿ 曲线') b.classList.toggle('hasdot', false);
    else if (t === '分级') b.classList.toggle('hasdot', d.grade);
    else if (t === '混色') b.classList.toggle('hasdot', d.mix);
  });
}

/* ================= 曲线 ================= */
const MC = { ch: 'rgb', drag: -1 };

function curvePts() { return (P.curves[MC.ch] || [[0,0],[1,1]]).slice().sort((a,b) => a[0]-b[0]); }

function curveOpen() {
  document.body.classList.add('ov-open');
  $('curveBox').classList.add('show');
  requestAnimationFrame(() => { curveResize(); curveDraw(); });
}
function curveResize() {
  const cv = $('curveCanvas');
  const r = cv.getBoundingClientRect();
  cv.width = Math.max(140, Math.round(r.width));
  cv.height = Math.max(140, Math.round(r.height));
}
function curveDraw() {
  const cv = $('curveCanvas');
  if (!cv.width) return;
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(255,255,255,.15)';
  for (let i = 1; i < 4; i++) {
    ctx.beginPath(); ctx.moveTo(i*W/4, 0); ctx.lineTo(i*W/4, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i*H/4); ctx.lineTo(W, i*H/4); ctx.stroke();
  }
  const color = MC.ch === 'rgb' ? '#fff' : MC.ch === 'r' ? '#ff5a5a' : MC.ch === 'g' ? '#4fbf5f' : '#4a90d9';
  const lut = monotoneCurve(curvePts(), 128);
  ctx.strokeStyle = color; ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i < 128; i++) {
    const x = i / 127, y = lut[i];
    i === 0 ? ctx.moveTo(x*W, (1-y)*H) : ctx.lineTo(x*W, (1-y)*H);
  }
  ctx.stroke();
  curvePts().forEach(pt => {
    ctx.beginPath(); ctx.arc(pt[0]*W, (1-pt[1])*H, 6, 0, Math.PI*2);
    ctx.fillStyle = '#111'; ctx.fill();
    ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();
  });
}
function curveBind() {
  const cv = $('curveCanvas');
  const norm = (e) => {
    const r = cv.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX-r.left)/r.width)),
            Math.min(1, Math.max(0, 1-(e.clientY-r.top)/r.height))];
  };
  const hit = (e) => {
    const r = cv.getBoundingClientRect();
    let best = -1, bd = 22;
    curvePts().forEach((pt,i) => {
      const d = Math.hypot(pt[0]*r.width-(e.clientX-r.left), (1-pt[1])*r.height-(e.clientY-r.top));
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  };
  cv.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const pts = P.curves[MC.ch];
    let idx = hit(e);
    if (idx < 0) {
      const [nx,ny] = norm(e);
      pts.push([nx,ny]);
      pts.sort((a,b)=>a[0]-b[0]);
      idx = pts.findIndex(p => Math.abs(p[0]-nx) < 1e-6);
    }
    MC.drag = idx;
    try { cv.setPointerCapture(e.pointerId); } catch (err) {}
    curveDraw();
  });
  cv.addEventListener('pointermove', (e) => {
    if (MC.drag < 0) return;
    const pts = P.curves[MC.ch];
    const [nx,ny] = norm(e);
    pts[MC.drag][1] = ny;
    if (MC.drag > 0 && MC.drag < pts.length-1) {
      pts[MC.drag][0] = nx;
      const cur = pts[MC.drag];
      pts.sort((a,b)=>a[0]-b[0]);
      MC.drag = pts.indexOf(cur);
    }
    curveDraw(); schedule();
  });
  cv.addEventListener('pointerup', () => { MC.drag = -1; curveDraw(); pushHistory(); });
  document.querySelectorAll('#curveBox .chDot').forEach(b => {
    b.onclick = () => {
      MC.ch = b.dataset.ch;
      document.querySelectorAll('#curveBox .chDot').forEach(x => x.classList.toggle('on', x === b));
      curveDraw();
    };
  });
  $('curveDone').onclick = () => {
    $('curveBox').classList.remove('show');
    document.body.classList.remove('ov-open');
    schedule(); pushHistory();
  };
}

/* ================= 分级 ================= */
const MG = { zone: 'shadow', hue: 0, sat: 0 };
const MG_KEY = { shadow: ['grade_shadow_hue','grade_shadow_sat'],
                 mid: ['grade_mid_hue','grade_mid_sat'],
                 high: ['grade_high_hue','grade_high_sat'] };

function gradeOpen() {
  document.body.classList.add('ov-open');
  $('gradeBox').classList.add('show');
  gradeLoad();
  requestAnimationFrame(() => { gradeResize(); gradeDraw(); });
}
function gradeLoad() {
  const [hk, sk] = MG_KEY[MG.zone];
  MG.hue = Number(P[hk] ?? 0); MG.sat = Number(P[sk] ?? 0);
  $('gradeSat').value = MG.sat;
  $('gradeSatVal').textContent = Math.round(MG.sat);
  document.querySelectorAll('#gradeZones .zone').forEach(b => b.classList.toggle('on', b.dataset.zone === MG.zone));
}
function gradeResize() {
  const cv = $('gradeCanvas');
  const r = cv.getBoundingClientRect();
  cv.width = Math.round(r.width); cv.height = Math.round(r.height);
}
function gradeDraw() {
  const cv = $('gradeCanvas');
  if (!cv.width) return;
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height, cx = W/2, cy = H/2, R = Math.min(W,H)/2 - 2;
  ctx.clearRect(0,0,W,H);
  for (let a = 0; a < 360; a += 3) {
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, R, (a-2)*Math.PI/180, (a+2)*Math.PI/180);
    ctx.closePath();
    ctx.fillStyle = `hsl(${a},100%,55%)`;
    ctx.fill();
  }
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
  g.addColorStop(0, 'rgba(255,255,255,.95)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI*2); ctx.fill();

  if (MG.sat > 0.5) {
    const a = MG.hue * Math.PI / 180, d = (MG.sat/100)*R;
    ctx.beginPath(); ctx.arc(cx+Math.cos(a)*d, cy+Math.sin(a)*d, 10, 0, Math.PI*2);
    ctx.fillStyle = 'rgba(255,255,255,.95)'; ctx.fill();
    ctx.strokeStyle = '#111'; ctx.lineWidth = 2; ctx.stroke();
  }
}
function gradeBind() {
  const cv = $('gradeCanvas');
  const pick = (e) => {
    const r = cv.getBoundingClientRect();
    const x = e.clientX - r.left - r.width/2;
    const y = e.clientY - r.top - r.height/2;
    const R = Math.min(r.width, r.height)/2;
    MG.sat = Math.round(Math.min(1, Math.hypot(x,y)/R) * 100);
    MG.hue = Math.round((Math.atan2(y,x)*180/Math.PI+360)%360);
    const [hk,sk] = MG_KEY[MG.zone];
    P[hk] = MG.hue; P[sk] = MG.sat;
    $('gradeSat').value = MG.sat;
    $('gradeSatVal').textContent = MG.sat;
    gradeDraw(); schedule();
  };
  cv.addEventListener('pointerdown', (e) => {
    e.preventDefault(); pick(e);
    try { cv.setPointerCapture(e.pointerId); } catch (err) {}
  });
  cv.addEventListener('pointermove', (e) => { if (e.buttons) pick(e); });
  cv.addEventListener('pointerup', () => pushHistory());
  $('gradeSat').oninput = (e) => {
    MG.sat = Number(e.target.value);
    $('gradeSatVal').textContent = MG.sat;
    P[MG_KEY[MG.zone][1]] = MG.sat;
    gradeDraw(); schedule();
  };
  document.querySelectorAll('#gradeZones .zone').forEach(b => {
    b.onclick = () => { MG.zone = b.dataset.zone; gradeLoad(); gradeDraw(); };
  });
  $('gradeDone').onclick = () => {
    $('gradeBox').classList.remove('show');
    document.body.classList.remove('ov-open');
    schedule(); pushHistory();
  };
}

/* ================= 混色（HSL） ================= */
const MIX = [['red','红','#ff4d4d'],['orange','橙','#ff9a3c'],['yellow','黄','#ffd93b'],
             ['green','绿','#3ddc63'],['aqua','青','#2fd6c3'],['blue','蓝','#3d8bfd'],
             ['purple','紫','#9b5cf6'],['magenta','洋红','#ff5ac8']];

function mixOpen() {
  document.body.classList.add('ov-open');
  $('mixBox').classList.add('show');
  mixRender();
}

function shiftHue(hex, deg) {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0, sat = 0;
  if (max !== min) {
    const d = max - min;
    sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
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
  if (sat === 0) { rr = gg = bb = l; }
  else {
    const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat;
    const pp = 2 * l - q;
    rr = hue2rgb(pp, q, h + 1 / 3);
    gg = hue2rgb(pp, q, h);
    bb = hue2rgb(pp, q, h - 1 / 3);
  }
  const to = (v) => Math.round(v * 255).toString(16).padStart(2, '0');
  return '#' + to(rr) + to(gg) + to(bb);
}

function mixRender() {
  const chips = $('mixChips');
  chips.innerHTML = '';
  MIX.forEach(([k, n, c]) => {
    const wrap = document.createElement('div');
    wrap.className = 'mixCol' + (MM.color === k ? ' on' : '');

    const dot = document.createElement('div');
    dot.className = 'mixDot';
    dot.style.background = c;

    const name = document.createElement('div');
    name.className = 'mixName';
    name.textContent = n;

    wrap.appendChild(dot);
    wrap.appendChild(name);
    wrap.onclick = () => { MM.color = k; mixRender(); };
    chips.appendChild(wrap);
  });

  const body = $('mixBody');
  body.innerHTML = '';

  const cur = MIX.find(x => x[0] === MM.color) || MIX[0];
  const base = cur[2];

  const rows = [
    ['_hue', '色相', shiftHue(base, -38), shiftHue(base, 38)],
    ['_sat', '饱和', '#7c7c86', base],
    ['_lum', '明度', '#0b0b0d', base],
  ];

  rows.forEach(([sfx, label, c1, c2]) => {
    const key = MM.color + sfx;
    const row = document.createElement('div');
    row.className = 'mrow';
    row.innerHTML = `<label>${label}</label>
      <input type="range" min="-100" max="100" step="1" value="${P[key] || 0}">
      <span class="val">${P[key] || 0}</span>`;
    const inp = row.querySelector('input');
    const out = row.querySelector('.val');
    inp.style.setProperty('--c1', c1);
    inp.style.setProperty('--c2', c2);
    inp.oninput = () => {
      P[key] = Number(inp.value);
      out.textContent = inp.value;
      syncDots();
      schedule();
    };
    inp.onchange = () => pushHistory();
    body.appendChild(row);
  });

  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.textContent = '只影响画面里的' + cur[1] + '色区域';
  body.appendChild(tip);
}

const MM = { color: 'red' };
function mixBind() {
  $('mixDone').onclick = () => {
    $('mixBox').classList.remove('show');
    document.body.classList.remove('ov-open');
    schedule(); pushHistory();
  };
}

/* ================= 导出 ================= */
const EXPORT = { kind: 'jpeg', quality: 95 };

async function doExport(kind) {
  if (!fileBlob) return;

  let bmp;
  try { bmp = await createImageBitmap(fileBlob); }
  catch (err) { return; }

  const w = bmp.width, h = bmp.height;
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const data = ctx.getImageData(0, 0, w, h);

  // 预览坐标下的关键点按比例放大
  const out = processImage(data.data, w, h, P);
  ctx.putImageData(new ImageData(out, w, h), 0, 0);

  const mime = kind === 'png' ? 'image/png' : 'image/jpeg';
  const dataUrl = cv.toDataURL(mime, EXPORT.quality / 100);
  const b64 = dataUrl.split(',')[1];

  if (androidBridge) {
    const ok = androidBridge.saveImage(b64, mime);
    const tip = $('exportTip');
    if (tip) tip.textContent = ok ? '已保存到相册' : '保存失败，请检查相册权限';
    return;
  }

  if (nativeBridge) {
    let original = '';
    try {
      if (fileBlob && fileBlob.size < 15 * 1024 * 1024) {
        original = await fileToBase64(fileBlob);
      }
    } catch (e) {}
    const res = await nativeCall('save', { b64, mime, original }, 40000);
    const tip = $('exportTip');
    if (tip) tip.textContent = (res && res.ok) ? '已保存到相册（保留拍摄信息）' : '保存失败，请检查相册权限';
    return;
  }

  // 浏览器兜底
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = (fileName || 'yingye').replace(/\.[^.]+$/, '') + (kind === 'png' ? '.png' : '.jpg');
  a.click();
}

/* ================= LUT ================= */
$('lutFile').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const lut = parseCube(await f.text());
  if (lut) { P.lut = lut; renderPanel(); schedule(); }
  else alert('这个 .cube 读不出来');
};

/* ================= 启动 ================= */
curveBind();
gradeBind();
mixBind();
brushBind();
sheetDragBind();
aiCfgBind();
$('mHandle').onclick = () => closeSheet();
function syncBarH() {
  const bar = mBar;
  if (!bar) return;
  document.documentElement.style.setProperty('--barh', bar.offsetHeight + 'px');
}
window.addEventListener('resize', syncBarH);
window.addEventListener('orientationchange', () => setTimeout(syncBarH, 300));

syncBarH();
syncTop();
renderPanel();

// 调试：用 #edit / #preset 直接打开面板
if (location.hash) {
  const raw = location.hash.slice(1);
  const parts = raw.split('-');
  const cat = parts[0];
  if (parts[1] !== undefined) M.sub = Number(parts[1]);
  const btn = document.querySelector('#mBar .mb[data-cat="' + cat + '"]');
  if (cat === 'export') openCat('export', null);
  else if (cat === 'mix') mixOpen();
  else if (cat === 'curve') curveOpen();
  else if (cat === 'grade') gradeOpen();
  else if (btn) openCat(cat, btn);
}

})();
