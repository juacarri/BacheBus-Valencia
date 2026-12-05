// SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
// Worker de inferencia: ONNX Runtime Web (WebGPU o WASM), preprocesado letterbox, decodificación YOLO
// y generación de las imágenes de evidencia. Corre fuera del hilo principal para no bloquear la interfaz.
import { analyse, roadLuma } from './filters.js';
let ort = null, session = null, inName = '', outName = '', inH = 384, inW = 640, ep = '';
let cv = null, cx = null;

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'init') { await init(m); self.postMessage({ id: m.id, ep, inputHW: [inH, inW] }); }
    else if (m.type === 'frame') { const r = await frame(m); self.postMessage({ id: m.id, ...r }); }
  } catch (err) {
    try { m.bitmap && m.bitmap.close(); } catch { /* ignore */ }
    self.postMessage({ id: m.id, error: String((err && err.message) || err) });
  }
};

function configure(vendor) {
  ort.env.wasm.wasmPaths = vendor;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
}

async function init(m) {
  [inH, inW] = m.inputHW;
  const resp = await fetch(m.model);
  if (!resp.ok) throw new Error('No se pudo descargar el modelo (' + resp.status + ')');
  const buf = new Uint8Array(await resp.arrayBuffer());
  if (m.pref !== 'wasm' && 'gpu' in navigator) {
    try {
      ort = await import(m.vendor + 'ort.webgpu.min.mjs');
      configure(m.vendor);
      session = await ort.InferenceSession.create(buf, { executionProviders: ['webgpu'], graphOptimizationLevel: 'all' });
      ep = 'WebGPU';
    } catch (err) { session = null; }
  }
  if (!session) {
    ort = await import(m.vendor + 'ort.wasm.min.mjs');
    configure(m.vendor);
    session = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    ep = 'WASM' + (ort.env.wasm.numThreads > 1 ? ' ×' + ort.env.wasm.numThreads : '');
  }
  inName = session.inputNames[0]; outName = session.outputNames[0];
  cv = new OffscreenCanvas(inW, inH); cx = cv.getContext('2d', { willReadFrequently: true });
  await session.run({ [inName]: new ort.Tensor('float32', new Float32Array(3 * inH * inW), [1, 3, inH, inW]) });
}

function nms(c, thr) {
  c.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const d of c) {
    let ok = true;
    for (const k of keep) {
      if (k.cls !== d.cls) continue;
      const ix = Math.max(0, Math.min(k.x2, d.x2) - Math.max(k.x1, d.x1)), iy = Math.max(0, Math.min(k.y2, d.y2) - Math.max(k.y1, d.y1));
      const i = ix * iy, u = (k.x2 - k.x1) * (k.y2 - k.y1) + (d.x2 - d.x1) * (d.y2 - d.y1) - i;
      if (u > 0 && i / u > thr) { ok = false; break; }
    }
    if (ok) keep.push(d);
    if (keep.length >= 100) break;
  }
  return keep;
}

// Admite salida de extremo a extremo [1,N,6] (YOLO26: x1,y1,x2,y2,score,clase)
// y salida clásica [1,4+nc,N] (YOLOv8/11: cx,cy,w,h + puntuaciones) con NMS.
function decode(t, thr) {
  const d = t.data, dims = t.dims, out = [];
  if (dims.length === 3 && dims[2] === 6) {
    for (let i = 0; i < dims[1]; i++) {
      const o = i * 6, sc = d[o + 4];
      if (sc >= thr) out.push({ x1: d[o], y1: d[o + 1], x2: d[o + 2], y2: d[o + 3], score: sc, cls: Math.round(d[o + 5]) });
    }
    return out;
  }
  const C = dims[1], N = dims[2], nc = C - 4;
  for (let i = 0; i < N; i++) {
    let best = 0, bc = 0;
    for (let k = 0; k < nc; k++) { const v = d[(4 + k) * N + i]; if (v > best) { best = v; bc = k; } }
    if (best < thr) continue;
    const x = d[i], y = d[N + i], w = d[2 * N + i], h = d[3 * N + i];
    out.push({ x1: x - w / 2, y1: y - h / 2, x2: x + w / 2, y2: y + h / 2, score: best, cls: bc });
  }
  return nms(out, 0.5);
}

