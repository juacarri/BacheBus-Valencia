// SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
// Textos del aviso a Ocoval, canales de envío y exportaciones.
import { SEV } from './geo.js';
import { getBlob, putBlob } from './db.js';

export const OCOVAL_FORM = 'https://ocoval.es/?r=servicios/72horas';
const pad = n => String(n).padStart(2, '0');
export const fmtDate = t => { const d = new Date(t); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const fmtNum = (v, n = 1) => v == null ? '–' : Number(v).toLocaleString('es-ES', { minimumFractionDigits: n, maximumFractionDigits: n });
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const where = p => p.address || (p.lat != null ? `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}` : 'ubicación sin GPS');

export function mailFor(p, route, s) {
  const sev = SEV[p.sev];
  const subject = `Bache en calzada (${sev.toLowerCase()}) – ${where(p)}`;
  const L = [];
  L.push('Comunicación de incidencia en la vía pública – servicio 72 horas', '');
  L.push('Tipo: Pavimentos · bache en la calzada');
  L.push(`Ubicación: ${p.address ? p.address + ' (València)' : 'ver coordenadas'}`);
  if (p.lat != null) {
    L.push(`Coordenadas: ${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}${p.gpsAcc != null ? ` (precisión GPS ±${p.gpsAcc} m)` : ''}`);
    L.push(`Mapa: https://www.openstreetmap.org/?mlat=${p.lat.toFixed(6)}&mlon=${p.lon.toFixed(6)}#map=19/${p.lat.toFixed(6)}/${p.lon.toFixed(6)}`);
  }
  L.push('Calzada o acera: calzada (detectado desde el carril de circulación)');
  L.push(`Severidad estimada: ${sev}${p.width != null ? ` – anchura aparente ≈ ${fmtNum(p.width, 2)} m` : ''}${p.jolt != null && p.jolt >= s.jolt ? ` – impacto medido ${fmtNum(p.jolt, 1)} m/s²` : ''}`);
  L.push(`Confianza del detector: ${Math.round(p.conf * 100)} % (${p.hits} detecciones)`);
  L.push(`Detectado: ${fmtDate(p.bestT || p.firstT)} · fotograma n.º ${p.frameIdx ?? '–'}${route && route.name ? ' · ' + route.name : ''}`);
  L.push('');
  const contact = [s.reporterName, s.reporterEmail, s.reporterPhone].filter(Boolean).join(' · ');
  L.push(`Datos de contacto: ${contact || '(sin completar)'}`);
  L.push('');
  L.push('Nota: aviso generado con una herramienta de detección automática asistida por IA desde un vehículo en circulación (BacheBus). El remitente ha revisado la imagen y los datos antes de enviarlo. Las medidas son estimaciones a partir de la imagen.');
  return { to: s.ocovalEmail, subject, body: L.join('\n') };
}

export function mailtoHref(m) {
  return `mailto:${encodeURIComponent(m.to)}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body.replace(/\n/g, '\r\n'))}`;
}

// Recorte alrededor del bache a partir de la foto completa guardada.
export async function cropFor(p) {
  const key = p.id + ':crop';
  const have = await getBlob(key); if (have) return have;
  const full = await getBlob(p.id + ':full'); if (!full || !p.bestBox) return null;
  const bmp = await createImageBitmap(full);
  const k = bmp.width / (p.frameW || bmp.width), b = p.bestBox;
  const bw = (b.x2 - b.x1) * k, bh = (b.y2 - b.y1) * k, cxm = (b.x1 + b.x2) / 2 * k, cym = (b.y1 + b.y2) / 2 * k;
  const w = Math.min(bmp.width, Math.max(320, bw * 2.6)), h = Math.min(bmp.height, Math.max(240, bh * 3.2, w * 0.62));
  const x0 = Math.max(0, Math.min(bmp.width - w, cxm - w / 2)), y0 = Math.max(0, Math.min(bmp.height - h, cym - h / 2));
  const c = document.createElement('canvas'); c.width = Math.round(w); c.height = Math.round(h);
  c.getContext('2d').drawImage(bmp, x0, y0, w, h, 0, 0, c.width, c.height); bmp.close();
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.88));
  if (blob) await putBlob(key, blob, p.routeId);
  return blob;
}

export const b64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
export const dataUrl = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });

export async function attachmentsFor(p) {
  const out = [], crop = await cropFor(p), full = await getBlob(p.id + ':full');
  if (crop) out.push({ name: `bache-${p.n}-detalle.jpg`, blob: crop });
  if (full) out.push({ name: `bache-${p.n}-fotograma-${p.frameIdx ?? 0}.jpg`, blob: full });
  return out;
}

