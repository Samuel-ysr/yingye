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

const HUE_CENTER = { red: 0, orange: 30, yellow: 60, green: 120, aqua: 180, blue: 240, purple: 300, magenta: 330 };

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
  if (mask.type === 'smart') {
    const [r,green,b]=px;
    const t=g.kind==='foliage'?(green-Math.max(r,b)-3)/35 :
      .5+((.299*r+.587*green+.114*b)/255-g.cut)*(g.kind==='lights'?5:-5);
    const v=clamp01(t);return v*v*(3-2*v);
  }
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
function lookupCurve(lut,value) {
  if (!lut) return clamp01(value);
  const z=clamp01(value)*(lut.length-1), i=Math.min(Math.floor(z),lut.length-2);
  return lut[i]+(lut[i+1]-lut[i])*(z-i);
}

function tonePivot(src) {
  const bins=new Uint32Array(1024), scale=src instanceof Uint16Array?65535:255;
  const step=Math.max(1,Math.floor(src.length/4/160000))*4;
  let total=0;
  for(let i=0;i<src.length;i+=step){
    const l=.2126*(src[i]/scale)**2.2+.7152*(src[i+1]/scale)**2.2+.0722*(src[i+2]/scale)**2.2;
    bins[Math.round(l*1023)]++; total++;
  }
  for(let i=0,n=0;i<bins.length;i++){ n+=bins[i]; if(n>=total/2) return i/1023; }
  return .18;
}

function processImage(src, w, h, p, options={}) {
  const out = new Float32Array(src.length);
  const top=options.top||0, fullHeight=options.height||h;
  const max=src instanceof Uint16Array?65535:255;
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

  const gain=2**exposure;
  const pivot=contrast?Math.max(.04,Math.min(.5,(options.pivot ?? tonePivot(src))*gain)):.18;
  function table(channel){
    const pts=p.curves && p.curves[channel];
    if(!pts || pts.length<2 || (pts.length===2 && pts[0][0]===0 && pts[0][1]===0 &&
       pts[1][0]===1 && pts[1][1]===1)) return null;
    return monotoneCurve(pts,4096);
  }
  const master=table('rgb'), rLut=table('r'), gLut=table('g'), bLut=table('b');

  const gradShSat = Number(p.grade_shadow_sat || 0) / 100;
  const gradMidSat = Number(p.grade_mid_sat || 0) / 100;
  const gradHiSat = Number(p.grade_high_sat || 0) / 100;
  const gradShHue = Number(p.grade_shadow_hue || 220) / 360;
  const gradMidHue = Number(p.grade_mid_hue || 40) / 360;
  const gradHiHue = Number(p.grade_high_hue || 45) / 360;

  const hueShift = Number(p.hue_shift || 0) / 360;

  const tone=contrast||highlights||shadows||whites||blacks;
  const evFactor=gain**(1/2.2);
  const adjust=v=>clamp01(contrast?pivot*(Math.max(v,1e-4)/pivot)**(1+contrast*.6):v)**(1/2.2);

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
    let r=src[o]/max, g=src[o+1]/max, b=src[o+2]/max;
    let lum;
    if(tone){
      r=r**2.2*gain; g=g**2.2*gain; b=b**2.2*gain;
      const l=.2126*r+.7152*g+.0722*b;
      let factor=1+shadows*.95/(1+(l/.06)**2);
      factor*=1+highlights*.5*clamp01((l-.25)/.75)**1.2;
      factor*=1+whites*.35*clamp01((l-.5)/.5)**2;
      const toe=blacks*clamp01((.3-l)/.3)**2;
      factor*=1+Math.min(0,toe)*.6;
      const lift=Math.max(0,toe)*.05;
      r=adjust(r*factor+lift); g=adjust(g*factor+lift); b=adjust(b*factor+lift);
    } else if(exposure) {
      r=clamp01(r*evFactor); g=clamp01(g*evFactor); b=clamp01(b*evFactor);
    }
    r=clamp01(r*(1+.25*temp)*(1+.10*tint));
    g=clamp01(g*(1-.18*tint)); b=clamp01(b*(1-.22*temp));

    // 5) 色相偏移
    if (hueShift !== 0) {
      let [hh, ss, ll] = rgbToHsl(clamp01(r), clamp01(g), clamp01(b));
      hh = (hh + hueShift + 1) % 1;
      const c = hslToRgb(hh, ss, ll);
      r = c[0]; g = c[1]; b = c[2];
    }

    // HSV saturation, including a neutral guard for low-chroma pixels.
    if(saturation || vibrance){
      const hi=Math.max(r,g,b), lo=Math.min(r,g,b);
      if(hi>lo){
        const original=(hi-lo)/hi;
        let sat=original*(1+saturation);
        sat+=vibrance*(60/255)*(1-Math.min(1,sat)**1.5)*Math.min(1,sat*10);
        const f=clamp01(sat)/original;
        r=hi+(r-hi)*f; g=hi+(g-hi)*f; b=hi+(b-hi)*f;
      }
    }

    // 8) HSL 分色（只在有 HSL 参数时计算）
    if (anyHsl) {
    let [hs, sat2, l2] = rgbToHsl(clamp01(r), clamp01(g), clamp01(b));
    let touched = false;
    for (const hue of HUES) {
      const hueDeg = hs * 360;
      const center = HUE_CENTER[hue];
      let diff = Math.abs(((hueDeg - center + 540) % 360) - 180);
      const wgt = Math.exp(-diff*diff/(2*36*36));
      const dh = Number(p[hue + '_hue'] || 0) / 100;
      const ds = Number(p[hue + '_sat'] || 0) / 100;
      const dl = Number(p[hue + '_lum'] || 0) / 100;
      if (dh === 0 && ds === 0 && dl === 0) continue;
      hs = (hs + dh / 6 * wgt + 1) % 1;
      sat2 = clamp01(sat2 + ds * 0.5 * wgt);
      l2 = clamp01(l2 + dl * (60/255) * wgt);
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
      const x = (i % w) / w - .5, y = (top+Math.floor(i/w))/fullHeight - .5;
      const k=vignette*Math.min(1,2*(x*x+y*y));
      const mult=1-(k>0 ? .7*k : -.5*k), lift=Math.max(0,-.5*k);
      r=r*mult+lift; g=g*mult+lift; b=b*mult+lift;
    }

    out[o] = clamp01(r) * 255;
    out[o + 1] = clamp01(g) * 255;
    out[o + 2] = clamp01(b) * 255;
    out[o + 3] = src[o + 3] * (255/max);
  }

  // 11.5) LUT
  if (p.lut && p.lut.table && p.lut.size) {
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const c = applyLutPixel(p.lut, out[o] / 255, out[o + 1] / 255, out[o + 2] / 255);
      out[o] = c[0] * 255; out[o + 1] = c[1] * 255; out[o + 2] = c[2] * 255;
    }
  }

  // Composite curve first, then individual channels.
  if(master || rLut || gLut || bLut) {
    for(let o=0;o<out.length;o+=4){
      out[o]=255*lookupCurve(rLut,lookupCurve(master,out[o]/255));
      out[o+1]=255*lookupCurve(gLut,lookupCurve(master,out[o+1]/255));
      out[o+2]=255*lookupCurve(bLut,lookupCurve(master,out[o+2]/255));
    }
  }

  // 11.6) 蒙版：对选区内做额外调整（曝光/对比/饱和/色温）
  if (Array.isArray(p.masks) && p.masks.length) {
    for (const item of p.masks) {
      const mask=item.type==="brush" && !item.alpha ? {...item,alpha:buildBrushAlpha(item)} : item;
      const mp = mask.params || {};
      const mExp = Number(mp.exposure || 0);
      const mCon = Number(mp.contrast || 0) / 100;
      const mSat = Number(mp.saturation || 0) / 100;
      const mTemp = Number(mp.temp || 0) / 100;
      const tintLocal=(mp.tint||0)/100, shadowsLocal=(mp.shadows||0)/100, highsLocal=(mp.highlights||0)/100;
      if (!mExp && !mCon && !mSat && !mTemp && !tintLocal && !shadowsLocal && !highsLocal) continue;

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const o = (y * w + x) * 4;
          const px=mask.type==='smart' ? [src[o]*255/max,src[o+1]*255/max,src[o+2]*255/max] :
            [out[o],out[o+1],out[o+2]];
          const wt = maskWeight(mask, x, y+top, w, fullHeight, px);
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
          if (shadowsLocal || highsLocal) {
            const l=clamp01(.299*nr+.587*ng+.114*nb);
            const lift=1.6*l*(1-l)*(shadowsLocal*(1-l)+highsLocal*l);
            nr+=lift; ng+=lift; nb+=lift;
          }
          if(tintLocal){ nr*=1+.1*tintLocal; ng*=1-.18*tintLocal; }
          if (mTemp) { nr *= 1 + mTemp * .25; nb *= 1 - mTemp * .22; }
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
  const denoise=clamp01((p.denoise||0)/100);
  if (clarity !== 0 || sharpness !== 0 || denoise) {
    const amount = clarity * 0.6 + sharpness * 0.8;
    const blurred = boxBlur(out, w, h, 2);
    for (let i = 0; i < out.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const detail=out[i+c]-blurred[i+c];
        out[i+c]=255*clamp01((out[i+c]+detail*(amount-denoise/(1+detail*detail/400)))/255);
      }
    }
  }

  // Match finish_detail's chroma and luminance residuals on padded strips.
  const noise=clamp01((p.chromaNR||0)/100), edge=clamp01((p.edgeBoost||0)/100);
  const lens=clamp01((p.lensLight||0)/100), fade=clamp01((p.fadeFilm||0)/100);
  if(noise || edge || lens || fade){
    const avg=noise||edge ? boxBlur(out,w,h,1) : null;
    for(let y=0;y<h;y++){
      const v=(y+top+.5)*2/fullHeight-1;
      for(let x=0;x<w;x++){
        const i=(y*w+x)*4, u=(x+.5)*2/w-1;
        let dy=0, smooth=0, boost=0;
        if(avg){
          const dr=(out[i]-avg[i])/255, dg=(out[i+1]-avg[i+1])/255, db=(out[i+2]-avg[i+2])/255;
          dy=.299*dr+.587*dg+.114*db;
          const chroma=Math.max(Math.abs(dr-dy),Math.abs(dg-dy),Math.abs(db-dy));
          smooth=noise/(1+64*chroma*chroma);
          boost=edge*dy*clamp01((Math.abs(dy)-.008)*40)/(1+100*dy*dy);
        }
        const gain=lens*((u*u+v*v)*.5)**2;
        for(let c=i;c<i+3;c++){
          let value=out[c]/255+boost;
          if(smooth) value-=smooth*((out[c]-avg[c])/255-dy);
          value+=gain*value*(1-value);
          out[c]=255*clamp01(value*(1-.26*fade)+.18*fade);
        }
      }
    }
  }

  // 13) 颗粒
  if (grain > 0.001) {
    for (let i = 0; i < out.length; i += 4) {
      let seed=Math.imul((i/4+top*w)^0x1234567,0x45d9f3b);
      seed=Math.imul(seed^(seed>>>16),0x45d9f3b);
      const nz = ((seed>>>0)/4294967296 - .5)*grain*26;
      out[i] += nz; out[i + 1] += nz; out[i + 2] += nz;
    }
  }

  if(p.referenceLook && p.referenceLook.strength){
    const {curves,strength}=p.referenceLook;
    for(let i=0;i<out.length;i+=4){
      for(let c=0;c<3;c++){
        const v=clamp01(out[i+c]/255);
        out[i+c]=255*(v+(lookupCurve(curves[c],v)-v)*strength/100);
      }
    }
  }
  if(options.high){
    const result=new Uint16Array(out.length);
    for(let i=0;i<out.length;i++) result[i]=Math.round(clamp01(out[i]/255)*65535);
    return result;
  }
  return new Uint8ClampedArray(out);
}