async function frame(m) {
  const bmp = m.bitmap, W = bmp.width, H = bmp.height, r = m.roi;
  const s = Math.min(inW / r.w, inH / r.h), nw = Math.round(r.w * s), nh = Math.round(r.h * s);
  const px = Math.floor((inW - nw) / 2), py = Math.floor((inH - nh) / 2);
  cx.fillStyle = 'rgb(114,114,114)'; cx.fillRect(0, 0, inW, inH);
  cx.drawImage(bmp, r.x, r.y, r.w, r.h, px, py, nw, nh);
  const px4 = cx.getImageData(0, 0, inW, inH).data, N = inW * inH, f = new Float32Array(3 * N);
  for (let i = 0, j = 0; i < N; i++, j += 4) { f[i] = px4[j] / 255; f[i + N] = px4[j + 1] / 255; f[i + 2 * N] = px4[j + 2] / 255; }
  const t0 = performance.now();
  const res = await session.run({ [inName]: new ort.Tensor('float32', f, [1, 3, inH, inW]) });
  const ms = performance.now() - t0;
  const dets = decode(res[outName], m.minScore).map(d => ({
    x1: Math.max(r.x, (d.x1 - px) / s + r.x), y1: Math.max(r.y, (d.y1 - py) / s + r.y),
    x2: Math.min(r.x + r.w, (d.x2 - px) / s + r.x), y2: Math.min(r.y + r.h, (d.y2 - py) / s + r.y),
    score: d.score, cls: d.cls
  })).filter(d => d.x2 - d.x1 > 2 && d.y2 - d.y1 > 2);
  // Filtros posteriores (marcas viales, tapas, formas rectas) sobre las detecciones candidatas.
  if (m.filters) {
    const road = roadLuma(px4);
    for (const d of dets) {
      if (d.score < m.conf || !m.reportCls.includes(d.cls)) continue;
      const a = analyse(bmp, d, m.filters, road);
      if (a.reason) d.rej = a.reason;
    }
  }

  let evidence = null, clean = null, dataset = null;
  const strong = dets.filter(d => d.score >= m.conf && m.reportCls.includes(d.cls) && !d.rej);
  // evidence: foto anotada para la persona; clean: recorte de calzada sin anotar, para revisar y reentrenar.
  if (m.wantEvidence && strong.length) { evidence = await renderEvidence(bmp, strong, m); clean = await roiJpeg(bmp, r, 0.88); }
  if (m.wantDataset && (dets.some(d => d.score >= 0.15) || m.forceNegative)) {
    const labels = dets.filter(d => d.score >= 0.25).map(d => [d.cls, ((d.x1 + d.x2) / 2 - r.x) / r.w, ((d.y1 + d.y2) / 2 - r.y) / r.h, (d.x2 - d.x1) / r.w, (d.y2 - d.y1) / r.h].map((v, i) => i ? v.toFixed(6) : v).join(' '));
    dataset = { jpeg: clean || await roiJpeg(bmp, r, 0.9), labels: labels.join('\n'), negative: !dets.some(d => d.score >= 0.15) };
  }
  bmp.close();
  return { dets, ms, evidence, clean, dataset, W, H, roi: r };
}

function roiJpeg(bmp, r, q) {
  const c = new OffscreenCanvas(r.w, r.h);
  c.getContext('2d').drawImage(bmp, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  return c.convertToBlob({ type: 'image/jpeg', quality: q });
}

async function renderEvidence(bmp, dets, m) {
  const W = bmp.width, H = bmp.height, sc = Math.min(1, 1280 / W), w = Math.round(W * sc), h = Math.round(H * sc);
  const c = new OffscreenCanvas(w, h), x = c.getContext('2d');
  x.drawImage(bmp, 0, 0, w, h);
  if (m.privacyY > 0) {
    const ph = Math.max(1, Math.round(m.privacyY * sc));
    const sm = new OffscreenCanvas(Math.max(1, Math.round(w / 28)), Math.max(1, Math.round(ph / 28)));
    sm.getContext('2d').drawImage(c, 0, 0, w, ph, 0, 0, sm.width, sm.height);
    x.imageSmoothingEnabled = false; x.drawImage(sm, 0, 0, sm.width, sm.height, 0, 0, w, ph); x.imageSmoothingEnabled = true;
  }
  const fs = Math.round(Math.max(14, w / 60));
  x.lineWidth = Math.max(2, w / 400); x.font = `700 ${fs}px system-ui, sans-serif`;
  for (const d of dets) {
    x.strokeStyle = '#ffd400'; x.strokeRect(d.x1 * sc, d.y1 * sc, (d.x2 - d.x1) * sc, (d.y2 - d.y1) * sc);
    const label = `${(m.names && m.names[d.cls]) || 'bache'} ${Math.round(d.score * 100)}%`;
    const tw = x.measureText(label).width + 12, ly = Math.max(fs + 8, d.y1 * sc);
    x.fillStyle = '#ffd400'; x.fillRect(d.x1 * sc, ly - fs - 8, tw, fs + 8);
    x.fillStyle = '#161616'; x.fillText(label, d.x1 * sc + 6, ly - 6);
  }
  return c.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
}
