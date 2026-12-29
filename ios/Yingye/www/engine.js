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

export function processImage(src, w, h, p, options={}) {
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
