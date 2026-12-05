// SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
// Filtros posteriores al detector para descartar falsos positivos típicos de la calzada urbana:
//  1. Marcas viales: demasiados píxeles blancos o amarillos de pintura dentro del recuadro.
//  2. Tapas de registro y alcantarillas: el contorno encaja en una elipse (un círculo visto en perspectiva),
//     buscada con RANSAC sobre los bordes de la imagen.
//  3. Objetos de contornos rectos (rejillas, tapas rectangulares, parches, bordes de marcas, raíles):
//     RANSAC secuencial de rectas; dos o más rectas largas y continuas delatan un objeto fabricado.
// Un bache real tiene un borde irregular: ni elipse limpia ni rectas largas.
const CROP = 96;
let cv = null, cx = null;
function canvas(w, h) {
  if (!cv) { cv = new OffscreenCanvas(w, h); cx = cv.getContext('2d', { willReadFrequently: true }); }
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  return cx;
}
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// Luminancia mediana de la calzada a partir de la imagen de entrada del modelo (sin el relleno gris).
export function roadLuma(rgba, step = 29) {
  const v = [];
  for (let i = 0; i < rgba.length; i += 4 * step) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    if (r === 114 && g === 114 && b === 114) continue;
    v.push(0.299 * r + 0.587 * g + 0.114 * b);
  }
  if (!v.length) return 110;
  v.sort((a, b) => a - b);
  return v[v.length >> 1];
}

export const FILTER_DEFAULTS = { markMax: 0.15, geom: true, ellTol: 0.07, ellCov: 0.85, ellFrac: 0.6, minLines: 2, markNb: 2, lineAbs: 10, lineInFrac: 0 };

// d: recuadro {x1,y1,x2,y2} en píxeles del fotograma. Devuelve {mark, ellCov, ellFrac, lines, reason}.
export function analyse(src, d, opts = {}, road = 110) {
  const o = { ...FILTER_DEFAULTS, ...opts };
  const bw = d.x2 - d.x1, bh = d.y2 - d.y1, mx = bw * 0.08, my = bh * 0.08;
  const X0 = Math.max(0, d.x1 - mx), Y0 = Math.max(0, d.y1 - my), X1 = Math.min(src.width, d.x2 + mx), Y1 = Math.min(src.height, d.y2 + my);
  const s = CROP / Math.max(X1 - X0, Y1 - Y0);
  const w = Math.max(12, Math.round((X1 - X0) * s)), h = Math.max(12, Math.round((Y1 - Y0) * s));
  const g = canvas(w, h);
  g.drawImage(src, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data;
  const ix0 = Math.round((d.x1 - X0) * s), iy0 = Math.round((d.y1 - Y0) * s), ix1 = Math.round((d.x2 - X0) * s), iy1 = Math.round((d.y2 - Y0) * s);
  const Y = new Float32Array(w * h), M = new Uint8Array(w * h), white = Math.max(150, road + 60);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, r = px[i], gg = px[i + 1], b = px[i + 2], l = 0.299 * r + 0.587 * gg + 0.114 * b;
    const hi = Math.max(r, gg, b), lo = Math.min(r, gg, b);
    Y[y * w + x] = l;
    M[y * w + x] = (l >= white && hi - lo <= 40) || (r >= 150 && gg >= 110 && b < 0.65 * gg && hi - lo >= 60 && l >= road + 30) ? 1 : 0;
  }
  let n = 0, mark = 0;
  for (let y = Math.max(1, iy0); y < Math.min(h - 1, iy1); y++) for (let x = Math.max(1, ix0); x < Math.min(w - 1, ix1); x++) {
    n++;
    const k = y * w + x;
    if (M[k] && M[k - 1] + M[k + 1] + M[k - w] + M[k + w] >= o.markNb) mark++; // descarta brillos sueltos de la textura
  }
  const res = { mark: n ? +(mark / n).toFixed(3) : 0, ellCov: 0, ellFrac: 0, lines: 0, reason: null };
  if (o.markMax != null && res.mark > o.markMax) { res.reason = 'marca_vial'; return res; }
  if (!o.geom) return res;

  // Bordes (Sobel) dentro del recorte.
  const mag = new Float32Array(w * h), GX = new Float32Array(w * h), GY = new Float32Array(w * h), vals = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const k = y * w + x;
    const gx = -Y[k - w - 1] - 2 * Y[k - 1] - Y[k + w - 1] + Y[k - w + 1] + 2 * Y[k + 1] + Y[k + w + 1];
    const gy = -Y[k - w - 1] - 2 * Y[k - w] - Y[k - w + 1] + Y[k + w - 1] + 2 * Y[k + w] + Y[k + w + 1];
    mag[k] = Math.hypot(gx, gy); GX[k] = gx; GY[k] = gy; vals.push(mag[k]);
  }
  vals.sort((a, b) => a - b);
  const thr = Math.max(60, vals[Math.floor(vals.length * 0.85)] || 0);
  let P = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const k = y * w + x; if (mag[k] >= thr) P.push([x, y, GX[k] / mag[k], GY[k] / mag[k]]); }
  if (P.length < 25) return res;
  if (P.length > 2000) { const st = P.length / 2000; P = Array.from({ length: 2000 }, (_, i) => P[Math.floor(i * st)]); }
  const rnd = rng(Math.round(d.x1 * 131 + d.y1 * 977 + bw * 7 + bh));

  const e = ellipseRansac(P, { x0: ix0, y0: iy0, x1: ix1, y1: iy1 }, o, rnd);
  res.ellCov = +e.cov.toFixed(3); res.ellFrac = +e.frac.toFixed(3);
  if (e.cov >= o.ellCov && e.frac >= o.ellFrac) { res.reason = 'tapa'; return res; }
  res.lines = lineRansac(P, ix1 - ix0, iy1 - iy0, rnd, o);
  if (res.lines >= o.minLines) res.reason = 'forma_recta';
  return res;
}

