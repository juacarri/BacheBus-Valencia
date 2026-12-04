// SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
// Geometría cámara–calzada, traza GPS y agrupación de detecciones en baches.
const D2R = Math.PI / 180;

export function haversine(aLat, aLon, bLat, bLon) {
  const dLa = (bLat - aLat) * D2R, dLo = (bLon - aLon) * D2R;
  const s = Math.sin(dLa / 2) ** 2 + Math.cos(aLat * D2R) * Math.cos(bLat * D2R) * Math.sin(dLo / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(s)));
}
export function bearing(aLat, aLon, bLat, bLon) {
  const y = Math.sin((bLon - aLon) * D2R) * Math.cos(bLat * D2R);
  const x = Math.cos(aLat * D2R) * Math.sin(bLat * D2R) - Math.sin(aLat * D2R) * Math.cos(bLat * D2R) * Math.cos((bLon - aLon) * D2R);
  return (Math.atan2(y, x) / D2R + 360) % 360;
}
export function offset(lat, lon, north, east) {
  return [lat + north / 111320, lon + east / (111320 * Math.cos(lat * D2R))];
}

// Modelo pinhole con cabeceo deducido de la fila del horizonte.
export function camModel(s, W, H) {
  const f = (W / 2) / Math.tan(s.hfov * D2R / 2);
  return { W, H, f, cx: W / 2, cy: H / 2, yh: s.horizon * H, hc: s.camHeight };
}
// Punto de la calzada (x lateral a la derecha, z hacia delante, en metros) que ve el píxel (px, py).
export function ground(px, py, c) {
  const p = Math.atan((c.cy - c.yh) / c.f);
  const u = (px - c.cx) / c.f, v = (py - c.cy) / c.f;
  const den = v * Math.cos(p) + Math.sin(p);
  if (den <= 1e-3) return null;
  const t = c.hc / den;
  return { x: t * u, z: t * (Math.cos(p) - v * Math.sin(p)) };
}
export function measure(b, c) {
  const mx = (b.x1 + b.x2) / 2;
  const bl = ground(b.x1, b.y2, c), br = ground(b.x2, b.y2, c), mid = ground(mx, b.y2, c), top = ground(mx, b.y1, c);
  if (!bl || !br || !mid) return null;
  return { dist: mid.z, lat: mid.x, width: Math.abs(br.x - bl.x), length: top ? Math.max(0, top.z - mid.z) : null };
}

export function iou(a, b) {
  const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
  const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const i = ix * iy, u = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - i;
  return u > 0 ? i / u : 0;
}
const median = a => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };

// Traza GPS: fijaciones {t (ms epoch), lat, lon, acc, spd (m/s), hdg (°)}.
export class Track {
  constructor(fixes = []) { this.fixes = fixes; }
  add(f) {
    const prev = this.fixes[this.fixes.length - 1];
    if (f.hdg != null && !Number.isFinite(f.hdg)) f.hdg = null;
    if (f.spd != null && !Number.isFinite(f.spd)) f.spd = null;
    if (prev) {
      if (f.t <= prev.t) return;
      const d = haversine(prev.lat, prev.lon, f.lat, f.lon);
      if (f.hdg == null || !(f.spd > 1)) f.hdg = d >= 4 ? bearing(prev.lat, prev.lon, f.lat, f.lon) : prev.hdg;
      if (f.spd == null) f.spd = d / Math.max(0.001, (f.t - prev.t) / 1000);
    }
    this.fixes.push(f);
  }
  last() { return this.fixes[this.fixes.length - 1] || null; }
  at(t) {
    const F = this.fixes; if (!F.length) return null;
    let lo = 0, hi = F.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (F[m].t <= t) lo = m + 1; else hi = m; }
    if (lo === 0) return t >= F[0].t - 3000 ? { ...F[0] } : null;
    const a = F[lo - 1];
    if (lo === F.length) {
      const dt = (t - a.t) / 1000; if (dt > 6) return null;
      if (a.spd > 0.5 && a.hdg != null) {
        const h = a.hdg * D2R, d = a.spd * dt; const [la, lo2] = offset(a.lat, a.lon, d * Math.cos(h), d * Math.sin(h));
        return { ...a, lat: la, lon: lo2 };
      }
      return { ...a };
    }
    const b = F[lo], w = (t - a.t) / Math.max(1, b.t - a.t);
    return { t, lat: a.lat + (b.lat - a.lat) * w, lon: a.lon + (b.lon - a.lon) * w, acc: Math.max(a.acc || 0, b.acc || 0), spd: (a.spd || 0) + ((b.spd || 0) - (a.spd || 0)) * w, hdg: b.hdg != null ? b.hdg : a.hdg };
  }
  km() {
    let m = 0; const F = this.fixes;
    for (let i = 1; i < F.length; i++) if ((F[i].acc || 0) < 40) m += haversine(F[i - 1].lat, F[i - 1].lon, F[i].lat, F[i].lon);
    return m / 1000;
  }
}