function boxBlur(data, w, h, radius) {
  const tmp = new data.constructor(data);
  const out = new data.constructor(data);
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
// Shared by the desktop webview, browser and both native mobile shells.
const PhotoCoach = (() => {
  const clamp = (x, a, b) => Math.max(a, Math.min(b,x));
  function inspect(data,w,h) {
    let sum=0, squares=0, warm=0, green=0, blue=0, dark=0, light=0, sat=0, weight=0;
    const thirds=[0,0,0];
    for(let i=0;i<w*h;i++){
      const r=data[4*i], g=data[4*i+1], b=data[4*i+2];
      const y=.2126*r+.7152*g+.0722*b;
      sum+=y; squares+=y*y; dark+=y<42; light+=y>224;
      sat+=Math.max(r,g,b)-Math.min(r,g,b);
      warm+=r-b; green+=g>r+10 && g>b+12;
      blue+=i<w*h*.5 && b>r+22 && b>g+4;
      if(i%w) {
        const edge=Math.abs(y-(.2126*data[4*i-4]+.7152*data[4*i-3]+.0722*data[4*i-2]));
        thirds[Math.floor(i%w*3/w)]+=edge; weight+=edge;
      }
    }
    const n=w*h, avg=sum/n, contrast=Math.sqrt(Math.max(0,squares/n-avg*avg));
    const scene = avg<64 ? '低光' : dark/n>.18 && light/n>.12 ? '大光比' :
      green/n>.24 ? '绿植较多' : blue/n>.14 ? '上方偏蓝' : warm/n>32 ? '暖调' : '日常';
    const side=weight/n>2 && Math.max(...thirds)>weight*.52 ?
      ['左侧细节集中','中间细节集中','右侧细节集中'][thirds.indexOf(Math.max(...thirds))] : '';
    return {scene,side, brightness:Math.round(avg), contrast:Math.round(contrast),
      shadows:Math.round(dark/n*100), highlights:Math.round(light/n*100),
      color:Math.round(sat/n), warmth:Math.round(warm/n)};
  }
  function styles(s){
    const base={exposure:clamp((121-s.brightness)/210,-.42,.45),
      highlights:-Math.min(48,6+s.highlights*1.3), shadows:Math.min(42,5+s.shadows*.75),
      contrast:clamp((51-s.contrast)*.45,-10,16),vibrance:clamp((64-s.color)*.25,0,16)};
    return {'自然':base,'通透':{...base,clarity:14,dehaze:12,contrast:base.contrast+7},
      '暖光':{...base,temp:14,saturation:5,highlights:base.highlights-9},
      '电影':{...base,temp:-6,contrast:base.contrast+14,saturation:-16,vignette:18}};
  }
  function recommend(s){
    const base=styles(s)['自然'];
    const [title,extra]=({
      '低光':['夜景保色',{chromaNR:38,edgeBoost:10,shadows:25,contrast:4}],
      '大光比':['平衡明暗',{highlights:-42,shadows:31,contrast:-6}],
      '绿植较多':['林间层次',{vibrance:9,highlights:-18,edgeBoost:18,temp:3}],
      '上方偏蓝':['晴空通透',{dehaze:9,highlights:-22,edgeBoost:14}],
      '暖调':['柔和暖光',{highlights:-21,saturation:-5,fadeFilm:9}]
    })[s.scene] || ['自然还原',{edgeBoost:12}];
    return {title,params:{...base,...extra}};
  }
  const labels={exposure:'曝光',contrast:'对比',highlights:'高光',shadows:'阴影',vibrance:'自然饱和',
    saturation:'饱和',temp:'色温',tint:'色调',chromaNR:'彩噪抑制',edgeBoost:'边缘锐化',
    lensLight:'暗角补偿',fadeFilm:'胶片褪色',dehaze:'去雾',clarity:'清晰度',vignette:'暗角'};
  function describe(params){
    return Object.entries(params).filter(([,v])=>v).map(([k,v])=>
      (labels[k]||k)+' '+(v>0?'+':'')+Number(v.toFixed(k==='exposure'?3:1))).join(' · ');
  }
  function local(text,s,last){
    const p={};
    let zone=/天空/.test(text)?'sky':/下半|地面|前景/.test(text)?'lower':/主体|中间|中心/.test(text)?'center':
      /^(再|继续|还是|稍微)/.test(text) && !/整体|全图/.test(text) ? last || '' : '';
    const plans=styles(s);
    if(/自动|优化|自然/.test(text)) Object.assign(p,plans['自然']);
    if(/通透|去灰|清晰/.test(text)) Object.assign(p,plans['通透']);
    if(/电影/.test(text)) Object.assign(p,plans['电影']);
    if(/日系/.test(text)) Object.assign(p,{exposure:.2,contrast:-12,temp:5,saturation:-8});
    if(/黑白/.test(text)) p.saturation=-200;
    if(/太暗|提亮|亮一点|亮些|再亮|加亮/.test(text)) p.exposure=.24;
    if(/太亮|太白|压暗|暗一点|暗些|再暗|降低曝光/.test(text)) p.exposure=-.24;
    if(/冷|蓝|太黄/.test(text)) p.temp=-14;
    if(/暖|黄昏|太冷/.test(text)) p.temp=14;
    if(/鲜艳|浓郁|饱和度高/.test(text)) p.saturation=14;
    if(/太艳|淡一点|降饱和|降低饱和/.test(text)) p.saturation=-14;
    if(/对比/.test(text)) p.contrast=/低|柔|小/.test(text)?-12:12;
    if(/高光/.test(text)) p.highlights=/提|加/.test(text)?16:-22;
    if(/阴影|暗部/.test(text)) p.shadows=/压|降/.test(text)?-18:20;
    if(/推荐|智能优化/.test(text)) Object.assign(p,recommend(s).params);
    if(!zone){
      if(/彩噪|降噪|噪点/.test(text)) p.chromaNR=32;
      if(/边缘|锐化/.test(text)) p.edgeBoost=22;
      if(/补偿暗角|暗角补偿|提亮四角/.test(text)){p.lensLight=40;delete p.exposure;}
      if(/褪色/.test(text)) p.fadeFilm=18;
    }
    for(const [key,label] of Object.entries(labels)){
      const match=text.match(new RegExp('(?:降低|减少|压低|减)?'+label+'(?:增加|提高|降低|减少|加|减)? *([+-]?[0-9]+(?:[.][0-9]+)?)'));
      if(match && (key!=='saturation'||!text.includes('自然饱和'))){
        p[key]=/降低|减少|压低|减/.test(match[0])?-Math.abs(Number(match[1])):Number(match[1]);
      }
    }
    const factor=/稍微|一点|微微/.test(text) ? .65 : /大幅|明显/.test(text)?1.5:1;
    for(const k in p) p[k]*=factor;
    return {params:p,zone,reason:'本地调整'};
  }
  const fields='exposure contrast highlights shadows whites blacks temp tint vibrance saturation clarity dehaze vignette grain sharpness denoise chromaNR edgeBoost lensLight fadeFilm split_teal split_magenta split_orange'.split(' ');
  for(const color of ['red','orange','yellow','green','aqua','blue','purple','magenta']){
    for(const channel of ['hue','sat','lum']) fields.push(color+'_'+channel);
  }
  function clean(raw,zone){
    const p={};
    for(const k of fields){
      if(!raw || !Number.isFinite(raw[k])) continue;
      if(zone && !['exposure','contrast','saturation','temp','tint','highlights','shadows'].includes(k)) continue;
      const m=k==='exposure'?1:100;
      p[k]=clamp(raw[k],-2*m,2*m);
    }
    return p;
  }
  function blend(base,delta,amount){
    const out={};
    for(const [k,v] of Object.entries(delta)){
      const m=k==='exposure'?1:100;
      const min=['grain','sharpness','denoise','chromaNR','edgeBoost','lensLight','fadeFilm','split_teal','split_magenta','split_orange'].includes(k)?0:-m;
      const start=base[k]||0, end=clamp(start+v,min,m);
      out[k]=amount===0 ? start : +((start+(end-start)*amount/100).toFixed(m===1?3:1));
    }
    return out;
  }
  const instruction='你是摄影调色师。根据原图统计、当前参数与对话继续修图。仅返回 JSON {"params":{},"zone":"","reason":"简短说明"}。params 只写本轮增减量，正数增加，负数减少。exposure 在 -1 到 1，其余 -100 到 100。可用字段 '+fields.join(', ')+ '。全局 zone 为空字符串；天空 sky、下半部分 lower、中心 center。局部仅用 exposure contrast saturation temp tint highlights shadows。多个区域时返回全局 params 和 masks 数组，masks 中每项为 {"zone":"sky","params":{}}。未附图时不可假称看到物体。';
  function normalize(result) {
    const zones=['sky','lower','center'];
    const delta={}, masks=[];
    function collect(item) {
      if(!item || (item.zone && !zones.includes(item.zone))) return;
      const patch=clean(item.params,item.zone);
      if(!Object.keys(patch).length) return;
      if(item.zone) masks.push({zone:item.zone,params:patch});
      else Object.assign(delta,patch);
    }
    collect(result);
    if(Array.isArray(result.masks)){
      for(const part of result.masks.slice(0,4)) if(part && zones.includes(part.zone)) collect(part);
    }
    return {delta,masks};
  }
  function offline(text,stats,previous) {
    const clauses=text.split(/[，,。；;、]|然后|同时/).map(t=>t.trim()).filter(Boolean);
    if(clauses.length<2 || !/天空|地面|下半|前景|中心|中间|主体/.test(text)) return local(text,stats,previous);
    const combined={params:{},masks:[],reason:'本地分区调整'};
    let last=previous;
    for(const clause of clauses.slice(0,5)){
      const part=local(clause,stats,last);
      if(part.zone) combined.masks.push(part);
      else Object.assign(combined.params,part.params);
      last=part.zone;
    }
    return combined;
  }
  function create(io){
    let stats=null, thumbnail='', turns=[], amount=100, edit=null, serial=0, draft='', busy=false, note='', panel=null;
    const slots={};
    const favorite=io.favorite || (async(op,params)=>{
      const key='yingye.favorite.v1';
      if(op==='write')localStorage.setItem(key,JSON.stringify(params));
      if(op==='delete')localStorage.removeItem(key);
      return JSON.parse(localStorage.getItem(key)||'null');
    });
    async function memory(op){
      if(busy || !stats)return;
      const task=++serial, state=io.state(), base=io.capture();
      busy=true;sync();
      try{
        const stored=await favorite(op,op==='write'?clean(base.params):null);
        if(task!==serial)return;
        if(op==='read'){
          const values=blend({},clean(stored),100);
          if(!Object.keys(values).length)throw Error('还没有收藏风格');
          if(state!==io.state())throw Error('照片参数已改变，请重试');
          const delta={};
          for(const [k,v] of Object.entries(values))delta[k]=v-(base.params[k]||0);
          amount=100;edit={base,delta,expected:state};update(true);
          note='已套用收藏风格，可调整强度';
        }else note=op==='write'?'已记住当前全局调色':'已删除收藏风格';
      }catch(e){if(task===serial)note=e.message==='还没有收藏风格'||e.message==='照片参数已改变，请重试'?e.message:'本机风格存储不可用';}
      finally{if(task===serial){busy=false;sync();}}
    }
    const el=k=>panel && panel.querySelector('[data-coach="'+k+'"]');
    function sync(){
      if(!panel) return;
      el('summary').textContent=stats ? '原图 · '+[stats.scene,stats.brightness<94?'偏暗':stats.brightness>162?'偏亮':'亮度适中',
        '暗部 '+stats.shadows+'%', '高光 '+stats.highlights+'%',stats.side].filter(Boolean).join(' · ') : '导入照片后自动分析';
      el('note').textContent=note;
      el('suggest').textContent=stats?'推荐 · '+recommend(stats).title:'场景推荐';
      el('changes').textContent=edit ? [
        describe(edit.actual||{}),
        ...(edit.masks||[]).map(m=>({sky:'天空',lower:'下半部',center:'中心'}[m.zone])+' '+describe(blend({},m.params,amount)))
      ].filter(Boolean).join(' / ') : '';
      for(const key of ['suggest','saveA','saveB','write','read','delete'])el(key).disabled=busy||!stats;
      for(const id of ['A','B'])el(id).disabled=busy||!slots[id];
      el('turns').textContent=turns.slice(-3).map(t=>t.text+' → '+t.reason).join('\n');
      el('range').value=amount;
      el('amount').textContent=amount+'%';
      el('range').disabled=!edit || busy;
      panel.querySelectorAll('button[data-style]').forEach(b=>{
        b.disabled=!stats || busy;
        b.setAttribute('aria-pressed',String(!!edit && edit.style===b.dataset.style));
      });
      el('vision').disabled=el('send').disabled=busy || !stats;
    }
    function reset(){
      serial++; busy=false; edit=null; turns=[]; amount=100; draft=''; note='';
      if(panel){el('input').value='';el('consent').hidden=true;}
      sync();
    }
    function photo(source){
      delete slots.A;delete slots.B;
      stats=null; thumbnail=''; reset();
      if(!source) return;
      const cv=document.createElement('canvas');
      const scale=Math.min(1,512/Math.max(source.width,source.height));
      cv.width=Math.max(1,Math.round(source.width*scale)); cv.height=Math.max(1,Math.round(source.height*scale));
      const ctx=cv.getContext('2d');
      ctx.drawImage(source,0,0,cv.width,cv.height);
      thumbnail=cv.toDataURL('image/jpeg',.76);
      const small=document.createElement('canvas');
      small.width=Math.min(128,cv.width); small.height=Math.min(128,cv.height);
      const c=small.getContext('2d');
      c.drawImage(cv,0,0,small.width,small.height);
      stats=inspect(c.getImageData(0,0,small.width,small.height).data,small.width,small.height);
      sync();
    }
    function update(commit){
      if(!edit) return;
      if(edit.expected!==io.state()){
        edit=null; note='参数已改变，请重新选择方案'; sync(); return;
      }
      const layers=(edit.masks||[]).map(m=>({zone:m.zone,params:blend({},m.params,amount)}));
      const next=blend(edit.base.params,edit.delta,amount);
      edit.actual={};
      for(const [key,value] of Object.entries(next))edit.actual[key]=value-(edit.base.params[key]||0);
      io.apply(edit.base,next,layers,amount,commit);
      edit.expected=io.state();
      if(edit.turn) edit.turn.strength=amount;
      sync();
    }
    function select(style){
      if(!stats || busy) return;
      const reuse=edit && edit.style && edit.expected===io.state();
      const base=reuse?edit.base:io.capture();
      if(reuse) io.restore(base);
      if(!reuse) amount=100;
      edit={base,style,delta:style==='推荐'?recommend(stats).params:styles(stats)[style],zone:'',expected:io.state()};
      note='本地方案 · '+style+'，切换方案不会叠加';
      update(true);
    }
    async function run(vision,approved){
      if(!stats || busy) return;
      const text=draft.trim() || '自动优化';
      const job=++serial, state=io.state();
      busy=true; note='正在分析…'; sync();
      try{
        const cfg=await io.settings();
        if(job!==serial) return;
        const remote=cfg.mode==='api';
        if(!vision && remote && el('send').textContent!=='联网文字'){
          el('send').textContent='联网文字';
          throw Error('已切换为联网文字，请确认后再次点击');
        }
        if(vision && !remote) throw Error('请先在 AI 设置中接入支持图片的模型');
        const endpoint=JSON.stringify([cfg.base_url,cfg.model]);
        if(vision && approved!==endpoint){
          el('consent').hidden=false;
          el('details').textContent='本次向 '+cfg.base_url+'（'+cfg.model+'）发送最长边 512 像素的 JPEG、统计、参数和最近对话。画面可能含人脸或文字。';
          el('yes').onclick=()=>{el('consent').hidden=true;run(true,endpoint);};
          el('consent').scrollIntoView({block:'nearest'});
          note='请确认本次看图请求'; return;
        }
        el('consent').hidden=true;
        const base=io.capture(), previous=turns[turns.length-1];
        let result;
        if(remote){
          const context={original:stats,current:clean(base.params),regions:base.masks.filter(m=>m.type!=='all').slice(-5).map(m=>({type:m.type,params:clean(m.params,true)})),recent:turns.filter(t=>t.endpoint===endpoint)
            .slice(-4).map(({text,reason,zone,strength})=>({text,reason,zone,strength})),request:text};
          const msg=JSON.stringify(context);
          const content=vision?[{type:'text',text:msg},{type:'image_url',image_url:{url:thumbnail}}]:msg;
          const raw=await io.ask(cfg,[{role:'system',content:instruction},{role:'user',content}]);
          const match=String(raw).match(/\{[\s\S]*\}/);
          if(!match) throw Error('模型没有返回调色参数');
          result=JSON.parse(match[0]);
        } else {
          result=offline(text,stats,previous && previous.zone);
          if(io.fallback && !result.masks && !Object.keys(result.params).length) result=await io.fallback(text);
        }
        if(job!==serial) return;
        if(state!==io.state()) throw Error('参数已更改，已忽略旧结果');
        const {delta,masks}=normalize(result);
        if(base.masks.filter(m=>m.type!=='all').length+masks.length>8)throw Error('最多可用 8 个蒙版，请先移除不用的蒙版');
        const zone=masks.length ? masks[masks.length-1].zone : '';
        if(!Object.keys(delta).length && !masks.length) throw Error('没有可用调整，请试试“再暖一点”或“压暗天空”');
        const reason=String(result.reason || '已调整').slice(0,120);
        const turn={text:text.slice(0,180),reason,zone,endpoint:remote?endpoint:null,strength:100};
        edit={base,delta,masks,expected:state,turn}; amount=100;
        turns.push(turn); turns=turns.slice(-6);
        note=(vision?'联网看图':remote?'联网文字':'离线')+' · '+(masks.length?masks.map(m=>({sky:'天空',lower:'下半部',center:'中心'}[m.zone])).join('、'):'全图');
        if(draft.trim()===text){draft='';el('input').value='';}
        update(true);
      }catch(e){
        if(job===serial) note='未应用 · '+(e instanceof SyntaxError?'模型响应格式不兼容':e.message);
      }finally{
        if(job===serial){busy=false;sync();}
      }
    }
    function labelMode(){
      const send=el('send');
      io.settings().then(cfg=>{send.textContent=cfg.mode==='api'?'联网文字':'离线调整';}).catch(()=>{send.textContent='按设置调整';});
    }
    function modeChanged(){
      serial++; busy=false;
      if(panel) {
        el('consent').hidden=true;
        labelMode();
      }
      sync();
    }
    function mount(root){
      panel=root;
      root.innerHTML='<div data-coach="summary"></div><div class="yy-options"></div>'+
        '<div class="yy-options"><button data-coach="suggest"></button></div>'+
        '<div data-coach="changes"></div>'+
        '<label class="yy-amount">本次强度 <input data-coach="range" type="range" min="0" max="100" step="1"><span data-coach="amount"></span></label>'+
        '<div data-coach="turns"></div><textarea data-coach="input" rows="2" maxlength="500" placeholder="例如：天空再蓝一点，或留空自动优化"></textarea>'+
        '<div class="yy-options"><button data-coach="send">按设置调整</button><button data-coach="vision">联网看图…</button><button data-coach="clear">清对话</button></div>'+
        '<div data-coach="consent" hidden><div data-coach="details"></div><button data-coach="yes">仅发送这一次</button> <button data-coach="no">取消</button></div>'+
        '<div data-coach="note" role="status"></div><div>方案在本机计算。联网文字发送指令、统计、参数和最近对话，不含照片。</div>'+
        '<details><summary>方案对比与风格收藏</summary>'+
        '<div class="yy-options"><button data-coach="saveA">存为 A</button><button data-coach="saveB">存为 B</button><button data-coach="A">看 A</button><button data-coach="B">看 B</button></div>'+
        'A/B 仅本图有效，切换会应用方案。手机沿用当前 LUT。'+
        '<div class="yy-options"><button data-coach="write">记住风格</button><button data-coach="read">套用风格</button><button data-coach="delete">删除收藏</button></div>'+
        '仅收藏一套全局滑杆参数，再次保存会覆盖。不含照片、蒙版、曲线和 LUT。</details>';
      root.className='yy-coach';
      if(!document.getElementById('yy-coach-css')){
        const css=document.createElement('style');css.id='yy-coach-css';
        css.textContent='.yy-coach{font:12px/1.55 system-ui;color:#b7bdc6;overflow-wrap:anywhere}.yy-coach .yy-options,.yy-coach .yy-amount{display:flex;align-items:center;gap:4px;margin:8px 0;flex-wrap:wrap}.yy-coach button{flex:1;background:#30343b;border:1px solid #474e58;border-radius:7px;padding:8px 2px;font-size:12px;color:#eee;cursor:pointer;white-space:nowrap}.yy-coach button[aria-pressed=true],.yy-coach [data-coach=send]{background:#efc25c;color:#161616;border-color:transparent}.yy-coach button:disabled{opacity:.55}.yy-coach input{flex:1;min-width:0;width:0;accent-color:#efc25c}.yy-coach textarea{box-sizing:border-box;width:100%;background:#141619;border:1px solid #40464d;color:#eee;border-radius:6px;padding:7px;font:13px/1.4 system-ui}.yy-coach [data-coach=turns]{white-space:pre-line;max-height:90px;overflow:auto;margin-bottom:5px}.yy-coach [data-coach=note]{color:#efc25c}.yy-coach [data-coach=consent]{background:#292923;padding:8px}';
        document.head.appendChild(css);
      }
      for(const style of ['自然','通透','暖光','电影']){
        const b=document.createElement('button');b.dataset.style=style;b.textContent=style;
        b.onclick=()=>select(style);root.querySelector('.yy-options').appendChild(b);
      }
      labelMode();
      el('input').value=draft; el('input').oninput=e=>{draft=e.target.value;};
      el('range').oninput=e=>{amount=Number(e.target.value);update(false);};
      el('range').onchange=()=>update(true);
      el('send').onclick=()=>run(false);el('vision').onclick=()=>run(true);
      el('suggest').onclick=()=>select('推荐');
      for(const id of ['A','B']){
        el('save'+id).onclick=()=>{slots[id]=io.state();note='已保存方案 '+id;sync();};
        el(id).onclick=()=>{if(slots[id]){io.recall(slots[id]);note='已应用方案 '+id;sync();}};
      }
      for(const op of ['write','read','delete'])el(op).onclick=()=>memory(op);
      el('clear').onclick=reset;
      el('no').onclick=()=>{el('consent').hidden=true;note='已取消，未发送图片';sync();};
      sync();
    }
    return {photo,mount,reset,modeChanged};
  }
  return {inspect,recommend,offline,normalize,styles,clean,blend,create};
})();
// Shared tools for both WebViews and the local desktop UI.
const Studio = (() => {
  function sample(source) {
    const cv=document.createElement('canvas'), w=source.naturalWidth||source.width, h=source.naturalHeight||source.height;
    const s=Math.min(1,480/Math.max(w,h));
    cv.width=Math.max(1,Math.round(w*s));cv.height=Math.max(1,Math.round(h*s));
    const ctx=cv.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(source,0,0,cv.width,cv.height);
    return ctx.getImageData(0,0,cv.width,cv.height);
  }
  function measure(image){
    const bins=Array.from({length:4},()=>new Uint32Array(256)), a=image.data;
    let count=0, black=0, white=0;
    for(let i=0;i<a.length;i+=4){
      if(a[i+3]===0) continue;
      const r=a[i],g=a[i+1],b=a[i+2],y=Math.round(.2126*r+.7152*g+.0722*b);
      bins[0][r]++;bins[1][g]++;bins[2][b]++;bins[3][y]++;
      count++;black+=y<=2;white+=y>=253;
    }
    return {bins,count,black,white};
  }
  function quantile(stats,c,q){
    let total=0;
    for(let v=0;v<256;v++){
      total+=stats.bins[c][v];
      if(total>=stats.count*q) return v;
    }
    return 255;
  }
  function transfer(a,b){
    if(!a.count || !b.count) throw Error('照片没有可见像素');
    // Regularized quantile mapping; keep endpoints and limit extreme casts.
    return [0,1,2].map(c=>{
      const knots=[[0,0]];
      for(let i=1;i<20;i++){
        const x=quantile(a,c,i/20), y=quantile(b,c,i/20);
        const luma=quantile(b,3,i/20)-quantile(a,3,i/20);
        const shift=Math.max(-68,Math.min(68,(y-x)-.55*luma));
        const last=knots[knots.length-1];
        if(x>last[0]+2 && x<253) knots.push([x,Math.max(last[1],Math.min(255,x+shift))]);
      }
      knots.push([255,255]);
      return Array.from({length:256},(_,i)=>{
        const j=knots.findIndex(p=>p[0]>=i);
        if(j<1)return 0;
        const [x,y]=knots[j-1], [u,v]=knots[j];
        return +( (y+(v-y)*(i-x)/(u-x))/255 ).toFixed(7);
      });
    });
  }
  function mask(kind,stats){
    const lo=quantile(stats,3,.28)/255,hi=quantile(stats,3,.74)/255;
    const definitions={
      shadows:['提亮暗部',{exposure:.32},Math.min(.52,Math.max(.1,lo))],
      lights:['压低亮部',{exposure:-.28},Math.max(.48,Math.min(.92,hi))],
      foliage:['增强绿植',{saturation:18,contrast:6},0],
      sky:['加深蓝天',{temp:-10,exposure:-.14,saturation:10},0]
    };
    const [name,params,cut]=definitions[kind];
    return {name,type:kind==='sky'?'sky':'smart',geo:{kind,cut},params,invert:false,brushOn:false};
  }
  function draw(canvas,stats,mode){
    const ctx=canvas.getContext('2d'), h=canvas.height, w=canvas.width;
    ctx.fillStyle='#101419';ctx.fillRect(0,0,w,h);
    ctx.strokeStyle='#29313b';ctx.lineWidth=1;
    for(let x=1;x<4;x++){ctx.beginPath();ctx.moveTo(w*x/4,0);ctx.lineTo(w*x/4,h);ctx.stroke();}
    if(!stats)return;
    const channels=mode==='rgb'?[0,1,2]:[3];
    let peak=1;
    for(const c of channels) for(const v of stats.bins[c]) peak=Math.max(peak,v);
    ctx.globalCompositeOperation='lighter';
    for(const c of channels){
      ctx.fillStyle=['#ed5154a8','#49c28799','#528affe0','#dde6eecc'][c];
      for(let x=0;x<256;x++){
        const y=(h-5)*Math.sqrt(stats.bins[c][x]/peak);
        ctx.fillRect(w*x/256,h, w/256,-y);
      }
    }
    ctx.globalCompositeOperation='source-over';
  }

  let database;
  async function localDraft(key,op,value){
    if(!database) database=await new Promise((resolve,reject)=>{
      const request=indexedDB.open('yingye-edits',1);
      request.onupgradeneeded=()=>request.result.createObjectStore('photos');
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
    return new Promise((resolve,reject)=>{
      const tx=database.transaction('photos',op==='read'?'readonly':'readwrite');
      const store=tx.objectStore('photos');
      const request=op==='read'?store.get(key):op==='delete'?store.delete(key):store.put(value,key);
      tx.oncomplete=()=>resolve(request.result);
      tx.onabort=()=>reject(tx.error);
    });
  }
  async function identity(file){
    const bytes=new Uint8Array(await new Blob([file.slice(0,32768),file.slice(-32768)]).arrayBuffer());
    let fingerprint=2166136261;
    for(const byte of bytes) fingerprint=Math.imul(fingerprint^byte,16777619);
    return file.size+'-'+(fingerprint>>>0)+'-'+file.name;
  }

  // Stored ZIP, with UTF-8 names. Photos are already compressed.
  const crcTable=Uint32Array.from({length:256},(_,i)=>{
    for(let j=0;j<8;j++)i=(i>>>1)^((i&1)?0xedb88320:0);
    return i>>>0;
  });
  function archive(){
    const files=[],catalog=[];
    let offset=0;
    return {
      async add(filename,blob){
        if(offset+blob.size>=0xff000000) throw Error('压缩包接近 4 GB，请分批导出');
        let crc=-1;
        const reader=blob.stream().getReader();
        while(true){
          const {done,value}=await reader.read();if(done)break;
          for(const n of value)crc=(crc>>>8)^crcTable[(crc^n)&255];
        }
        const name=new TextEncoder().encode(filename), head=new Uint8Array(30+name.length), v=new DataView(head.buffer);
        v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,2048,true);
        v.setUint16(12,33,true);v.setUint32(14,(crc^-1)>>>0,true);
        v.setUint32(18,blob.size,true);v.setUint32(22,blob.size,true);v.setUint16(26,name.length,true);head.set(name,30);
        const dir=new Uint8Array(46+name.length),d=new DataView(dir.buffer);
        d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true);dir.set(head.subarray(4,30),6);
        d.setUint32(42,offset,true);dir.set(name,46);catalog.push(dir);
        files.push(head,blob);offset+=head.length+blob.size;
      },
      finish(){
        const end=new Uint8Array(22),v=new DataView(end.buffer);
        v.setUint32(0,0x06054b50,true);v.setUint16(8,catalog.length,true);v.setUint16(10,catalog.length,true);
        v.setUint32(12,catalog.reduce((sum,f)=>sum+f.length,0),true);v.setUint32(16,offset,true);
        return new Blob([...files,...catalog,end],{type:'application/zip'});
      }
    };
  }
  function create(io){
    const root=document.createElement('section');
    root.id='yyStudio';root.hidden=true;
    root.innerHTML=[
      '<div class="yyHead"><strong>工作台</strong><span id="yySaved"></span><button id="yyClose" aria-label="关闭工作台">×</button></div>',
      '<div class="yyScope"><div class="yyLine"><b>效果直方图</b><button id="yyMode">RGB ⇄ 亮度</button></div>',
      '<canvas id="yyGraph" width="512" height="132"></canvas><div class="yyLine"><span id="yyBlack">暗部</span><span id="yyWhite">亮部</span></div></div>',
      '<nav><button data-tab="look">参考图</button><button data-tab="zone">智能蒙版</button><button data-tab="batch">批量</button><button data-tab="draft">工程</button></nav>',
      '<div data-pane="look"><div class="yyLine"><b>匹配色调</b><button id="yyRemove">移除匹配</button></div>',
      '<input hidden id="yyRef" type="file" accept="image/jpeg,image/png,image/webp"><button class="yyMain" id="yyChoose">＋ 选择参考照片</button>',
      '<div id="yySwatches" aria-label="映射后的灰阶色调"></div>',
      '<label class="yyLine">匹配强度<input type="range" id="yyAmount" min="0" max="100"><output id="yyValue"></output></label>',
      '<p>在本机分析参考图的明暗与色彩分布，保留当前手动调整。支持 JPG、PNG 和 WebP。</p></div>',
      '<div data-pane="zone"><b>按原图选区</b><div class="yyGrid"><button data-kind="shadows">提亮暗部</button><button data-kind="lights">压低亮部</button><button data-kind="sky">加深蓝天</button><button data-kind="foliage">增强绿植</button></div>',
      '<p>根据亮度、颜色和位置估算选区。添加后可在「蒙版」中微调或删除，最多 8 层。</p></div>',
      '<div data-pane="batch"><b>同步当前效果</b><input id="yyFiles" type="file" multiple hidden><button class="yyMain" id="yyPick">＋ 选择多张照片</button>',
      '<div class="yyLine"><select id="yyFormat" aria-label="批量输出格式"><option value="jpeg">JPEG · 95%</option><option value="png">PNG · 8 位</option><option value="png16">PNG · 16 位</option></select><button id="yyRun">开始导出</button></div>',
      '<label><input type="checkbox" id="yyMasks"> 同步蒙版位置与参数</label><p id="yyWhere"></p><progress hidden id="yyProgress"></progress><div id="yyErrors"></div></div>',
      '<div data-pane="draft"><b>本机工程</b><p>编辑会自动保存到本机。重新导入同一原图即可恢复。只保存调色设置、曲线、蒙版和风格数据，不包含原照片、参考照片或 AI 密钥。</p>',
      '<div class="yyGrid"><button id="yySave">立即保存</button><button id="yyClear">删除工程</button></div></div>',
      '<div role="status" id="yyNote"></div>'
    ].join('');
    const style=document.createElement('style');
    style.textContent=[
      '#yyStudio,#yyResume{box-sizing:border-box;position:fixed;z-index:78;color:#e9edf3;background:#191e26;border:1px solid #39424e;box-shadow:0 16px 54px #0008;font:13px/1.6 system-ui;letter-spacing:0}',
      '#yyStudio{right:14px;top:54px;width:352px;max-height:calc(100dvh - 74px);overflow:auto;padding:15px 17px 18px;border-radius:16px}',
      '#yyStudio [hidden],#yyStudio[hidden],#yyResume[hidden]{display:none!important}',
      '#yyStudio button,#yyStudio select,#yyResume button,.yyLaunch{font:inherit;color:#e1e6ec;background:#28313c;border:1px solid #394454;border-radius:8px;padding:7px 10px;cursor:pointer}',
      '#yyStudio button:hover,#yyResume button:hover{background:#374557}#yyStudio button:disabled{opacity:.45;cursor:default}',
      '#yyStudio .yyHead,#yyStudio .yyLine,#yyStudio nav,#yyResume{display:flex;align-items:center;justify-content:space-between;gap:7px}',
      '#yyStudio .yyHead strong{font-size:17px}#yyStudio #yySaved{font-size:11px;margin-left:auto;color:#89cbb2}',
      '#yyStudio #yyClose{font-size:21px;line-height:1;background:none;border:0}#yyStudio .yyScope{margin:10px 0;background:#101419;padding:7px 10px;border-radius:10px;color:#aab5c4;font-size:11px}',
      '#yyStudio canvas,#yyMini{display:block;width:100%;height:78px}#yyMini{height:60px;cursor:pointer}#yyStudio #yyMode{background:none;border:0;color:#a7bed2;padding:3px}',
      '#yyStudio nav{gap:2px;background:#11161c;padding:4px;margin-bottom:15px;border-radius:10px}#yyStudio nav button{flex:1;white-space:nowrap;font-size:12px;padding:7px 0;background:none;border:0;color:#a9b3c0}',
      '#yyStudio nav button.on,#yyStudio #yyRun,#yyResume #yyRestore,.yyLaunch{background:#efc16c;color:#191b20;border-color:transparent;font-weight:600}',
      '#yyStudio .yyGrid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}#yyStudio .yyMain{width:100%;padding:14px 5px;margin:12px 0;border:1px dashed #62768b;background:#202933;color:#f7d496}',
      '#yyStudio p,#yyErrors{font-size:12px;color:#a5b0bf;margin:10px 0 0;overflow-wrap:anywhere;white-space:pre-line}#yyStudio #yyRemove{font-size:11px;padding:4px 8px}#yyStudio input[type=range]{flex:1;min-width:50px;width:auto;accent-color:#efc16c}#yyStudio input[type=checkbox]{width:auto;accent-color:#efc16c}#yyStudio select{width:auto}#yyStudio label{display:block;margin-top:9px}#yyStudio output{min-width:38px;text-align:right}',
      '#yyNote{margin-top:9px;color:#f3c779;overflow-wrap:anywhere;font-size:12px}#yyStudio progress{width:100%;accent-color:#efc16c}',
      '#yyResume{top:60px;left:50%;transform:translateX(-50%);border-radius:12px;padding:10px;z-index:82;max-width:96vw;width:max-content}#yyResume button{white-space:nowrap}#yyResume span{font-size:12px}',
      '#mBar .yyLaunch{flex:1;border:0;background:none;color:#e8bf76;display:flex;align-items:center;flex-direction:column;justify-content:center;font-size:11px;gap:2px;padding:0}#mBar .yyLaunch span{font-size:17px;line-height:1}',
      '.top .yyLaunch{font-size:12px;padding:5px 12px}#yyStudio label input{vertical-align:middle}',
      '@media(max-width:900px){#yyStudio{top:auto;bottom:0;left:0;right:0;width:100%;border-radius:18px 18px 0 0;max-height:65vh;max-height:65dvh;padding:10px 16px calc(14px + env(safe-area-inset-bottom))}#yyStudio canvas{height:52px}#yyStudio .yyScope{margin:6px 0}#yyStudio button{min-height:34px}#yyStudio #yyMode{min-height:22px}#yyResume{top:calc(55px + env(safe-area-inset-top))}}'
    ].join('\n');
    const resume=document.createElement('div');resume.id='yyResume';resume.hidden=true;
    resume.innerHTML='<span>找到本机工程</span><button id="yyRestore">恢复</button><button id="yyFresh">从原图开始</button>';
    style.textContent += [
      ':root{--panel:#191e25;--line:#2a323d;--canvas:#0c0f13;--dim:#97a5b6;--accent:#d9ad60}',
      '.top .brand{font-size:17px;font-weight:700;letter-spacing:1px}.top .btn,.top .yyLaunch{border-radius:7px;padding:7px 12px}.top .btn.icon{padding:5px}.top .btn.primary{background:#e9b968;color:#16191e;border-color:transparent;font-weight:600}.top .btn:disabled{opacity:.48}',
      '.top .yyLaunch{background:#332e26;border-color:#645238;color:#f7ce85}.top .yyLaunch:hover,.top .yyLaunch[aria-expanded=true]{background:#efc16c;color:#171b20}',
      '.left .sec h3,.right .sec h3{background:#202631;font-size:12px;letter-spacing:.3px;color:#d7dee7;padding:10px 12px}.left .sec h3:hover,.right .sec h3:hover{background:#2b3341}',
      '.left select,.right select,.left .cbtn,.right .cbtn{border-color:#39424e;border-radius:6px;background:#11161c}.left .body,.right .body{padding:10px 12px 12px}.left #presets{display:grid;grid-template-columns:1fr 1fr;gap:5px}.left .preset{background:#262e38;padding:8px 5px;text-align:center;border-radius:6px}.left .preset:hover{background:#354150}.left .preset.on{color:#f8cf85;background:#423622}',
      '.right .s .val{color:#ebbf78}.right .s .name{color:#d1d9e3}body .frame.on{border-color:#eac079}body .frame{border-radius:6px}.canvas .hint,#stage #empty{color:#9eabbc;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:11px;font-size:12px;line-height:1.65;text-align:center}',
      '#yyStart{background:#efc16c;color:#191b20;border-radius:9px;padding:11px 22px;font:600 14px system-ui;border:none;cursor:pointer}.yyWelcome{font-size:22px;color:#eef0f5;font-weight:600}.yyMark{width:62px;height:56px;color:#edbf73}.yyFileOver{outline:2px dashed #e9ba6c;outline-offset:-12px}',
      '#mTop,#mBar{background:#151b22!important}#mTop .mImport{color:#f4ca83!important;background:#342c22!important;border-color:#725935!important}#mTop .mico{color:#d2dae3!important;background:#242c36!important;border-color:#343e4b!important}#mBar .mb{color:#a4afbd!important;font-size:11px!important}#mBar .mb.on{color:#efc16c!important}#mBar .mb .ic{font-size:18px!important}',
      '#mSheet{background:rgba(21,27,34,.97)!important}#mSheet .mbtn2:not(.primary){border-radius:8px}.yy-studio-open #mSheet{visibility:hidden}#yyStudio button:focus-visible,.yyLaunch:focus-visible{outline:2px solid #edc784;outline-offset:2px}',
      '#yySwatches{display:flex;height:8px;overflow:hidden;border-radius:6px;margin:4px 0}#yySwatches i{flex:1}',
      '@media(min-width:901px){body:has(.top){grid-template-columns:clamp(222px,18vw,284px) minmax(0,1fr) clamp(280px,22vw,334px);grid-template-rows:50px minmax(0,1fr) 86px}.yy-studio-open #canvasView{right:var(--yy-right,0px)!important}.yy-studio-open #stage{right:374px}.yy-studio-open .zoombar{right:calc(12px + var(--yy-right,0px))}#yyStudio{top:58px;max-height:calc(100vh - 74px)}.yy-studio-open .right{visibility:hidden}}',
      '@media(max-width:900px){.yy-studio-open #stage{bottom:var(--yy-sheet)!important}.yy-studio-open #canvasView{bottom:calc(var(--yy-sheet) - 58px)!important}#yyStudio{padding-bottom:calc(14px + max(env(safe-area-inset-bottom),var(--sai-bottom,0px)))}.yy-studio-open .zoombar{display:none}}'
    ].join('');
    document.head.append(style);document.body.append(root,resume);
    const get=id=>document.getElementById('yy'+id);
    let photo=null, current=null, mode='rgb', key=null, version=0, previous=null, base='', timer, queued=Promise.resolve();
    let files=[],busy=false,stop=false, ready=false, suspended=false;
    const note=msg=>get('Note').textContent=msg;
    const saved=msg=>get('Saved').textContent=msg;
    const draft=io.draft||localDraft;
    function refresh(){
      const ref=io.look();
      get('Amount').disabled=get('Remove').disabled=!ref;
      get('Amount').value=ref?ref.strength:65;
      get('Value').textContent=get('Amount').value+'%';
      get('Choose').textContent=ref?'更换参考照片':'＋ 选择参考照片';
      const swatches=get('Swatches');swatches.hidden=!ref;
      if(ref){
        swatches.replaceChildren();
        for(let i=10;i<=250;i+=20){
          const swatch=document.createElement('i');
          const rgb=ref.curves.map(c=>Math.round(i+(255*c[i]-i)*ref.strength/100));
          swatch.style.background='rgb('+rgb.join(',')+')';swatches.appendChild(swatch);
        }
      }
      get('Run').disabled=!busy && (!files.length || !photo);
      get('Choose').disabled=get('Pick').disabled=!photo || busy;
      root.querySelectorAll('[data-kind]').forEach(b=>b.disabled=!photo);
      get('Save').disabled=get('Clear').disabled=!ready || !key || !!previous;
    }
    function tab(name){
      root.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('on',b.dataset.tab===name));
      root.querySelectorAll('[data-pane]').forEach(p=>p.hidden=p.dataset.pane!==name);
      if(!busy) note(photo?'':'请先导入一张照片');
      refresh();
    }
    root.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>tab(b.dataset.tab));
    const start=get('Start');
    if(start) start.onclick=()=>document.getElementById('file').click();
    const stage=document.getElementById('canvas')||document.getElementById('stage');
    stage.addEventListener('dragover',e=>{e.preventDefault();stage.classList.add('yyFileOver');});
    stage.addEventListener('dragleave',()=>stage.classList.remove('yyFileOver'));
    stage.addEventListener('drop',e=>{
      e.preventDefault();stage.classList.remove('yyFileOver');
      const file=e.dataTransfer.files[0];
      if(file)io.drop(file);
    });
    function fit(){
      document.body.classList.toggle('yy-studio-open',!root.hidden);
      document.body.style.setProperty('--yy-sheet',root.offsetHeight+'px');
      document.body.style.setProperty('--yy-right',Math.max(0,stage.getBoundingClientRect().right-root.getBoundingClientRect().left+8)+'px');
      document.querySelectorAll('.yyLaunch').forEach(b=>b.setAttribute('aria-expanded',String(!root.hidden)));
      if(io.fit)io.fit();
    }
    if(typeof ResizeObserver!=='undefined') new ResizeObserver(fit).observe(root);
    window.addEventListener('resize',fit);
    function show(){
      root.hidden=!root.hidden;
      if(!root.hidden){refresh();plot();if(!photo)note('请先导入一张照片');}
      fit();
    }
    get('Close').onclick=show;
    document.addEventListener('keydown',e=>{if(e.key==='Escape' && !root.hidden)show();});
    document.querySelectorAll('.yyLaunch').forEach(b=>b.onclick=show);
    if(get('Mini')) get('Mini').onclick=show;
    function plot(){
      if(get('Mini'))draw(get('Mini'),current,mode);
      draw(get('Graph'),current,mode);
      if(!current || !current.count){get('Black').textContent='近黑';get('White').textContent='近白';return;}
      get('Black').textContent='近黑 '+(100*current.black/current.count).toFixed(1)+'%';
      get('White').textContent='近白 '+(100*current.white/current.count).toFixed(1)+'%';
    }
    function preview(source){
      current=measure(sample(source));plot();
      if(!root.hidden) refresh();
    }
    get('Mode').onclick=()=>{mode=mode==='rgb'?'luma':'rgb';get('Mode').textContent=mode==='rgb'?'RGB ⇄ 亮度':'亮度 ⇄ RGB';plot();};
    function save(force=false){
      clearTimeout(timer);
      if(!ready || !key || previous || (suspended && !force)) return;
      const state=io.snapshot(), target=key, seq=version;
      if(!force && state===base) return;
      base=state;saved('正在保存…');
      queued=queued.then(()=>draft(target,'write',{schema:1,time:Date.now(),state})).then(()=>{
        if(seq===version) saved('已保存到本机');
      }).catch(()=>{if(seq===version){base='';saved('保存失败');note('请检查本机存储空间和权限');}});
    }
    function changed(){
      if(!ready || previous || suspended)return;
      clearTimeout(timer);timer=setTimeout(()=>save(),400);
    }
    function leave(){
      delete get('Clear').dataset.confirm;get('Clear').textContent='删除工程';
      save();version++;key=null;ready=false;previous=null;suspended=false;
      photo=current=null;resume.hidden=true;plot();saved('');note('');refresh();
    }
    async function open(file,source,id){
      const seq=version;
      photo=measure(sample(source));current=photo;plot();refresh();note('');
      base=io.snapshot();
      try{
        const k=id || await identity(file);
        await queued;
        const found=await draft(k,'read');
        if(seq!==version)return;
        key=k;ready=true;
        if(found && found.schema===1 && found.state!==base){
          previous=found;resume.hidden=false;
          resume.querySelector('span').textContent='发现工程 · '+new Date(found.time).toLocaleDateString();
          saved('等待恢复');
        }else {saved(found?'已保存到本机':'自动保存已开启');changed();}
      }catch(_){if(seq===version)saved('本机存储不可用');}
      refresh();
    }
    get('Restore').onclick=()=>{
      try{
        io.restore(previous.state);base=previous.state;previous=null;resume.hidden=true;saved('已恢复');refresh();
      }catch(_){resume.querySelector('span').textContent='工程无法恢复';}
    };
    get('Fresh').onclick=()=>{previous=null;resume.hidden=true;saved('新编辑将覆盖旧工程');refresh();changed();};
    get('Save').onclick=()=>{suspended=false;save(true);};
    get('Clear').onclick=()=>{
      const b=get('Clear');
      if(!b.dataset.confirm){b.dataset.confirm='1';b.textContent='再次点击删除';setTimeout(()=>{delete b.dataset.confirm;b.textContent='删除工程';},4000);return;}
      delete b.dataset.confirm;b.textContent='删除工程';clearTimeout(timer);suspended=true;
      const target=key,seq=version;
      queued=queued.then(()=>draft(target,'delete')).then(()=>{
        if(seq===version)saved('已删除 · 暂停自动保存');
      }).catch(()=>{if(seq===version)saved('删除失败');});
    };
    window.addEventListener('pagehide',()=>save());
    document.addEventListener('visibilitychange',()=>{if(document.hidden)save();});
    get('Choose').onclick=()=>get('Ref').click();
    get('Ref').onchange=async e=>{
      const file=e.target.files[0],seq=version;e.target.value='';
      if(!file || !photo)return;
      let bitmap;
      try{
        bitmap=await createImageBitmap(file);
        if(seq!==version)return;
        const curves=transfer(photo,measure(sample(bitmap)));
        io.setLook({curves,strength:65},true);refresh();note('已匹配色调，可拖动强度比较效果');
      }catch(_){note('参考照片无法读取，请使用 JPG、PNG 或 WebP');}
      finally{if(bitmap)bitmap.close();}
    };
    get('Amount').oninput=get('Amount').onchange=e=>{
      if(!io.look())return;
      io.setLook({...io.look(),strength:Number(e.target.value)},e.type==='change');refresh();
    };
    get('Remove').onclick=()=>{io.setLook(null,true);refresh();note('已移除参考图效果');};
    root.querySelectorAll('[data-kind]').forEach(b=>b.onclick=()=>{
      if(!photo)return;
      const m=mask(b.dataset.kind,photo);
      if(io.add(m))note('已添加「'+m.name+'」，可在蒙版中继续微调');
      else note('已有 8 个蒙版，请先删除不需要的蒙版');
    });
    get('Files').accept=document.getElementById('file').accept;
    get('Pick').onclick=()=>get('Files').click();
    get('Files').onchange=e=>{
      files=Array.from(e.target.files);e.target.value='';
      get('Pick').textContent=files.length?'已选 '+files.length+' 张 · 重新选择':'＋ 选择多张照片';refresh();
    };
    get('Where').textContent='逐张应用当前调色、曲线及风格，原文件保持不变。不复制 GPS。'+(io.album?'结果保存到系统相册。':'结果合并为一个 ZIP 下载。');
    get('Run').onclick=async()=>{
      if(busy){stop=true;note('处理完当前照片后停止');return;}
      if(!files.length || !photo)return;
      const format=get('Format').value;
      let job;
      try{job=io.batch(get('Masks').checked,format);}catch(e){note(e.message);return;}
      const progress=get('Progress'), errors=[], zip=io.album?null:archive();
      busy=true;stop=false;get('Format').disabled=get('Masks').disabled=true;get('Run').textContent='停止';get('Pick').disabled=true;
      progress.hidden=false;progress.value=0;progress.max=files.length;get('Errors').textContent='';
      let success=0;
      try{
        for(let i=0;i<files.length && !stop;i++){
          const f=files[i];note('正在处理 '+(i+1)+' / '+files.length+' · '+f.name);
          try{
            const blob=await job(f);
            if(zip){
              const name=f.name.replace(/\.[^.]*$/,'').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_');
              await zip.add(String(i+1).padStart(3,'0')+'_'+name+'_graded.'+(format==='jpeg'?'jpg':'png'),blob);
            }
            success++;
          }catch(err){errors.push(f.name+' · '+err.message);}
          progress.value=i+1;
        }
        if(zip && success){
          const a=document.createElement('a'),url=URL.createObjectURL(zip.finish());
          a.href=url;a.download='Yingye-'+Date.now()+'.zip';a.click();setTimeout(()=>URL.revokeObjectURL(url),90000);
        }
        note((stop?'已停止 · ':'')+(zip?'已打包 ':'已保存 ')+success+' 张，失败 '+errors.length+' 张');
        get('Errors').textContent=errors.join('\n');
      }catch(err){note('导出失败 · '+err.message);}
      finally{busy=false;get('Format').disabled=get('Masks').disabled=false;get('Run').textContent='开始导出';refresh();}
    };
    tab('look');plot();
    return {open,leave,preview,changed,refresh};
  }
  return {create,sample,measure,transfer,mask,archive};
})();
// Common preview adjustments only. Final exports always use the strip renderer.
const FastPreview = (() => {
  let gl,program,texture,uploaded,failed=false;
  function setup(){
    gl=document.createElement('canvas').getContext('webgl2',{antialias:false,premultipliedAlpha:false});
    if(!gl) throw Error('WebGL2');
    program=gl.createProgram();
    function shader(type,src){
      const sh=gl.createShader(type);
      gl.shaderSource(sh,src);gl.compileShader(sh);
      if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(sh));
      gl.attachShader(program,sh);gl.deleteShader(sh);
    }
    shader(gl.VERTEX_SHADER,`#version 300 es
      out vec2 uv;
      void main(){
        vec2 pos=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
        uv=vec2(pos.x,1.-pos.y); gl_Position=vec4(pos*2.-1.,0.,1.);
      }`);
    shader(gl.FRAGMENT_SHADER,`#version 300 es
      precision highp float;
      in vec2 uv;out vec4 pixel;
      uniform sampler2D photo;
      uniform vec4 wb;
      uniform vec2 color;
      void main(){
        vec4 src=texture(photo,uv);
        vec3 rgb=clamp(clamp(src.rgb*wb.w,0.,1.)*wb.rgb,0.,1.);
        float hi=max(max(rgb.r,rgb.g),rgb.b),lo=min(min(rgb.r,rgb.g),rgb.b);
        if(hi>lo){
          float s=(hi-lo)/hi, a=s*(1.+color.x);
          a+=color.y*(60./255.)*(1.-pow(min(1.,a),1.5))*min(1.,a*10.);
          rgb=vec3(hi)+(rgb-vec3(hi))*(clamp(a,0.,1.)/s);
        }
        pixel=vec4(rgb,src.a);
      }`);
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error('link');
    gl.useProgram(program);
    texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);
    for(const axis of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D,axis,gl.NEAREST);
    gl.disable(gl.DITHER);
  }
  const supported=new Set(['exposure','temp','tint','saturation','vibrance']);
  return function preview(ctx,source,p){
    if(failed || p.referenceLook || p.lut || p.masks.length || ![...supported].some(k=>p[k])) return false;
    if(Object.entries(p).some(([k,v])=>typeof v==='number' && v && !supported.has(k) && !/^grade_.*_hue$/.test(k))) return false;
    if(Object.values(p.curves).some(pts=>pts.length!==2 || pts[0][0]!==0 || pts[0][1]!==0 || pts[1][0]!==1 || pts[1][1]!==1)) return false;
    try{
      if(!gl) setup();
      if(gl.isContextLost()) return false;
      const w=source.width,h=source.height;
      if(uploaded!==source){
        gl.canvas.width=w;gl.canvas.height=h;gl.viewport(0,0,w,h);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,source.data);
        uploaded=source;
      }
      const t=p.temp/100,g=p.tint/100;
      gl.uniform4f(gl.getUniformLocation(program,'wb'),(1+.25*t)*(1+.1*g),1-.18*g,1-.22*t,2**(p.exposure/2.2));
      gl.uniform2f(gl.getUniformLocation(program,'color'),p.saturation/100,p.vibrance/100);
      gl.drawArrays(gl.TRIANGLES,0,3);
      if(gl.getError()!==gl.NO_ERROR) throw Error('draw');
      ctx.drawImage(gl.canvas,0,0);
      return true;
    }catch(_){failed=true;return false;}
  };
})();
// Full-resolution export. All native pixel buffers are little-endian.
const PhotoExport = (() => {
  const rawPattern=/\.(cr2|cr3|nef|arw|dng|raf|orf|rw2|raw|pef|srw|nrw|dcr|3fr)$/i;
  const crcTable=Uint32Array.from({length:256},(_,i)=>{
    for(let j=0;j<8;j++) i=(i>>>1)^((i&1)?0xedb88320:0);
    return i>>>0;
  });
  function chunk(name,bytes){
    const a=new Uint8Array(bytes.length+12), view=new DataView(a.buffer);
    view.setUint32(0,bytes.length);
    for(let i=0;i<4;i++) a[4+i]=name.charCodeAt(i);
    a.set(bytes,8);
    let crc=-1;
    for(let i=4;i<a.length-4;i++) crc=(crc>>>8)^crcTable[(crc^a[i])&255];
    view.setUint32(a.length-4,(crc^-1)>>>0);
    return a;
  }
  function pngWriter(w,h){
    if(typeof CompressionStream==='undefined') throw Error('此系统不支持 16 位 PNG 压缩，请升级浏览器或系统');
    const header=new Uint8Array(13), view=new DataView(header.buffer);
    view.setUint32(0,w);view.setUint32(4,h);header[8]=16;header[9]=6;
    const parts=[new Uint8Array([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('sRGB',new Uint8Array([0]))];
    const stream=new CompressionStream('deflate'), writer=stream.writable.getWriter();
    const drain=stream.readable.pipeTo(new WritableStream({
      write(bytes){parts.push(chunk('IDAT',bytes));}
    }));
    drain.catch(()=>{});
    return {
      async write(pixels,offset,rows){
        const stride=w*8+1, bytes=new Uint8Array(stride*rows);
        for(let y=0;y<rows;y++){
          let i=(offset+y)*w*4, j=y*stride;
          bytes[j++]=1; // PNG Sub filter, separately on both bytes of each sample.
          for(let x=0;x<w*4;x++,i++){
            const a=pixels[i], b=x>=4?pixels[i-4]:0;
            bytes[j++]=(a>>>8)-(b>>>8); bytes[j++]=a-b;
          }
        }
        await writer.write(bytes);
      },
      async finish(){
        await writer.close();await drain;
        parts.push(chunk('IEND',new Uint8Array()));
        return new Blob(parts,{type:'image/png'});
      },
      abort(){writer.abort().catch(()=>{});}
    };
  }

  async function nativeSource(file){
    const b64=await fileToBase64(file);
    const open=androidBridge ? JSON.parse(androidBridge.rawOpen(b64)||'null') :
      await nativeCall('rawOpen',{b64},90000);
    if(!open || !open.width || !open.height) throw Error('系统无法以高精度解码此 RAW，请尝试其他格式');
    const {width,height}=open;
    return {width,height,depth:16,
      async read(top,count){
        const reply=androidBridge ? {b64:androidBridge.rawRows(top,count)} :
          await nativeCall('rawRows',{top,count},60000);
        if(!reply || !reply.b64) throw Error('读取 RAW 分块失败');
        const bytes=atob(reply.b64), channels=androidBridge?3:4;
        if(bytes.length!==width*count*channels*2) throw Error('RAW 数据长度异常');
        const out=new Uint16Array(width*count*4);
        for(let i=0,j=0;i<out.length;i+=4){
          for(let k=0;k<channels;k++,j+=2) out[i+k]=bytes.charCodeAt(j)|(bytes.charCodeAt(j+1)<<8);
          if(channels===3) out[i+3]=65535;
        }
        return out;
      },
      close(){return androidBridge?androidBridge.rawClose():nativeCall('rawClose',{},10000);}
    };
  }

  // PNG16 RGB(A) scanlines. Keep only the previous filter row and the overlap.
  async function pngSource(file){
    if(!file.slice || !/\.png$/i.test(file.name)) return null;
    const header=new DataView(await file.slice(0,33).arrayBuffer());
    if(header.byteLength<33 || header.getUint32(0)!==0x89504e47 || header.getUint8(24)!==16) return null;
    const width=header.getUint32(16), height=header.getUint32(20);
    const channels=({2:3,6:4})[header.getUint8(25)];
    if(!width || !height || width>65535 || height>65535 || width*height>120000000) throw Error('图片尺寸超出限制');
    if(!channels || header.getUint8(28)!==0 || typeof DecompressionStream==='undefined') return null;
    let pos=33;
    const blocks=[];
    for(let n=0;pos+12<=file.size && n<16384;n++){
      const info=new DataView(await file.slice(pos,pos+8).arrayBuffer());
      const length=info.getUint32(0),tag=info.getUint32(4);
      if(pos+12+length>file.size) throw Error('PNG 数据不完整');
      if(tag===0x49444154) blocks.push(file.slice(pos+8,pos+8+length));
      if(tag===0x49454e44) break;
      // Let the browser handle profiles and orientation transforms.
      if(tag===0x69434350 || tag===0x65584966) return null;
      pos+=length+12;
    }
    const reader=new Blob(blocks).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
    const step=channels*2, rowSize=step*width;
    let prev=new Uint8Array(rowSize), row=new Uint8Array(rowSize+1), buf=new Uint8Array(),offset=0;
    let next=0, tail=new Uint16Array();
    async function scanline(){
      for(let j=0;j<row.length;){
        if(offset===buf.length){
          const packet=await reader.read();
          if(packet.done) throw Error('PNG 缺少像素数据');
          buf=packet.value;offset=0;
        }
        const n=Math.min(row.length-j,buf.length-offset);
        row.set(buf.subarray(offset,offset+n),j);offset+=n;j+=n;
      }
      const filter=row[0], bytes=row.subarray(1);
      if(filter>4) throw Error('PNG 滤波类型无效');
      if(filter) for(let i=0;i<rowSize;i++){
        const a=i>=step?bytes[i-step]:0,b=prev[i],c=i>=step?prev[i-step]:0;
        if(filter===1) bytes[i]+=a;
        else if(filter===2) bytes[i]+=b;
        else if(filter===3) bytes[i]+=(a+b)>>1;
        else {
          const pa=Math.abs(b-c),pb=Math.abs(a-c),pc=Math.abs(a+b-2*c);
          bytes[i]+=pa<=pb && pa<=pc?a:pb<=pc?b:c;
        }
      }
      prev.set(bytes);
    }
    return {width,height,depth:16,
      async read(top,count){
        const result=new Uint16Array(width*count*4), overlap=(next-top)*width*4;
        if(overlap<0 || overlap>tail.length) throw Error('PNG 分块顺序异常');
        result.set(tail.subarray(tail.length-overlap));
        let j=overlap;
        while(next<top+count){
          await scanline();
          for(let i=0;i<rowSize;i+=step){
            for(let k=0;k<step;k+=2) result[j++]=(prev[i+k]<<8)|prev[i+k+1];
            if(channels===3) result[j++]=65535;
          }
          next++;
        }
        tail=result.slice(-width*4*4);
        return result;
      },
      close(){return reader.cancel();}
    };
  }


  async function sourceFor(file){
    const png=await pngSource(file);
    if(png) return png;
    if(rawPattern.test(file.name) && (androidBridge || nativeBridge)) return nativeSource(file);
    const bmp=await decodePhoto(file,true);
    const scratch=document.createElement('canvas');
    scratch.width=bmp.width;
    return {width:bmp.width,height:bmp.height,depth:8,
      async read(y,count){
        scratch.height=count;
        const c=scratch.getContext('2d',{willReadFrequently:true});
        if(!c) throw Error('无法创建分块画布');
        c.drawImage(bmp,0,y,bmp.width,count,0,0,bmp.width,count);
        return c.getImageData(0,0,bmp.width,count).data;
      },
      close(){bmp.close();scratch.width=scratch.height=0;}
    };
  }

  async function encode(src,kind,quality,settings,pivot,report,valid) {
    const w=src.width,h=src.height,high=kind==='png16';
    const rows=Math.max(1,Math.min(192,Math.floor(180000/w)));
    const pad=(settings.sharpness||settings.clarity||settings.denoise?2:0)+(settings.chromaNR||settings.edgeBoost?1:0);
    const mime=kind==='jpeg'?'image/jpeg':'image/png';
    const png=high?pngWriter(w,h):null;
    let canvas,ctx,finished=false;
    try{
      if(!high){
        canvas=document.createElement('canvas');
        canvas.width=w;canvas.height=h;
        ctx=canvas.getContext('2d');
        if(!ctx) throw Error('无法创建全尺寸画布');
      }
      for(let y=0;y<h;y+=rows){
        if(!valid()) throw Error('已切换照片');
        const top=Math.max(0,y-pad), end=Math.min(h,y+rows+pad), n=Math.min(h-y,rows);
        const input=await src.read(top,end-top);
        const out=processImage(input,w,end-top,settings,{height:h,top,pivot,high});
        if(high) await png.write(out,y-top,n);
        else ctx.putImageData(new ImageData(out,w,end-top),0,top,0,y-top,w,n);
        report('正在处理 '+Math.round((y+n)*100/h)+'% · '+w+' × '+h);
        await new Promise(resolve=>setTimeout(resolve,0));
      }
      report('正在编码 '+w+' × '+h+'…');
      const blob=high?await png.finish():await new Promise(resolve=>canvas.toBlob(resolve,mime,quality/100));
      if(!blob || !blob.size) throw Error('编码失败，请检查可用内存或画布尺寸限制');
      finished=true;
      return blob;
    } finally {
      if(canvas) canvas.width=canvas.height=0;
      if(png && !finished) png.abort();
    }
  }
  return {sourceFor,encode,pngWriter,rawPattern};
})();


/* ================= 参数 ================= */
const P = {
  exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  temp: 0, tint: 0, vibrance: 0, saturation: 0,
  clarity: 0, dehaze: 0, vignette: 0, grain: 0, sharpness: 0, denoise: 0, chromaNR:0, edgeBoost:0, lensLight:0, fadeFilm:0,
  split_teal: 0, split_magenta: 0, split_orange: 0,
  grade_shadow_hue: 220, grade_shadow_sat: 0,
  grade_mid_hue: 40, grade_mid_sat: 0,
  grade_high_hue: 45, grade_high_sat: 0,
  curves: { rgb: [[0,0],[1,1]], r: [[0,0],[1,1]], g: [[0,0],[1,1]], b: [[0,0],[1,1]] },
  masks: [], lut: null, faceHint: null, referenceLook:null,
};
for (const c of ['red','orange','yellow','green','aqua','blue','purple','magenta']) {
  P[c+'_hue'] = 0; P[c+'_sat'] = 0; P[c+'_lum'] = 0;
}

const cleanSettings=JSON.stringify(P);
let studio;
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
    ['chromaNR','彩噪抑制',0,100,1,0],['edgeBoost','边缘锐化',0,100,1,0],['lensLight','暗角补偿',0,100,1,0],['fadeFilm','胶片褪色',0,100,1,0],
  ]],
];

