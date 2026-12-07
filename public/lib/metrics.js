// Fit report: measures a finished try-on against the inputs, in the browser.
// - colour: does the garment in the result have the product's colour? (CIEDE2000)
// - face: is the shopper's face unchanged?
// - placed: did the try-on actually change the torso?
// Pure functions over RGBA pixel arrays, so they can be unit-tested.

export function srgbToLab(r, g, b) {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const R = lin(r), G = lin(g), B = lin(b);
  let x = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  let y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  let z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  x = f(x); y = f(y); z = f(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export function labToRgb([L, a, b]) {
  let y = (L + 16) / 116, x = a / 500 + y, z = y - b / 200;
  const fi = (t) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  x = fi(x) * 0.95047; y = fi(y); z = fi(z) * 1.08883;
  const g = (c) => Math.round(255 * Math.min(1, Math.max(0, c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)));
  return [g(3.2406 * x - 1.5372 * y - 0.4986 * z), g(-0.9689 * x + 1.8758 * y + 0.0415 * z), g(0.0557 * x - 0.204 * y + 1.057 * z)];
}

/** CIEDE2000 colour difference. Under ~2 is invisible, under ~10 reads as "the same colour". */
export function deltaE2000([L1, a1, b1], [L2, a2, b2]) {
  const rad = Math.PI / 180;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cm = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
  const ap1 = (1 + G) * a1, ap2 = (1 + G) * a2;
  const Cp1 = Math.hypot(ap1, b1), Cp2 = Math.hypot(ap2, b2);
  const hp = (b, ap) => { if (b === 0 && ap === 0) return 0; const h = Math.atan2(b, ap) / rad; return h < 0 ? h + 360 : h; };
  const hp1 = hp(b1, ap1), hp2 = hp(b2, ap2);
  const dL = L2 - L1, dC = Cp2 - Cp1;
  let dh = 0;
  if (Cp1 * Cp2 !== 0) { dh = hp2 - hp1; if (dh > 180) dh -= 360; else if (dh < -180) dh += 360; }
  const dH = 2 * Math.sqrt(Cp1 * Cp2) * Math.sin((dh / 2) * rad);
  const Lm = (L1 + L2) / 2, Cpm = (Cp1 + Cp2) / 2;
  let hm = hp1 + hp2;
  if (Cp1 * Cp2 !== 0) { if (Math.abs(hp1 - hp2) > 180) hm += hm < 360 ? 360 : -360; hm /= 2; }
  const T = 1 - 0.17 * Math.cos((hm - 30) * rad) + 0.24 * Math.cos(2 * hm * rad) + 0.32 * Math.cos((3 * hm + 6) * rad) - 0.2 * Math.cos((4 * hm - 63) * rad);
  const dTheta = 30 * Math.exp(-(((hm - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cpm ** 7 / (Cpm ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lm - 50) ** 2) / Math.sqrt(20 + (Lm - 50) ** 2);
  const Sc = 1 + 0.045 * Cpm, Sh = 1 + 0.015 * Cpm * T;
  const Rt = -Math.sin(2 * dTheta * rad) * Rc;
  return Math.sqrt((dL / Sl) ** 2 + (dC / Sc) ** 2 + (dH / Sh) ** 2 + Rt * (dC / Sc) * (dH / Sh));
}

/**
 * Main colours of a set of Lab samples (k-means, deterministic start). Returns clusters, largest first,
 * each { lab, rgb, share }.
 */
export function mainColours(labs, k = 3, rounds = 12) {
  if (!labs.length) return [];
  const sorted = [...labs].sort((p, q) => p[0] - q[0]);
  let centres = Array.from({ length: k }, (_, i) => sorted[Math.floor(((i + 0.5) / k) * sorted.length)].slice());
  let assign = new Array(labs.length).fill(0);
  for (let r = 0; r < rounds; r++) {
    const sums = centres.map(() => [0, 0, 0, 0]);
    labs.forEach((p, i) => {
      let best = 0, bd = Infinity;
      centres.forEach((c, j) => { const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2; if (d < bd) { bd = d; best = j; } });
      assign[i] = best; const s = sums[best]; s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
    });
    centres = centres.map((c, j) => (sums[j][3] ? [sums[j][0] / sums[j][3], sums[j][1] / sums[j][3], sums[j][2] / sums[j][3]] : c));
  }
  const counts = centres.map((_, j) => assign.filter((a) => a === j).length);
  return centres
    .map((lab, j) => ({ lab, rgb: labToRgb(lab), share: counts[j] / labs.length }))
    .filter((c) => c.share > 0)
    .sort((p, q) => q.share - p.share);
}

const isBackdrop = ([L, a, b]) => L > 90 && Math.hypot(a, b) < 6;

/** Lab samples of a product photo, leaving out the white backdrop. */
export function garmentSamples(rgba, step = 7) {
  const out = [];
  for (let i = 0; i < rgba.length; i += 4 * step) {
    if (rgba[i + 3] < 128) continue;
    const lab = srgbToLab(rgba[i], rgba[i + 1], rgba[i + 2]);
    if (!isBackdrop(lab)) out.push(lab);
  }
  return out;
}

/**
 * Compares the shopper photo and the result (same size) inside a box.
 * Returns Lab samples of pixels that changed (the new garment) and the mean change.
 * @param box {x0,y0,x1,y1} in pixels
 */
export function changeInBox(before, after, width, box, threshold = 14, step = 3) {
  const changed = [];
  let n = 0, total = 0;
  for (let y = Math.max(0, box.y0 | 0); y < Math.min(box.y1, before.length / 4 / width); y += step) {
    for (let x = Math.max(0, box.x0 | 0); x < Math.min(box.x1, width); x += step) {
      const i = (y * width + x) * 4;
      const p = srgbToLab(before[i], before[i + 1], before[i + 2]);
      const q = srgbToLab(after[i], after[i + 1], after[i + 2]);
      const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      total += d; n++;
      if (d > threshold) changed.push(q);
    }
  }
  return { changed, changedShare: n ? changed.length / n : 0, meanChange: n ? total / n : 0 };
}

/**
 * The fit report for one try-on.
 * garmentColours: mainColours of the product; torso / head: results of changeInBox.
 */
export function fitReport({ garmentColours, torso, head, ms }) {
  const product = garmentColours[0];
  const resultColours = mainColours(torso.changed, 3);
  // Compare the product's main colour with the closest of the result's main colours that covers a fair share,
  // because the result's changed area also includes skin and shadow where sleeves or necklines moved.
  const candidates = resultColours.filter((c) => c.share >= 0.15);
  let best = null;
  for (const c of candidates) {
    const d = deltaE2000(product.lab, c.lab);
    if (!best || d < best.d) best = { d, colour: c };
  }
  const colour = best
    ? { deltaE: best.d, product: product.rgb, result: best.colour.rgb, verdict: best.d < 10 ? 'true' : best.d < 18 ? 'close' : 'off' }
    : { deltaE: null, product: product?.rgb ?? null, result: null, verdict: 'unknown' };
  const faceKept = Math.max(0, Math.min(100, 100 - (head.meanChange / 30) * 100));
  return {
    ms,
    placed: torso.changedShare >= 0.08,
    torsoChanged: torso.changedShare,
    colour,
    face: { kept: faceKept, verdict: faceKept >= 85 ? 'same' : faceKept >= 70 ? 'slight' : 'changed' },
  };
}

/** Boxes (in pixels) for the head and the torso-to-knees area, from pose landmarks. */
export function bodyBoxes(pose, width, height) {
  const pt = (i) => pose[i];
  const xs = (ids) => ids.map((i) => pt(i)).filter((p) => p && (p.visibility ?? 1) > 0.3);
  const headPts = xs([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const sh = xs([11, 12]), hips = xs([23, 24]), knees = xs([25, 26]);
  const hx = headPts.map((p) => p.x), hy = headPts.map((p) => p.y);
  const earW = Math.max(...hx) - Math.min(...hx);
  const head = {
    x0: (Math.min(...hx) - earW * 0.35) * width, x1: (Math.max(...hx) + earW * 0.35) * width,
    y0: (Math.min(...hy) - earW * 0.9) * height, y1: (Math.max(...hy) + earW * 0.55) * height,
  };
  const sx = sh.map((p) => p.x), sy = sh.map((p) => p.y);
  const shoulderW = Math.max(...sx) - Math.min(...sx);
  const bottom = knees.length ? Math.max(...knees.map((p) => p.y)) : hips.length ? Math.max(...hips.map((p) => p.y)) + shoulderW : Math.max(...sy) + 2 * shoulderW;
  const torso = {
    x0: (Math.min(...sx) - shoulderW * 0.25) * width, x1: (Math.max(...sx) + shoulderW * 0.25) * width,
    y0: (Math.min(...sy) - shoulderW * 0.05) * height, y1: Math.min(1, bottom) * height,
  };
  return { head, torso };
}
