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