// Resuelve un sistema 4×4 por eliminación gaussiana con pivoteo parcial.
function solve4(M, v) {
  const A = M.map((r, i) => [...r, v[i]]);
  for (let c = 0; c < 4; c++) {
    let p = c; for (let r = c + 1; r < 4; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-9) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = c + 1; r < 4; r++) { const f = A[r][c] / A[c][c]; for (let k = c; k < 5; k++) A[r][k] -= f * A[c][k]; }
  }
  const x = [0, 0, 0, 0];
  for (let r = 3; r >= 0; r--) { let sum = A[r][4]; for (let k = r + 1; k < 4; k++) sum -= A[r][k] * x[k]; x[r] = sum / A[r][r]; }
  return x;
}

// Elipse de ejes paralelos a la imagen (cámara sin alabeo): A u² + C v² + D u + E v = 1, con 4 puntos por muestra.
function ellipseRansac(P, box, o, rnd) {
  const bw = Math.max(1, box.x1 - box.x0), bh = Math.max(1, box.y1 - box.y0), cxb = (box.x0 + box.x1) / 2, cyb = (box.y0 + box.y1) / 2;
  const U = P.map(([x, y, gx, gy]) => [(x - cxb) / bw, (y - cyb) / bh, gx, gy]), N = U.length;
  let best = { cov: 0, frac: 0 };
  for (let it = 0; it < 300; it++) {
    const idx = new Set(); while (idx.size < 4) idx.add(Math.floor(rnd() * N));
    const S = [...idx].map(i => U[i]);
    const sol = solve4(S.map(([u, v]) => [u * u, v * v, u, v]), [1, 1, 1, 1]);
    if (!sol) continue;
    const [A, C, D, E] = sol;
    if (!(A > 0 && C > 0)) continue;
    const eu = -D / (2 * A), ev = -E / (2 * C), K = 1 + D * D / (4 * A) + E * E / (4 * C);
    if (K <= 0) continue;
    const a = Math.sqrt(K / A), b = Math.sqrt(K / C);
    if (Math.abs(eu) > 0.25 || Math.abs(ev) > 0.25 || a < 0.3 || a > 0.75 || b < 0.3 || b > 0.75) continue;
    const A2 = a * bw, B2 = b * bh;
    const perim = Math.PI * (3 * (A2 + B2) - Math.sqrt((3 * A2 + B2) * (A2 + 3 * B2)));
    let inl = 0; const sec = new Uint8Array(24);
    for (const [u, v, gx, gy] of U) {
      const du = (u - eu) / a, dv = (v - ev) / b, r = Math.hypot(du, dv);
      if (Math.abs(r - 1) >= o.ellTol) continue;
      const nx = du / A2, ny = dv / B2, nn = Math.hypot(nx, ny) || 1;
      if (Math.abs(gx * nx + gy * ny) / nn < 0.85) continue; // el borde debe ir a lo largo del contorno de la elipse
      inl++; const k = Math.min(23, Math.floor((Math.atan2(dv, du) + Math.PI) / (2 * Math.PI) * 24)); if (sec[k] < 255) sec[k]++;
    }
    const cov = sec.reduce((t, c) => t + (c >= 2 ? 1 : 0), 0) / 24, frac = Math.min(1, inl / (0.9 * perim));
    if (cov + frac > best.cov + best.frac) best = { cov, frac };
  }
  return best;
}