const PRESETS = {
  "暖阳负片": {"temp": 13, "tint": 4, "saturation": -9, "contrast": -8, "grain": 16, "fadeFilm": 24}, "冷杉反转片": {"temp": -8, "tint": -5, "saturation": 12, "contrast": 16, "grain": 7, "fadeFilm": 4}, "银盐灰阶": {"temp": 0, "tint": 0, "saturation": -100, "contrast": 19, "grain": 23, "fadeFilm": 15},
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
let fileBlob = null;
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
  return JSON.stringify({ P: { ...P, masks: P.masks, lut: null }, mask: activeMask },
    (k,v)=>k==='_canvas'?undefined:ArrayBuffer.isView(v)?Array.from(v):v);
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
  coach.reset();
  Object.keys(P).forEach(k => { if (k !== "lut" && k in d.P) P[k] = d.P[k]; });
  activeMask = d.mask;
  renderPanel();
  schedule();
}

function syncTop() {
  $('undo').disabled = histIdx <= 0;
  $('redo').disabled = histIdx >= history.length - 1;
}

function schedule() {
  if(studio && fileBlob) studio.changed();
  clearTimeout(liveTimer);
  liveTimer = setTimeout(render, 60);
}

function render() {
  if (!srcData) return;
  const cv = $('view');
  cv.width = previewW;
  cv.height = previewH;
  const ctx = cv.getContext('2d');
  if(!FastPreview(ctx,srcData,P)){
    const out = processImage(srcData.data, previewW, previewH, P);
    ctx.putImageData(new ImageData(out, previewW, previewH), 0, 0);
  }
  if(studio)studio.preview(cv);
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

  if(mk.type==='smart'){
    const overlay=ctx.getImageData(0,0,previewW,previewH);
    const data=overlay.data,src=srcData.data;
    for(let i=0;i<data.length;i+=4){
      const wt=.48*maskWeight(mk,0,0,previewW,previewH,[src[i],src[i+1],src[i+2]]);
      data[i]+=(255-data[i])*wt;data[i+1]*=1-wt;data[i+2]*=1-wt;
    }
    ctx.putImageData(overlay,0,0);
  } else if (mk.type === 'linear') {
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
  if (mk._canvas && mk._canvas.getContext && mk._cw === 512 && mk._ch > 0) return mk._canvas;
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
$('file').onchange = e => {const file=e.target.files[0];e.target.value='';loadFile(file);};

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

async function decodePhoto(file, fullSize) {
  try {
    if (androidBridge && PhotoExport.rawPattern.test(file.name)) throw Error('LibRaw');
    return await createImageBitmap(file);
  }
  catch (err) {
    if (!androidBridge && !nativeBridge) throw err;
  }
  const b64 = await fileToBase64(file);
  let url;
  if (androidBridge) {
    url = androidBridge.decodeImage(b64, fullSize);
  } else {
    const res = await nativeCall('decode', { b64, name: file.name, fullSize }, 60000);
    if (res && res.ok) url = res.dataUrl;
  }
  if (!url) throw new Error('无法解码照片，请检查格式或可用内存');
  return createImageBitmap(await (await fetch(url)).blob());
}

let loadSequence=0;
async function loadFile(file) {
  if (!file) return;
  const seq=++loadSequence;
  let bmp;
  try { bmp = await decodePhoto(file, false); }
  catch (err) { alert('无法打开：' + file.name); return; }

  if(seq!==loadSequence){bmp.close();return;}
  studio.leave();
  if(fileBlob){Object.assign(P,JSON.parse(cleanSettings));activeMask=-1;BRUSH.on=false;BRUSH.mask=-1;BRUSH.drawing=false;}
  imgCanvas = document.createElement('canvas');
  const scale = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  previewW = Math.round(bmp.width * scale);
  previewH = Math.round(bmp.height * scale);
  imgCanvas.width = previewW;
  imgCanvas.height = previewH;
  const ctx = imgCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, previewW, previewH);
  bmp.close();
  srcData = ctx.getImageData(0, 0, previewW, previewH);
  fileBlob = file;
  coach.photo(imgCanvas);
  exportStatus = '';

  P.faceHint=null;
  // Vision 关键点
  if (nativeBridge) {
    try {
      const res = await nativeCall('face', { b64: imgCanvas.toDataURL('image/jpeg', .8) }, 8000);
      if(seq!==loadSequence) return;
      if (res && res.ok && res.box) P.faceHint = { box: res.box, eyes: res.eyes || null };
    } catch (err) {}
  }

  $('empty').style.display = 'none';
  $('name').textContent = file.name;
  $('share').disabled = false;
  history = []; histIdx = -1;
  pushHistory();
  studio.open(file,imgCanvas);
  renderPanel();render();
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
  P.masks = [];P.referenceLook=null;P.lut=null;coach.reset();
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
      hint.textContent = '正在调整：蒙版 ' + (activeMask + 1) + '（标有全局的参数影响整张）';
      body.appendChild(hint);
    }
    GROUPS[M.sub][1].forEach(([key,label,min,max,step,dec]) => {
      const local = ['exposure','contrast','temp','tint','saturation','highlights','shadows'].includes(key);
      body.appendChild(sliderRow(key, activeMask>=0 && !local ? '全局·'+label : label,
                                 min, max, step, dec, local ? targetParams() : P));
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
                : mk.type === 'sky' ? '天空' : mk.type==='smart'?mk.name:'画笔';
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
      ? '当前蒙版：可局部调整曝光、对比、高光、阴影、色温、色调与饱和度'
      : '当前是整张图片，编辑里的滑杆调全图';
    body.appendChild(tip);
    return;
  }

  if (M.cat === 'export') {
    const grid = document.createElement('div');
    grid.className = 'mgrid';
    [['png','PNG 无损'],['png16','PNG 16 位'],['jpeg','JPEG 高清']].forEach(([v,n]) => {
      const b = document.createElement('button');
      b.className = 'mbtn2' + (EXPORT.kind === v ? ' primary' : '');
      b.textContent = n;
      b.onclick = () => { EXPORT.kind = v; exportStatus = ""; renderPanel(); };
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
    if(EXPORT.kind==='jpeg') body.appendChild(q);

    const go = document.createElement('button');
    go.className = 'mbtn2';
    go.style.cssText = 'width:100%;background:#ffd54a;border-color:#ffd54a;color:#111;font-weight:600';
    go.textContent = '导出这张照片';
    go.id = 'exportGo';
    go.disabled = exporting;
    go.onclick = () => doExport(EXPORT.kind);
    body.appendChild(go);

    const tip = document.createElement('div');
    tip.className = 'mh';
    tip.id = 'exportTip';
    tip.textContent = exportStatus || (EXPORT.kind==='png16' ?
      '16 位 PNG · 原生 RAW 和标准 RGB 16 位 PNG 可走高精度通道，画布输入为 8 位。文件较大。':'按解码尺寸导出，不复制原图 GPS 信息');
    body.appendChild(tip);
    return;
  }

  if (M.cat === 'ai') {
    const root = document.createElement('div');
    body.appendChild(root);
    coach.mount(root);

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
const coach = PhotoCoach.create({
  state: snapshot,
  recall(state){applySnapshot(state);pushHistory();studio.refresh();},
  restore: base => Object.assign(P,base.params),
  capture: () => ({params:{...P}, masks:P.masks.slice(), active:activeMask}),
  apply(base, params, layers, amount, commit) {
    Object.assign(P,params);
    if(layers.length) {
      P.masks = base.masks.slice();
      activeMask = base.active;
      if(amount) for(const {zone,params} of layers) {
        const type = {sky:'sky',lower:'linear',center:'radial'}[zone];
        const geo = zone==='lower' ? {angle:90,x:.5,y:.6} :
          zone==='center' ? {x:.5,y:.5,rx:.32,ry:.34,feather:.5} : {};
        P.masks.push({type, geo, params, brushOn:false});
        activeMask=P.masks.length-1;
      }
    } else {
      activeMask=base.active;
    }
    schedule();
    if(commit) pushHistory();
  },
  async settings(){await cfgReady;return {...AI_CFG};},
  async ask(cfg,messages){
    if(!cfg.key) throw Error('请先在 AI 设置中填写密钥');
    const data=await aiRequest(cfg,{model:cfg.model,messages,temperature:.3},45000);
    return data.choices[0].message.content;
  }
});

/* ================= AI 设置 ================= */
let AI_CFG = {mode:'rules', base_url:'https://api.deepseek.com', model:'deepseek-flash', key:''};
let legacyKey = false, vaultFailed = false, draftMode;
const hasVault = !!(nativeBridge || androidBridge);

async function vault(action, value = '') {
  const result = androidBridge ? JSON.parse(androidBridge.credential(action, value))
    : await nativeCall('credential', {action, value}, 15000);
  if (!result || !result.ok) throw new Error('系统密钥存储不可用');
  return result.value || '';
}

const cfgReady = (async () => {
  try {
    const saved = JSON.parse(localStorage.getItem('aiCfg') || '{}');
    Object.assign(AI_CFG, saved);
    legacyKey = !!saved.key;
    if (hasVault && !legacyKey) {
      const record = JSON.parse((await vault('read')) || '{}');
      if (record.base === AI_CFG.base_url) AI_CFG.key = record.key || '';
    }
  } catch (err) { vaultFailed = true; }
})();

function checkedBase(value) {
  const base = value.trim().replace(/\/+$/, '');
  const u = new URL(base);
  if (u.username || u.password || u.search || u.hash || /[\\\s]/.test(base) ||
      !(u.protocol === 'https:' || (u.protocol === 'http:' &&
        ['127.0.0.1','localhost','[::1]'].includes(u.hostname)))) {
    throw new Error('请使用 HTTPS 接口或本机回环地址');
  }
  return base;
}

async function aiRequest(cfg, body, timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(checkedBase(cfg.base_url) + '/chat/completions', {
      method:'POST', redirect:'error', signal:controller.signal,
      headers:{'Content-Type':'application/json', Authorization:'Bearer ' + cfg.key},
      body:JSON.stringify(body)
    });
    if (!res.ok) throw new Error(({401:'密钥无效',402:'余额不足',403:'无访问权限',
      404:'接口或模型不存在',429:'请求过于频繁或额度不足'})[res.status] || 'HTTP ' + res.status);
    const data = await res.json();
    if (!data.choices || !data.choices.length) throw new Error('接口响应不兼容');
    return data;
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('连接超时');
    if (err instanceof TypeError) throw new Error('请检查接口地址、网络和跨域权限');
    throw err;
  } finally { clearTimeout(timer); }
}

function chooseMode(mode) {
  draftMode = mode;
  $('aiModeRules').classList.toggle('on', mode !== 'api');
  $('aiModeApi').classList.toggle('on', mode === 'api');
  $('aiApiFields').style.display = mode === 'api' ? '' : 'none';
}

async function aiCfgOpen() {
  await cfgReady;
  chooseMode(AI_CFG.mode);
  delete $('aiDelete').dataset.confirm;
  $('aiDelete').textContent = '删除密钥';
  $('aiBase').value = AI_CFG.base_url;
  $('aiModel').value = AI_CFG.model;
  $('aiKey').value = '';
  $('aiKeyHint').textContent = vaultFailed ? '无法读取设置，请检查存储权限' :
    legacyKey ? (hasVault ? '旧密钥将于保存后迁入系统安全存储' : '保存后清除旧明文，刷新需重填') :
    !hasVault ? '网页仅在当前页面记住密钥，刷新需重填' :
    AI_CFG.key ? '已安全保存，留空不修改' : '尚未配置密钥';
  $('aiCfg').classList.add('show');
}

function aiCfgBind() {
  const close = () => { $('aiKey').value = ''; $('aiCfg').classList.remove('show'); };
  $('aiCancel').onclick = close;
  $('aiModeRules').onclick = () => chooseMode('rules');
  $('aiModeApi').onclick = () => chooseMode('api');
  for (const name of ['Flash','Pro']) $('ai'+name).onclick = () => {
    $('aiBase').value = 'https://api.deepseek.com';
    $('aiModel').value = name === 'Flash' ? 'deepseek-flash' : 'deepseek-v4-pro';
  };
  async function submit(action) {
    const del = action === 'delete';
    if (del && !$('aiDelete').dataset.confirm) {
      const btn = $('aiDelete');
      btn.dataset.confirm = '1';
      btn.textContent = '再次点击删除并离线';
      setTimeout(() => { delete btn.dataset.confirm; btn.textContent = '删除密钥'; }, 4000);
      return;
    }
    const buttons = ['aiCfgDone','aiTest','aiDelete','aiCancel'];
    buttons.forEach(id => $(id).disabled = true);
    const hint = $('aiKeyHint');
    try {
      const base_url = del ? AI_CFG.base_url : checkedBase($('aiBase').value);
      const model = del ? AI_CFG.model : $('aiModel').value.trim();
      const mode = del ? 'rules' : draftMode;
      const typed = $('aiKey').value.trim();
      if (!del && !typed && AI_CFG.key && base_url !== AI_CFG.base_url.replace(/\/+$/, ''))
        throw new Error('更换接口请重新输入密钥或先删除旧密钥');
      const key = del ? '' : typed || AI_CFG.key;
      if (!del && !model) throw new Error('请填写模型名');
      if (!key && (action === 'test' || mode === 'api')) throw new Error('请输入 API Key');
      if (action === 'test') {
        hint.textContent = '正在测试…';
        await aiRequest({base_url,key}, {model, messages:[{role:'user', content:'Reply OK'}],max_tokens:32}, 15000);
        hint.textContent = '连接成功 · ' + model;
        return;
      }
      if (hasVault && del) await vault('delete');
      if (hasVault && key) {
        const record = JSON.stringify({base:base_url,key});
        await vault('write', record);
        if (await vault('read') !== record) throw new Error('密钥验证失败，未清理旧设置');
      }
      localStorage.setItem('aiCfg', JSON.stringify({mode, base_url, model}));
      legacyKey = vaultFailed = false;
      AI_CFG = {mode,base_url,model,key};
      coach.modeChanged();
      close(); renderPanel();
    } catch (err) {
      hint.textContent = err.message;
      if (draftMode === 'rules') chooseMode('api');
    } finally { buttons.forEach(id => $(id).disabled = false); }
  }
  $('aiTest').onclick = () => submit('test');
  $('aiDelete').onclick = () => submit('delete');
  $('aiCfgDone').onclick = () => submit('save');
}

/* ================= 改动标记 ================= */
const GROUPS_KEYS = {
  light: ['exposure','contrast','highlights','shadows','whites','blacks'],
  color: ['temp','tint','vibrance','saturation'],
  effect: ['clarity','dehaze','vignette','grain','split_teal','split_magenta','split_orange'],
  detail: ['sharpness','denoise','chromaNR','edgeBoost','lensLight','fadeFilm'],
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

let exporting = false, exportStatus = '';
function reportExport(message) {
  exportStatus = message;
  if ($('exportTip')) $('exportTip').textContent = message;
  if ($('exportGo')) $('exportGo').disabled = exporting;
}

async function doExport(kind) {
  if (!fileBlob || exporting) return;
  exporting = true;
  const file = fileBlob, quality = EXPORT.quality;
  const mime = kind === 'jpeg' ? 'image/jpeg' : 'image/png';
  let src;
  try {
    const settings={...JSON.parse(snapshot()).P,lut:P.lut};
    const pivot=settings.contrast? tonePivot(srcData.data):.18;
    reportExport('正在读取原图…');
    src=await PhotoExport.sourceFor(file);
    const dimensions=src.width+' × '+src.height+' · '+src.depth+' 位输入 → '+(kind==='png16'?16:8)+' 位';
    const blob=await PhotoExport.encode(src,kind,quality,settings,pivot,
      msg=>{if(file===fileBlob) reportExport(msg);},()=>file===fileBlob);
    await src.close(); src=null;
    if(file!==fileBlob) return;
    if (androidBridge || nativeBridge) {
      const b64 = await fileToBase64(blob);
      if (file !== fileBlob) return;
      let ok;
      if (androidBridge) ok = androidBridge.saveImage(b64, mime);
      else {
        const response = await nativeCall('save', { b64, mime }, 40000);
        ok = response && response.ok;
      }
      if (!ok) throw new Error('请检查相册权限和剩余空间');
      if (file === fileBlob) reportExport('已保存到相册 · ' + dimensions);
    } else {
      const a = document.createElement('a');
      const url = URL.createObjectURL(blob);
      a.href = url;
      a.download = (file.name || 'yingye').replace(/\.[^.]+$/, '') + '_graded.' + (kind === 'jpeg' ? 'jpg' : 'png');
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      reportExport('已请求下载 · ' + dimensions);
    }
  } catch (err) {
    if (file === fileBlob) reportExport('导出失败：' + err.message);
  } finally {
    if(src) { try { await src.close(); } catch (_) {} }
    exporting = false;
    if ($('exportGo')) $('exportGo').disabled = false;
  }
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
studio=Studio.create({
  drop:loadFile,
  album:!!(androidBridge || nativeBridge),
  look:()=>P.referenceLook,
  setLook(ref,commit){P.referenceLook=ref;schedule();if(commit)pushHistory();},
  snapshot(){
    const d=JSON.parse(snapshot());delete d.P.faceHint;
    if(P.lut)d.P.lut={size:P.lut.size,table:Array.from(P.lut.table)};
    return JSON.stringify(d);
  },
  restore(state){
    const d=JSON.parse(state);
    P.lut=d.P.lut?{size:d.P.lut.size,table:new Float32Array(d.P.lut.table)}:null;
    applySnapshot(state);pushHistory();
  },
  add(m){
    if(P.masks.length>=8)return false;
    P.masks.push(m);activeMask=P.masks.length-1;
    renderPanel();schedule();pushHistory();return true;
  },
  batch(include,kind){
    if(exporting)throw Error('请等待当前照片导出完成');
    const settings={...JSON.parse(snapshot()).P,lut:P.lut,faceHint:null};
    if(!include)settings.masks=[];
    return async file=>{
      if(exporting)throw Error('另一张照片正在导出');
      exporting=true;
      let src;
      try{
        let pivot=.18;
        if(settings.contrast){
          const preview=await decodePhoto(file,false);
          try{ pivot=tonePivot(Studio.sample(preview).data); }finally{preview.close();}
        }
        src=await PhotoExport.sourceFor(file);
        const blob=await PhotoExport.encode(src,kind,95,settings,pivot,()=>{},()=>true);
        await src.close();src=null;
        if(androidBridge || nativeBridge){
          const b64=await fileToBase64(blob),mime=kind==='jpeg'?'image/jpeg':'image/png';
          const response=androidBridge?{ok:androidBridge.saveImage(b64,mime)}:await nativeCall('save',{b64,mime},40000);
          if(!response || !response.ok) throw Error('无法写入相册');
        }
        return blob;
      }finally{
        if(src){try{await src.close();}catch(_){}}
        exporting=false;
      }
    };
  }
});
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