export const SEV = ['Leve', 'Moderada', 'Grave'];
export function severity(p, s) {
  let lvl = p.width == null ? 1 : p.width >= s.sevHigh ? 2 : p.width >= s.sevMid ? 1 : 0;
  if (p.jolt != null) { if (p.jolt >= s.joltStrong) lvl = 2; else if (p.jolt >= s.jolt) lvl = Math.max(lvl, 1); }
  return lvl;
}

// Agrupa las detecciones de una ruta en baches: seguimiento entre fotogramas + proximidad geográfica.
export class Collector {
  constructor(s, routeId, reportClasses) {
    this.s = s; this.routeId = routeId; this.report = new Set(reportClasses); this.clusters = []; this.dets = 0; this.seq = 0;
  }
  addFrame(dets, meta) {
    const s = this.s, out = [];
    for (const d of dets) {
      if (d.score < s.conf || !this.report.has(d.cls)) continue;
      const m = measure(d, meta.cam);
      if (!m || m.dist < 1 || m.dist > s.maxDist || m.width < 0.05 || m.width > 3.5) continue;
      this.dets++;
      let geo = null;
      if (meta.pos) {
        if (meta.pos.hdg != null) {
          const h = meta.pos.hdg * D2R;
          geo = offset(meta.pos.lat, meta.pos.lon, m.dist * Math.cos(h) - m.lat * Math.sin(h), m.dist * Math.sin(h) + m.lat * Math.cos(h));
        } else geo = [meta.pos.lat, meta.pos.lon];
      }
      const box = { x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2 };
      let c = null, best = 0;
      for (const k of this.clusters) {
        let sc = 0;
        if (meta.t - k.lastT < 1500) {
          const o = iou(k.lastBox, box);
          if (o > 0.05) sc = 1 + o;
          else {
            const dc = Math.hypot((box.x1 + box.x2 - k.lastBox.x1 - k.lastBox.x2) / 2, (box.y1 + box.y2 - k.lastBox.y1 - k.lastBox.y2) / 2) / meta.cam.W;
            if (dc < 0.08 && box.y2 >= k.lastBox.y2 - 0.03 * meta.cam.H) sc = 0.5 + (0.08 - dc);
          }
        }
        if (!sc && geo && k.lat != null) {
          const dd = haversine(geo[0], geo[1], k.lat, k.lon);
          if (dd < s.clusterRadius) sc = 0.01 + 0.4 * (1 - dd / s.clusterRadius);
        }
        if (sc > best) { best = sc; c = k; }
      }
      if (!c) {
        c = { id: `${this.routeId}-${++this.seq}`, routeId: this.routeId, n: this.seq, hits: 0, scores: [], widths: [], lengths: [], lat: null, lon: null, wsum: 0, gpsAcc: null, firstT: meta.t, lastT: meta.t, lastBox: box, bestQ: 0, jolt: null, cls: d.cls };
        this.clusters.push(c);
      }
      c.hits++;
      c.scores.push(d.score); c.scores.sort((a, b) => b - a); c.scores.length = Math.min(c.scores.length, 5);
      c.maxScore = c.scores[0]; c.conf = c.scores.slice(0, 3).reduce((a, b) => a + b, 0) / Math.min(3, c.scores.length);
      if (geo) {
        const w = d.score / (1 + m.dist / 8);
        if (c.lat == null) { c.lat = geo[0]; c.lon = geo[1]; c.wsum = w; }
        else { c.lat = (c.lat * c.wsum + geo[0] * w) / (c.wsum + w); c.lon = (c.lon * c.wsum + geo[1] * w) / (c.wsum + w); c.wsum += w; }
        c.gpsAcc = meta.pos.acc != null ? Math.round(meta.pos.acc) : c.gpsAcc;
      }
      c.widths.push(m.width); if (c.widths.length > 15) c.widths.shift(); c.width = median(c.widths);
      if (m.length != null) { c.lengths.push(m.length); if (c.lengths.length > 15) c.lengths.shift(); c.length = median(c.lengths); }
      c.lastT = meta.t; c.lastBox = box;
      const q = d.score * (m.dist <= 18 ? 1 : 0.75);
      let isBest = false;
      if (meta.hasEvidence && q > c.bestQ + 0.01) {
        const others = (meta.allDets || []).filter(o => o !== d && o.score >= 0.25).map(o => ({ x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2, score: +o.score.toFixed(3), cls: o.cls }));
        Object.assign(c, { bestQ: q, frameIdx: meta.frameIdx, bestT: meta.t, videoT: meta.videoT ?? null, bestBox: box, bestDist: m.dist, frameW: meta.cam.W, frameH: meta.cam.H, cls: d.cls, roi: meta.roi || null, others });
        isBest = true;
      }
      out.push({ c, isBest });
    }
    return out;
  }
  applyJolt(lat, lon, peak) {
    if (peak == null) return;
    for (const c of this.clusters) if (c.lat != null && haversine(lat, lon, c.lat, c.lon) < 5) c.jolt = Math.max(c.jolt || 0, peak);
  }
}