export async function sendViaRelay(p, route, s) {
  const m = mailFor(p, route, s), atts = await attachmentsFor(p);
  const body = { subject: m.subject, body: m.body, replyTo: s.reporterEmail || undefined, lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6), attachments: [] };
  for (const a of atts) body.attachments.push({ filename: a.name, contentType: 'image/jpeg', data: await b64(a.blob) });
  const r = await fetch(s.relayUrl.replace(/\/+$/, '') + '/send', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + s.relayToken }, body: JSON.stringify(body)
  });
  let j = null; try { j = await r.json(); } catch { /* ignore */ }
  if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || ('HTTP ' + r.status));
  return j;
}

export async function shareWithPhotos(p, route, s) {
  const m = mailFor(p, route, s), atts = await attachmentsFor(p);
  const files = atts.map(a => new File([a.blob], a.name, { type: 'image/jpeg' }));
  const data = { title: m.subject, text: `Para: ${m.to}\nAsunto: ${m.subject}\n\n${m.body}`, files };
  if (!navigator.canShare || !navigator.canShare(data)) throw new Error('Este navegador no puede compartir archivos');
  await navigator.share(data);
}

export function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

const csvCell = v => { const t = String(v ?? ''); return /[";\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
export function toCSV(ps) {
  const head = ['id', 'fecha', 'lat', 'lon', 'direccion', 'severidad', 'anchura_m', 'confianza_pct', 'detecciones', 'fotograma', 'impacto_ms2', 'estado'];
  const rows = ps.map(p => [p.n, fmtDate(p.bestT || p.firstT), p.lat?.toFixed(6), p.lon?.toFixed(6), p.address, SEV[p.sev], p.width?.toFixed(2), Math.round(p.conf * 100), p.hits, p.frameIdx, p.jolt?.toFixed(1), p.status]);
  return '﻿' + [head, ...rows].map(r => r.map(csvCell).join(';')).join('\n');
}
export function toGeoJSON(route, ps) {
  const feats = ps.filter(p => p.lat != null).map(p => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [+p.lon.toFixed(7), +p.lat.toFixed(7)] }, properties: { id: p.n, fecha: new Date(p.bestT || p.firstT).toISOString(), direccion: p.address || null, severidad: SEV[p.sev], anchura_m: p.width, confianza: +p.conf.toFixed(3), detecciones: p.hits, fotograma: p.frameIdx, impacto_ms2: p.jolt, estado: p.status } }));
  const tr = (route.track || []).map(f => [+f.lon.toFixed(7), +f.lat.toFixed(7)]);
  if (tr.length > 1) feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: tr }, properties: { tipo: 'ruta', nombre: route.name } });
  return JSON.stringify({ type: 'FeatureCollection', features: feats });
}
export async function toHTML(route, ps) {
  const rows = [];
  for (const p of ps) {
    const crop = await cropFor(p); const img = crop ? await dataUrl(crop) : '';
    rows.push(`<tr><td>${p.n}</td><td>${img ? `<img src="${img}" alt="">` : ''}</td><td><b>${esc(SEV[p.sev])}</b><br>≈ ${esc(fmtNum(p.width, 2))} m</td><td>${Math.round(p.conf * 100)} %<br>${p.hits} det.</td><td>${esc(where(p))}${p.lat != null ? `<br><a href="https://www.openstreetmap.org/?mlat=${p.lat.toFixed(6)}&mlon=${p.lon.toFixed(6)}#map=19/${p.lat.toFixed(6)}/${p.lon.toFixed(6)}">mapa</a>` : ''}</td><td>${esc(fmtDate(p.bestT || p.firstT))}<br>fotograma ${esc(p.frameIdx)}</td><td>${esc(p.status)}</td></tr>`);
  }
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Informe de baches – ${esc(route.name)}</title><style>body{font:15px/1.45 system-ui,sans-serif;margin:24px;color:#161616}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:8px;text-align:left;vertical-align:top}img{width:200px;border-radius:6px}h1{font-size:28px}</style></head><body><h1>Informe de baches – ${esc(route.name)}</h1><p>${esc(fmtDate(route.start))} · ${esc(fmtNum(route.km, 1))} km · ${ps.length} baches. Severidad y medidas estimadas a partir de la imagen; confianza = puntuación del detector.</p><table><thead><tr><th>#</th><th>Imagen</th><th>Severidad</th><th>Confianza</th><th>Ubicación</th><th>Detectado</th><th>Estado</th></tr></thead><tbody>${rows.join('')}</tbody></table></body></html>`;
}

export async function datasetZip(route, items, negatives) {
  const enc = new TextEncoder(), files = {};
  const u8 = async b => new Uint8Array(await b.arrayBuffer());
  for (const it of items) {
    files[`images/${it.id}.jpg`] = [await u8(it.jpeg), { level: 0 }];
    files[`labels/${it.id}.txt`] = enc.encode(it.labels || '');
  }
  for (const n of negatives) files[`revisar_falsos_positivos/${n.name}`] = [await u8(n.blob), { level: 0 }];
  files['data.yaml'] = enc.encode('# Recortes de calzada de BacheBus (ruta ' + route.name + ')\npath: .\ntrain: images\nval: images\nnames:\n  0: bache\n');
  files['LEEME.txt'] = enc.encode('Las etiquetas son predicciones del modelo (pre-etiquetado). Revísalas en CVAT o Label Studio antes de reentrenar.\nLa carpeta revisar_falsos_positivos contiene fotos que el usuario descartó: etiqueta en ellas marcas viales, tapas, sombras, etc. si usas clases negativas.\n');
  return new Blob([window.fflate.zipSync(files)], { type: 'application/zip' });
}

// Ejemplo de entrenamiento a partir de la revisión de una persona: recorte limpio de la calzada alrededor
// del bache, con las demás detecciones no revisadas tapadas en gris (para no enseñar etiquetas dudosas).
export async function buildFeedback(p, device, modelVersion) {
  const clean = await getBlob(p.id + ':clean');
  if (!clean || !p.roi || !p.bestBox || !p.verdict) return null;
  const bmp = await createImageBitmap(clean), k = bmp.width / p.roi.w;
  const tr = b => ({ x1: (b.x1 - p.roi.x) * k, y1: (b.y1 - p.roi.y) * k, x2: (b.x2 - p.roi.x) * k, y2: (b.y2 - p.roi.y) * k });
  const bx = tr(p.bestBox), bw = bx.x2 - bx.x1, bh = bx.y2 - bx.y1;
  const cw = Math.round(Math.min(bmp.width, Math.max(512, bw * 3))), ch = Math.round(Math.min(bmp.height, Math.max(320, bh * 3)));
  const x0 = Math.max(0, Math.min(bmp.width - cw, (bx.x1 + bx.x2) / 2 - cw / 2)), y0 = Math.max(0, Math.min(bmp.height - ch, (bx.y1 + bx.y2) / 2 - ch / 2));
  const c = document.createElement('canvas'); c.width = cw; c.height = ch;
  const g = c.getContext('2d'); g.drawImage(bmp, x0, y0, cw, ch, 0, 0, cw, ch);
  g.fillStyle = 'rgb(114,114,114)';
  for (const o of p.others || []) {
    const ob = tr(o), ix = Math.max(0, Math.min(ob.x2, bx.x2) - Math.max(ob.x1, bx.x1)), iy = Math.max(0, Math.min(ob.y2, bx.y2) - Math.max(ob.y1, bx.y1));
    const io = ix * iy / ((ob.x2 - ob.x1) * (ob.y2 - ob.y1) + bw * bh - ix * iy);
    if (io > 0.3) continue;
    const px = (ob.x2 - ob.x1) * 0.08, py = (ob.y2 - ob.y1) * 0.08;
    g.fillRect(ob.x1 - px - x0, ob.y1 - py - y0, ob.x2 - ob.x1 + 2 * px, ob.y2 - ob.y1 + 2 * py);
  }
  g.drawImage(bmp, bx.x1, bx.y1, bw, bh, bx.x1 - x0, bx.y1 - y0, bw, bh);
  bmp.close();
  const jpeg = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.88));
  const cl = v => Math.min(1, Math.max(0, v));
  return {
    id: `${device}-${p.id}`, device, verdict: p.verdict, reason: p.reason || '',
    box: [cl(((bx.x1 + bx.x2) / 2 - x0) / cw), cl(((bx.y1 + bx.y2) / 2 - y0) / ch), cl(bw / cw), cl(bh / ch)].map(v => +v.toFixed(5)),
    lat: +p.lat.toFixed(5), lon: +p.lon.toFixed(5), score: +(p.maxScore || p.conf).toFixed(3), hits: p.hits,
    model: modelVersion, t: p.bestT || p.firstT, image: await b64(jpeg)
  };
}
