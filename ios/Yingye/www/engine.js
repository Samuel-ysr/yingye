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
export function monotoneCurve(points, n) {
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
export function parseCube(text) {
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
export function buildBrushAlpha(mask, cols, rows) {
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
export function processImage(src, w, h, p) {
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

  // 11.7) 人像：磨皮 / 瘦脸 / 大眼
  if (Number(p.face_smooth || 0) > 0.5 || Number(p.face_slim || 0) > 0.5 || Number(p.face_eyes || 0) > 0.5) {
    portraitPass(out, w, h, p);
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