// RANSAC secuencial de rectas: cuenta rectas largas y continuas (bordes de objetos fabricados).
// bw, bh: tamaño del recuadro en el recorte. Una recta cuenta si cruza al menos el 60 % del recuadro en su dirección.
function lineRansac(P, bw, bh, rnd, o) {
  let pts = P.slice(), lines = 0;
  const minIn = Math.max(10, Math.floor(o.lineInFrac * P.length));
  for (let k = 0; k < 4 && pts.length >= minIn; k++) {
    let best = null;
    for (let it = 0; it < 200; it++) {
      const p = pts[Math.floor(rnd() * pts.length)], q = pts[Math.floor(rnd() * pts.length)];
      const dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy);
      if (L < 6) continue;
      const nx = -dy / L, ny = dx / L, c = -(nx * p[0] + ny * p[1]);
      let cnt = 0; for (const r of pts) if (Math.abs(nx * r[0] + ny * r[1] + c) <= 1.2 && Math.abs(nx * r[2] + ny * r[3]) >= 0.92) cnt++;
      if (!best || cnt > best.cnt) best = { cnt, nx, ny, c, ux: dx / L, uy: dy / L };
    }
    if (!best || best.cnt < minIn) break;
    const inl = [], rest = [];
    for (const r of pts) (Math.abs(best.nx * r[0] + best.ny * r[1] + best.c) <= 1.2 && Math.abs(best.nx * r[2] + best.ny * r[3]) >= 0.92 ? inl : rest).push(r);
    // Tramo continuo más largo (huecos de como mucho 3 px): los bordes fabricados son continuos.
    const ts = inl.map(r => r[0] * best.ux + r[1] * best.uy).sort((p, q) => p - q);
    let ext = 0, st = ts[0], cnt = 1, bestCnt = 0;
    for (let i = 1; i <= ts.length; i++) {
      if (i < ts.length && ts[i] - ts[i - 1] <= 3) { cnt++; continue; }
      if (ts[i - 1] - st > ext) { ext = ts[i - 1] - st; bestCnt = cnt; }
      if (i < ts.length) { st = ts[i]; cnt = 1; }
    }
    const span = Math.abs(best.ux) * bw + Math.abs(best.uy) * bh;
    if (ext < Math.max(o.lineAbs, 0.6 * span) || bestCnt < 0.8 * ext) break; // recta corta, a trozos o sin borde nítido
    lines++; pts = rest;
  }
  return lines;
}
