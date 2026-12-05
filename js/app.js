// SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
// BacheBus València – controlador de la interfaz.
import { loadSettings, saveSettings, DEFAULTS, SCHEMA } from './settings.js';
import { put, get, all, putMany, byRoute, putBlob, getBlob, deleteRoute } from './db.js';
import { Track, Collector, camModel, severity, haversine, SEV } from './geo.js';
import { Detector } from './detector.js';
import { mailFor, mailtoHref, cropFor, sendViaRelay, shareWithPhotos, attachmentsFor, download, toCSV, toGeoJSON, toHTML, datasetZip, buildFeedback, fmtDate, fmtNum, esc, where, OCOVAL_FORM } from './report.js';
import { loadBoundary, insideValencia, boundaryLatLngs } from './geofence.js';

{
const $ = (s, el = document) => el.querySelector(s);
let S = loadSettings();
let MODEL = null, READY = null;
const det = new Detector();

// ---------- utilidades de interfaz ----------
const dlg = $('#dlg');
$('#dlg-x').addEventListener('click', () => dlg.close());
function modal(title, html, buttons = []) {
  $('#dlg-t').textContent = title; $('#dlg-b').innerHTML = html;
  const f = $('#dlg-f'); f.innerHTML = '';
  const close = () => dlg.open && dlg.close();
  for (const b of buttons) {
    const el = b.href ? document.createElement('a') : document.createElement('button');
    if (b.href) { el.href = b.href; if (b.blank) { el.target = '_blank'; el.rel = 'noopener'; } }
    el.className = 'btn ' + (b.cls || ''); el.textContent = b.t;
    if (b.fn) el.addEventListener('click', ev => b.fn(close, ev));
    f.appendChild(el);
  }
  if (!dlg.open) dlg.showModal();
  return { close, body: $('#dlg-b') };
}
let toastT = 0;
function toast(msg, ms = 3500) {
  if ($('#v-live').hidden) {
    const el = document.createElement('div'); el.className = 'toast'; el.style.position = 'fixed'; el.style.zIndex = 99; el.textContent = msg;
    document.body.appendChild(el); setTimeout(() => el.remove(), ms); return;
  }
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, ms);
}
function chip(id, text, ok) { const c = $('#' + id); c.textContent = text; c.style.borderColor = ok === false ? 'var(--grave)' : ok ? 'var(--ok)' : ''; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pad = n => String(n).padStart(2, '0');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// ---------- modelo ----------
async function loadModel() {
  try {
    const r = await fetch('model/model.json'); MODEL = await r.json();
    chip('st-model', `Modelo: ${MODEL.name}`);
    const info = await det.init(MODEL, S.backend);
    chip('st-ep', `Motor: ${info.ep} · listo`, true);
    return true;
  } catch (e) {
    chip('st-model', 'Modelo: error – ' + e.message, false);
    throw e;
  }
}
READY = loadModel();
// Configuración de quien publica la app (servidor de revisiones) y límite municipal de València.
let DEVICE = '';
try { DEVICE = localStorage.getItem('bachebus.device') || ''; if (!DEVICE) { DEVICE = 'd' + Math.random().toString(36).slice(2, 12); localStorage.setItem('bachebus.device', DEVICE); } } catch { DEVICE = 'd' + Math.random().toString(36).slice(2, 12); }
const CONFIG = fetch('config.json').then(r => r.ok ? r.json() : {}).catch(() => ({})).then(c => {
  for (const k of ['feedbackUrl', 'feedbackKey']) if (!S[k] && c[k]) S[k] = c[k];
  return c;
});
const BOUNDARY = loadBoundary().catch(() => null);
READY.catch(() => {});
chip('st-secure', window.isSecureContext ? 'HTTPS ✓ cámara y GPS disponibles' : 'Sin HTTPS: el navegador bloqueará cámara y GPS', window.isSecureContext);

// ---------- navegación ----------
const VIEWS = ['inicio', 'video', 'resumen', 'historial', 'ajustes'];
function route() {
  const h = decodeURIComponent(location.hash.slice(1)) || 'inicio';
  let v = h, arg = null;
  if (h.startsWith('resumen-')) { v = 'resumen'; arg = h.slice(8); }
  if (!VIEWS.includes(v)) v = 'inicio';
  for (const x of VIEWS) $('#v-' + x).hidden = x !== v;
  document.querySelectorAll('.nav a').forEach(a => a.classList.toggle('on', a.dataset.v === v || (v === 'resumen' && a.dataset.v === 'historial')));
  if (v === 'resumen') showSummary(arg);
  if (v === 'historial') renderHistory();
  if (v === 'ajustes') renderSettings();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

// ---------- capa de cámara / análisis ----------
const vid = $('#vid'), ov = $('#ov'), stage = $('#stage');
const LV = { mode: null, running: false, stream: null, watch: null, wake: null, track: new Track(), collector: null, routeId: null, frameIdx: 0, t0: 0, cam: null, fps: 0, lastFrame: 0, lastNeg: 0, motion: [], last: null, video: { file: null, gpx: null }, loop: null, autosave: 0, hud: 0, errors: 0 };

function videoRect() {
  const vw = vid.videoWidth, vh = vid.videoHeight; if (!vw || !vh) return null;
  const cw = stage.clientWidth, ch = stage.clientHeight, sc = Math.min(cw / vw, ch / vh);
  return { x: (cw - vw * sc) / 2, y: (ch - vh * sc) / 2, w: vw * sc, h: vh * sc };
}
function roiFor(W, H) {
  const y0 = clamp(Math.round((S.horizon - 0.02) * H), 0, H - 32), y1 = clamp(Math.round(S.bottom * H), y0 + 32, H);
  return { x: 0, y: y0, w: W, h: y1 - y0 };
}
function placeHandles() {
  const r = videoRect(); if (!r) return;
  $('#h-hor').style.top = (r.y + S.horizon * r.h) + 'px';
  $('#h-bot').style.top = (r.y + S.bottom * r.h) + 'px';
}
function drawOverlay() {
  const dpr = window.devicePixelRatio || 1, cw = stage.clientWidth, ch = stage.clientHeight;
  if (ov.width !== Math.round(cw * dpr) || ov.height !== Math.round(ch * dpr)) { ov.width = Math.round(cw * dpr); ov.height = Math.round(ch * dpr); }
  const g = ov.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, cw, ch);
  const r = videoRect(); if (!r) return;
  const yT = r.y + Math.max(0, S.horizon - 0.02) * r.h, yB = r.y + S.bottom * r.h;
  g.fillStyle = 'rgba(0,0,0,.38)'; g.fillRect(r.x, r.y, r.w, yT - r.y); g.fillRect(r.x, yB, r.w, r.y + r.h - yB);
  if (LV.running) { g.strokeStyle = 'rgba(79,210,255,.6)'; g.setLineDash([8, 6]); g.lineWidth = 1.5; g.beginPath(); g.moveTo(r.x, r.y + S.horizon * r.h); g.lineTo(r.x + r.w, r.y + S.horizon * r.h); g.stroke(); g.setLineDash([]); }
  const L = LV.last; if (!L || !MODEL) return;
  const k = r.w / L.W;
  g.font = '700 15px system-ui, sans-serif';
  for (const d of L.dets) {
    if (d.score < S.conf || !MODEL.reportClasses.includes(d.cls)) continue;
    const x = r.x + d.x1 * k, y = r.y + d.y1 * k, w = (d.x2 - d.x1) * k, h = (d.y2 - d.y1) * k;
    if (d.rej) { // descartada por los filtros: discontinua y con el motivo
      g.setLineDash([6, 5]); g.strokeStyle = 'rgba(79,210,255,.85)'; g.lineWidth = 2; g.strokeRect(x, y, w, h); g.setLineDash([]);
      g.fillStyle = 'rgba(79,210,255,.9)'; g.fillText({ marca_vial: 'marca', tapa: 'tapa', forma_recta: 'recto' }[d.rej] || 'no', x + 4, y + h - 5);
      continue;
    }
    const good = d.score >= S.minConf;
    g.strokeStyle = good ? '#ffd400' : 'rgba(255,255,255,.55)'; g.lineWidth = good ? 3 : 1.5; g.strokeRect(x, y, w, h);
    const t = `${Math.round(d.score * 100)}%`, tw = g.measureText(t).width + 10;
    g.fillStyle = good ? '#ffd400' : 'rgba(255,255,255,.75)'; g.fillRect(x, y - 20, tw, 20); g.fillStyle = '#161616'; g.fillText(t, x + 5, y - 5);
  }
}
const ro = new ResizeObserver(() => { placeHandles(); drawOverlay(); });
ro.observe(stage);
vid.addEventListener('loadedmetadata', () => { placeHandles(); drawOverlay(); });

for (const h of [$('#h-hor'), $('#h-bot')]) {
  h.addEventListener('pointerdown', e => { h.setPointerCapture(e.pointerId); h.dataset.drag = '1'; });
  h.addEventListener('pointermove', e => {
    if (!h.dataset.drag) return;
    const r = videoRect(); if (!r) return;
    const y = e.clientY - stage.getBoundingClientRect().top, f = clamp((y - r.y) / r.h, 0.05, 1);
    if (h.dataset.k === 'horizon') S.horizon = +clamp(f, 0.05, S.bottom - 0.12).toFixed(3);
    else S.bottom = +clamp(f, S.horizon + 0.12, 1).toFixed(3);
    placeHandles(); drawOverlay();
  });
  const end = () => { if (h.dataset.drag) { delete h.dataset.drag; saveSettings(S); } };
  h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end);
}

function onMotion(e) {
  const a = e.acceleration; let v = null;
  if (a && a.x != null) v = Math.hypot(a.x, a.y, a.z);
  else { const g = e.accelerationIncludingGravity; if (g && g.x != null) v = Math.abs(Math.hypot(g.x, g.y, g.z) - 9.81); }
  if (v == null) return;
  const t = Date.now(); LV.motion.push([t, v]);
  while (LV.motion.length && t - LV.motion[0][0] > 4000) LV.motion.shift();
}
function motionPeak(t) { let m = null; for (const [tt, v] of LV.motion) if (tt >= t - 2000 && tt <= t + 300) m = Math.max(m ?? 0, v); return m; }
function onFix(p) {
  const c = p.coords;
  LV.track.add({ t: p.timestamp || Date.now(), lat: c.latitude, lon: c.longitude, acc: c.accuracy, spd: c.speed, hdg: c.heading });
  if (!LV.outsideWarned && c.accuracy < 50 && !insideValencia(c.latitude, c.longitude)) { LV.outsideWarned = true; toast('Estás fuera del término municipal de València: los baches de esta zona no se podrán enviar.', 7000); }
  if (LV.running && LV.mode === 'live') { const pk = motionPeak(Date.now()); if (pk != null && pk >= 2) LV.collector.applyJolt(c.latitude, c.longitude, pk); }
}
async function wake() { try { if (navigator.wakeLock) LV.wake = await navigator.wakeLock.request('screen'); } catch { /* sin bloqueo de pantalla */ } }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && LV.running) { wake(); if (LV.mode === 'live') toast('La detección se pausa si la app pasa a segundo plano.'); }
});
window.addEventListener('beforeunload', e => { if (LV.running) { e.preventDefault(); e.returnValue = ''; } });

function stopSensors() {
  if (LV.watch != null) { navigator.geolocation.clearWatch(LV.watch); LV.watch = null; }
  if (LV.stream) { LV.stream.getTracks().forEach(t => t.stop()); LV.stream = null; }
  window.removeEventListener('devicemotion', onMotion);
  try { LV.wake && LV.wake.release(); } catch { /* ignore */ }
  LV.wake = null;
  clearInterval(LV.hud); clearInterval(LV.autosave);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
function closeLive() {
  stopSensors();
  vid.pause(); vid.srcObject = null;
  if (vid.src) { URL.revokeObjectURL(vid.src); vid.removeAttribute('src'); vid.load(); }
  $('#v-live').hidden = true; $('#v-live').classList.remove('run'); document.body.style.overflow = '';
}

async function openLive(mode) {
  LV.mode = mode; LV.last = null; LV.running = false;
  $('#v-live').hidden = false; document.body.style.overflow = 'hidden';
  $('#b-start').hidden = false; $('#b-stop').hidden = true; $('#b-cancel').hidden = false;
  $('#h-hor').hidden = false; $('#h-bot').hidden = false; $('#vprog').hidden = mode !== 'video';
  $('#b-start').textContent = mode === 'live' ? 'Iniciar ruta' : 'Iniciar análisis';
  $('#calib-msg').textContent = 'Arrastra la línea azul hasta el horizonte de la calzada y la naranja justo por encima del salpicadero o el limpiaparabrisas.';
  ['s-time', 's-km', 's-spd', 's-gps', 's-fps', 's-n'].forEach(id => { $('#' + id).textContent = id === 's-n' ? '0' : '–'; });
  if (mode === 'live') {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) { closeLive(); modal('No se puede usar la cámara', '<p>El navegador solo permite la cámara y el GPS en páginas servidas por HTTPS (o desde localhost). Abre BacheBus desde su dirección https.</p>', [{ t: 'Entendido', cls: 'pri', fn: c => c() }]); return; }
    try {
      LV.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
    } catch (e) {
      closeLive(); modal('Sin acceso a la cámara', `<p>No se pudo abrir la cámara trasera (${esc(e.name || e.message)}). Revisa el permiso de cámara del navegador para este sitio.</p>`, [{ t: 'Cerrar', cls: 'pri', fn: c => c() }]); return;
    }
    vid.srcObject = LV.stream; vid.play().catch(() => {});
    LV.track = new Track();
    if ('geolocation' in navigator) LV.watch = navigator.geolocation.watchPosition(onFix, err => {
      if (err.code === 1) toast('GPS: permiso denegado. Los baches no tendrán ubicación; podrás situarlos a mano en el mapa.', 7000);
      else if (err.code === 2) toast('GPS: posición no disponible por ahora.', 5000);
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
    else toast('Este dispositivo no ofrece GPS: los baches no tendrán ubicación.', 6000);
    window.addEventListener('devicemotion', onMotion);
    LV.hud = setInterval(hud, 1000);
  } else {
    vid.srcObject = null; vid.src = URL.createObjectURL(LV.video.file); vid.muted = true;
    await new Promise(r => { vid.onloadedmetadata = r; vid.onerror = r; });
    if (!vid.duration || !isFinite(vid.duration)) { closeLive(); modal('Vídeo no compatible', '<p>El navegador no puede leer este vídeo. Prueba con MP4 (H.264) o WebM.</p>', [{ t: 'Cerrar', cls: 'pri', fn: c => c() }]); return; }
    await seek(Math.min(1, vid.duration / 2));
    LV.track = LV.video.gpx || new Track();
  }
  placeHandles(); drawOverlay();
}

function seek(ts) {
  return new Promise(res => {
    let done = false; const fin = () => { if (!done) { done = true; vid.removeEventListener('seeked', fin); res(); } };
    vid.addEventListener('seeked', fin); setTimeout(fin, 4000); vid.currentTime = ts;
  });
}

async function startRun() {
  try { await READY; } catch { toast('El modelo no se ha podido cargar.'); return; }
  LV.routeId = 'r' + Date.now().toString(36);
  LV.collector = new Collector(S, LV.routeId, MODEL.reportClasses);
  LV.frameIdx = 0; LV.errors = 0; LV.lastNeg = 0; LV.cam = null; LV.running = true; LV.rej = {};
  $('#b-start').hidden = true; $('#b-cancel').hidden = true; $('#b-stop').hidden = false; $('#v-live').classList.add('run');
  $('#h-hor').hidden = true; $('#h-bot').hidden = true;
  if (LV.mode === 'live') {
    LV.t0 = Date.now();
    $('#calib-msg').textContent = 'Detectando. No manipules el móvil con el autobús en marcha.';
    await wake();
    LV.autosave = setInterval(() => persist(true), 20000);
    LV.loop = liveLoop();
  } else {
    const st = $('#f-vstart').value ? new Date($('#f-vstart').value).getTime() : (LV.video.file.lastModified || Date.now());
    LV.video.startEpoch = st + (parseFloat($('#f-voff').value) || 0) * 1000;
    LV.t0 = LV.video.startEpoch;
    $('#calib-msg').textContent = 'Analizando el vídeo…';
    LV.loop = videoLoop();
  }
}

async function processFrame(bmp, t, videoT) {
  const W = bmp.width, H = bmp.height;
  if (!LV.cam || LV.cam.W !== W || LV.cam.H !== H) LV.cam = camModel(S, W, H);
  const forceNegative = S.saveDataset && t - LV.lastNeg > 15000;
  const filters = { markMax: S.markMax >= 1 ? null : S.markMax, geom: !!S.geomFilter };
  const r = await det.detect(bmp, { roi: roiFor(W, H), conf: S.conf, minScore: 0.15, reportCls: MODEL.reportClasses, names: MODEL.names, wantEvidence: true, privacyY: S.privacy ? Math.max(0, (S.horizon - 0.03) * H) : 0, wantDataset: S.saveDataset, forceNegative, filters });
  const frameIdx = ++LV.frameIdx;
  const pos = LV.track.at(t);
  for (const d of r.dets) if (d.rej) LV.rej[d.rej] = (LV.rej[d.rej] || 0) + 1;
  const res = LV.collector.addFrame(r.dets.filter(d => !d.rej), { t, frameIdx, videoT, pos, cam: LV.cam, hasEvidence: !!r.evidence, roi: r.roi, allDets: r.dets });
  for (const { c, isBest } of res) if (isBest && r.evidence) {
    putBlob(c.id + ':full', r.evidence, LV.routeId).catch(() => {});
    if (r.clean) putBlob(c.id + ':clean', r.clean, LV.routeId).catch(() => {});
  }
  if (r.dataset) { put('dataset', { id: `${LV.routeId}-f${frameIdx}`, routeId: LV.routeId, jpeg: r.dataset.jpeg, labels: r.dataset.labels, negative: r.dataset.negative }).catch(() => {}); if (r.dataset.negative) LV.lastNeg = t; }
  LV.last = r; drawOverlay();
  const now = performance.now(); if (LV.lastFrame) { const f = 1000 / (now - LV.lastFrame); LV.fps = LV.fps ? LV.fps * 0.8 + f * 0.2 : f; } LV.lastFrame = now;
}

async function liveLoop() {
  LV.lastFrame = 0; LV.fps = 0;
  while (LV.running) {
    const t0 = performance.now();
    if (vid.readyState >= 2 && document.visibilityState === 'visible') {
      try { const bmp = await createImageBitmap(vid); await processFrame(bmp, Date.now(), null); LV.errors = 0; }
      catch (e) { LV.errors++; toast('Error de detección: ' + e.message); if (LV.errors > 8) { LV.running = false; break; } await sleep(800); }
    }
    await sleep(Math.max(0, 1000 / S.fps - (performance.now() - t0)));
  }
}

async function videoLoop() {
  LV.lastFrame = 0; LV.fps = 0;
  const dur = vid.duration, step = Math.max(0.05, S.videoStep), bar = $('#vprog i');
  for (let ts = 0; ts < dur && LV.running; ts += step) {
    await seek(ts);
    try { const bmp = await createImageBitmap(vid); await processFrame(bmp, LV.video.startEpoch + ts * 1000, ts); }
    catch (e) { toast('Error: ' + e.message); }
    bar.style.width = (100 * ts / dur).toFixed(1) + '%';
    $('#s-time').textContent = `${pad(Math.floor(ts / 60))}:${pad(Math.floor(ts % 60))}`;
    $('#s-fps').textContent = fmtNum(LV.fps, 1);
    $('#s-n').textContent = confirmedCount();
  }
  if (LV.running) finish();
}

const confirmedCount = () => LV.collector ? LV.collector.clusters.filter(c => c.hits >= S.minHits && c.conf >= S.minConf).length : 0;
function kmSince(t0) { let m = 0; const F = LV.track.fixes; for (let i = 1; i < F.length; i++) if (F[i].t >= t0 && (F[i].acc || 0) < 40) m += haversine(F[i - 1].lat, F[i - 1].lon, F[i].lat, F[i].lon); return m / 1000; }
function hud() {
  if (!LV.running) { const f = LV.track.last(); $('#s-gps').textContent = f ? '±' + Math.round(f.acc) + ' m' : 'buscando'; return; }
  const s = Math.floor((Date.now() - LV.t0) / 1000);
  $('#s-time').textContent = s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
  $('#s-km').textContent = fmtNum(kmSince(LV.t0), 1);
  const f = LV.track.last(), fresh = f && Date.now() - f.t < 5000;
  $('#s-spd').textContent = fresh && f.spd != null ? Math.round(f.spd * 3.6) : '–';
  $('#s-gps').textContent = fresh ? '±' + Math.round(f.acc) + ' m' : 'sin señal';
  $('#s-fps').textContent = fmtNum(LV.fps, 1);
  $('#s-n').textContent = confirmedCount();
}

function snapshot(partial) {
  const C = LV.collector, live = LV.mode === 'live';
  const end = live ? Date.now() : LV.video.startEpoch + vid.duration * 1000;
  const fixes = LV.track.fixes.filter(f => f.t >= LV.t0 - 5000 && f.t <= end + 5000);
  const route = {
    id: LV.routeId, mode: LV.mode, partial,
    name: live ? `Ruta del ${fmtDate(LV.t0)}` : `Vídeo ${LV.video.file.name}`,
    start: LV.t0, end, km: kmSince(LV.t0), frames: LV.frameIdx, dets: C.dets,
    ep: det.info && det.info.ep, model: MODEL.name, rejected: { ...LV.rej }, settings: { camHeight: S.camHeight, hfov: S.hfov, horizon: S.horizon, bottom: S.bottom, conf: S.conf },
    track: fixes.map(f => ({ t: f.t, lat: +f.lat.toFixed(7), lon: +f.lon.toFixed(7), acc: f.acc != null ? Math.round(f.acc) : null }))
  };
  const ps = C.clusters.map(c => {
    const p = { id: c.id, routeId: c.routeId, n: c.n, hits: c.hits, conf: c.conf, maxScore: c.maxScore, lat: c.lat, lon: c.lon, gpsAcc: c.gpsAcc, width: c.width ?? null, length: c.length ?? null, jolt: c.jolt, firstT: c.firstT, bestT: c.bestT ?? c.firstT, videoT: c.videoT ?? null, frameIdx: c.frameIdx ?? null, bestBox: c.bestBox || c.lastBox, frameW: c.frameW || (LV.cam && LV.cam.W), frameH: c.frameH || (LV.cam && LV.cam.H), bestDist: c.bestDist ?? null, cls: c.cls, roi: c.roi || null, others: c.others || [], confirmed: c.hits >= S.minHits && c.conf >= S.minConf, status: 'pendiente', selected: null, address: null, verdict: null, reason: null };
    p.sev = severity(p, S);
    return p;
  });
  return { route, ps };
}
async function persist(partial) {
  if (!LV.collector) return;
  const { route, ps } = snapshot(partial);
  await put('routes', route); await putMany('potholes', ps);
  return route;
}
async function finish() {
  if (!LV.running) return;
  LV.running = false; clearInterval(LV.autosave);
  $('#calib-msg').textContent = 'Guardando la ruta…';
  try { await Promise.race([LV.loop, sleep(4000)]); } catch { /* ignore */ }
  const route = await persist(false);
  closeLive();
  location.hash = '#resumen-' + route.id;
}

$('#b-start').addEventListener('click', () => {
  if (LV.mode === 'live') {
    try { const fs = document.documentElement.requestFullscreen?.(); if (fs) fs.then(() => screen.orientation?.lock?.('landscape')).catch(() => {}); } catch { /* opcional */ }
  }
  startRun();
});
$('#b-cancel').addEventListener('click', () => { LV.running = false; closeLive(); });
{
  const b = $('#b-stop'), fill = b.querySelector('i'); let tm = 0, t0 = 0, raf = 0;
  const step = () => { const p = Math.min(1, (performance.now() - t0) / 1200); fill.style.width = (p * 100) + '%'; if (p < 1) raf = requestAnimationFrame(step); };
  b.addEventListener('pointerdown', () => { t0 = performance.now(); raf = requestAnimationFrame(step); tm = setTimeout(() => { cancelAnimationFrame(raf); finish(); }, 1200); });
  const cancel = () => { clearTimeout(tm); cancelAnimationFrame(raf); fill.style.width = '0'; };
  b.addEventListener('pointerup', cancel); b.addEventListener('pointerleave', cancel); b.addEventListener('pointercancel', cancel);
  b.addEventListener('click', e => { if (e.detail === 0) modal('¿Finalizar?', '<p>Se detendrá la cámara y verás el resumen de baches.</p>', [{ t: 'Seguir', fn: c => c() }, { t: 'Finalizar', cls: 'pri', fn: c => { c(); finish(); } }]); });
}

$('#b-new').addEventListener('click', () => {
  try { if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') DeviceMotionEvent.requestPermission().catch(() => {}); } catch { /* iOS */ }
  openLive('live');
});

// ---------- vídeo grabado ----------
$('#b-video').addEventListener('click', () => { location.hash = '#video'; });
const toLocalInput = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
$('#f-video').addEventListener('change', e => {
  LV.video.file = e.target.files[0] || null; $('#b-vgo').disabled = !LV.video.file;
  if (LV.video.file && !LV.video.gpx) $('#f-vstart').value = toLocalInput(LV.video.file.lastModified || Date.now());
});
$('#f-gpx').addEventListener('change', async e => {
  const f = e.target.files[0]; LV.video.gpx = null;
  if (!f) { $('#gpx-info').textContent = 'Sin traza GPS.'; return; }
  try {
    const doc = new DOMParser().parseFromString(await f.text(), 'application/xml');
    const tr = new Track();
    for (const p of doc.querySelectorAll('trkpt, rtept')) {
      const tm = p.querySelector('time'); if (!tm) continue;
      tr.add({ t: Date.parse(tm.textContent.trim()), lat: parseFloat(p.getAttribute('lat')), lon: parseFloat(p.getAttribute('lon')), acc: 5, spd: null, hdg: null });
    }
    if (tr.fixes.length < 2) throw new Error('la traza no tiene puntos con hora');
    LV.video.gpx = tr;
    $('#gpx-info').textContent = `Traza con ${tr.fixes.length} puntos, de ${fmtDate(tr.fixes[0].t)} a ${fmtDate(tr.last().t)} (${fmtNum(tr.km(), 1)} km). Ajusta la hora de inicio si el vídeo no empieza con la traza.`;
    $('#f-vstart').value = toLocalInput(tr.fixes[0].t);
  } catch (err) { $('#gpx-info').textContent = 'No se pudo leer el GPX: ' + err.message; }
});
$('#b-vgo').addEventListener('click', () => { if (LV.video.file) openLive('video'); });

// ---------- resumen ----------
let SUM = null, MAP = null, LAYER = null, PLACING = null, THUMBS = [];
function sevColor(l) { return ['#8fb3c8', '#ffae1f', '#ff4b3a'][l]; }

async function showSummary(id) {
  const route = await get('routes', id);
  if (!route) { $('#r-title').textContent = 'Ruta no encontrada'; $('#plist').innerHTML = ''; $('#kpis').innerHTML = ''; return; }
  const ps = (await byRoute('potholes', id)).sort((a, b) => a.n - b.n);
  const reported = await all('reported'), now = Date.now();
  await BOUNDARY; await CONFIG;
  for (const p of ps) {
    p.sev = severity(p, S); p.prev = null; p.outside = p.lat != null && !insideValencia(p.lat, p.lon);
    p.confirmed = p.hits >= S.minHits && p.conf >= S.minConf;
    if (!p.confirmed && p.status === 'pendiente') p.selected = false;
    if (p.lat != null && p.status === 'pendiente') for (const r of reported) {
      if (r.potholeId !== p.id && now - r.t <= S.dedupDays * 864e5 && haversine(p.lat, p.lon, r.lat, r.lon) <= S.dedupRadius) { p.prev = r; break; }
    }
    if (p.selected == null) p.selected = p.confirmed && !p.prev && eligible(p);
    if (p.outside) p.selected = false;
  }
  SUM = { route, ps };
  $('#r-title').textContent = route.name + (route.partial ? ' (incompleta)' : '');
  const nOut = ps.filter(p => p.outside).length;
  const rj = route.rejected || {}, nRej = (rj.marca_vial || 0) + (rj.tapa || 0) + (rj.forma_recta || 0);
  $('#r-sub').textContent = `${fmtDate(route.start)} · motor ${route.ep || '–'} · ${route.model || ''}${nOut ? ` · ${nOut} fuera del término municipal de València (no se pueden enviar)` : ''}${nRej ? ` · detecciones descartadas por los filtros: ${rj.marca_vial || 0} marcas viales, ${rj.tapa || 0} tapas, ${rj.forma_recta || 0} formas rectas` : ''} · solo se dan por buenos los baches con confianza ≥ ${Math.round(S.minConf * 100)} %`;
  const conf = ps.filter(p => p.confirmed), dur = Math.max(0, Math.round((route.end - route.start) / 60000));
  const k = [[`${dur} min`, 'duración'], [fmtNum(route.km, 1), 'km'], [route.frames, 'fotogramas analizados'], [conf.length, 'baches confirmados'], [conf.filter(p => p.sev === 2).length, 'graves'], [ps.length - conf.length, 'dudosos']];
  $('#kpis').innerHTML = k.map(([v, l]) => `<div class="kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  renderList(); renderMap(); geocodeQueue(ps); fbBanner();
  for (const p of ps) if (p.verdict && !p.fbQueued) queueFeedback(p);
  flushFeedback();
}
const eligible = p => p.status === 'pendiente' && p.lat != null && !p.outside;

function visible(p) {
  if (!$('#fl-dud').checked && !p.confirmed) return false;
  if (!$('#fl-done').checked && p.status !== 'pendiente') return false;
  return true;
}
function renderList() {
  for (const u of THUMBS) URL.revokeObjectURL(u); THUMBS = [];
  const ps = SUM.ps.filter(visible);
  if (!ps.length) {
    $('#plist').innerHTML = `<div class="card"><h3>${SUM.ps.length ? 'No hay baches con estos filtros' : 'No se detectaron baches'}</h3><p class="mut">${SUM.ps.length ? 'Activa «Mostrar dudosos» para ver detecciones con pocas apariciones.' : 'Comprueba la calibración del horizonte y que la calzada quede dentro de la zona sin sombrear.'}</p></div>`;
  } else $('#plist').innerHTML = ps.map(card).join('');
  for (const p of ps) cropFor(p).then(b => { if (!b) return; const u = URL.createObjectURL(b); THUMBS.push(u); const el = document.querySelector(`#pc-${CSS.escape(p.id)} .th`); if (el) el.style.backgroundImage = `url("${u}")`; }).catch(() => {});
  updateSel();
}
function card(p) {
  const st = p.status === 'enviado' ? `<span class="chip" style="border-color:var(--ok)">Enviado ${esc(p.method === 'relay' ? 'automáticamente' : 'por el usuario')}</span>` : p.status === 'descartado' ? '<span class="chip">Descartado</span>' : !p.confirmed ? '<span class="chip">Dudoso</span>' : '';
  const canSend = eligible(p);
  const rv = p.verdict === 'si' ? 'Has confirmado que es un bache' : p.verdict === 'no' ? `Has indicado que no es un bache${p.reason ? ' (' + (REASONS[p.reason] || p.reason).toLowerCase() + ')' : ''}` : '';
  const vt = p.videoT != null ? ` · t=${pad(Math.floor(p.videoT / 60))}:${pad(Math.floor(p.videoT % 60))}` : '';
  return `<article class="pc sev${p.sev} ${p.selected && canSend ? 'sel' : ''} ${p.status !== 'pendiente' ? 'off' : ''}" id="pc-${esc(p.id)}" data-id="${esc(p.id)}">
    <input type="checkbox" data-a="sel" ${p.selected && canSend ? 'checked' : ''} ${canSend ? '' : 'disabled'} aria-label="Enviar el bache ${p.n} a Ocoval">
    <button class="th" data-a="photo" aria-label="Ver fotograma del bache ${p.n}"></button>
    <div>
      <h3>Bache ${p.n} <span class="chip sev sev${p.sev}">${SEV[p.sev]}</span> ${st}${p.outside ? ' <span class="chip" style="border-color:var(--grave)">Fuera de València</span>' : ''}</h3>
      <div class="meta"><span>Confianza <b>${Math.round(p.conf * 100)} %</b></span><span>Anchura ≈ <b>${fmtNum(p.width, 2)} m</b></span><span><b>${p.hits}</b> detecciones</span><span>Fotograma <b>${p.frameIdx ?? '–'}</b>${vt}</span>${p.jolt != null && p.jolt >= S.jolt ? `<span>Impacto <b>${fmtNum(p.jolt, 1)} m/s²</b></span>` : ''}</div>
      <div class="meta"><span class="addr">${esc(where(p))}</span>${p.gpsAcc != null ? `<span>GPS ±${p.gpsAcc} m</span>` : ''}<span>${esc(fmtDate(p.bestT || p.firstT))}</span></div>
      ${rv ? `<div class="meta"><span>${esc(rv)}${p.fbSent ? ' · compartido para mejorar el modelo ✓' : ''}</span></div>` : ''}
      ${p.prev ? `<div class="meta"><span style="color:var(--mod)">Ya se avisó de un bache a ${Math.round(haversine(p.lat, p.lon, p.prev.lat, p.prev.lon))} m el ${esc(fmtDate(p.prev.t))}</span></div>` : ''}
      <div class="acts2">
        <button class="btn" data-a="yes" aria-pressed="${p.verdict === 'si'}" ${p.verdict === 'si' ? 'style="border-color:var(--ok);color:#bff0d6"' : ''}>✓ Sí es un bache</button>
        <button class="btn" data-a="no" aria-pressed="${p.verdict === 'no'}" ${p.verdict === 'no' ? 'style="border-color:var(--grave);color:#ffd2cc"' : ''}>✗ No es un bache</button>
        <button class="btn" data-a="photo">Ver fotograma</button>
        ${p.lat == null ? '<button class="btn" data-a="place">Situar en el mapa</button>' : `<button class="btn" data-a="zoom">Ver en el mapa</button>`}
        <button class="btn" data-a="text">Texto del aviso</button>
      </div>
    </div></article>`;
}
function updateSel() {
  const n = SUM ? SUM.ps.filter(p => p.selected && eligible(p)).length : 0;
  $('#sel-n').textContent = n; $('#sel-dest').textContent = S.ocovalEmail;
  $('#b-send').disabled = !n; $('#b-send').textContent = n ? `Enviar ${n} a Ocoval` : 'Enviar a Ocoval';
}
const findP = id => SUM.ps.find(p => p.id === id);
async function saveP(p) { const { prev, outside, ...rest } = p; await put('potholes', rest); }
const REASONS = { tapa: 'Tapa, rejilla o alcantarilla', marca_vial: 'Marca vial (paso de cebra, flecha, «BUS»…)', parche: 'Parche o reparación', sombra: 'Sombra, mancha o charco', otro: 'Otra cosa' };
async function setVerdict(p, v, reason) {
  p.verdict = v; p.reason = v === 'no' ? (reason || 'otro') : null; p.fbSent = false; p.fbQueued = false;
  if (v === 'no' && p.status === 'pendiente') { p.status = 'descartado'; p.selected = false; }
  if (v === 'si' && p.status === 'descartado') { p.status = 'pendiente'; p.selected = p.confirmed && eligible(p) && !p.prev; }
  await saveP(p); renderList(); renderMap(); queueFeedback(p);
}

$('#plist').addEventListener('click', async e => {
  const b = e.target.closest('[data-a]'); if (!b || b.dataset.a === 'sel') return;
  const p = findP(b.closest('.pc').dataset.id); if (!p) return;
  const a = b.dataset.a;
  if (a === 'photo') {
    const full = await getBlob(p.id + ':full'); const u = full ? URL.createObjectURL(full) : '';
    const m = modal(`Bache ${p.n} · fotograma ${p.frameIdx ?? '–'}`, u ? `<img src="${u}" alt="Fotograma con el bache ${p.n} recuadrado"><p class="mut" style="margin-top:8px">${esc(SEV[p.sev])} · confianza ${Math.round(p.conf * 100)} % · ${esc(where(p))}${p.bestDist != null ? ` · a ${fmtNum(p.bestDist, 0)} m del autobús` : ''}</p>` : '<p>Sin imagen guardada.</p>', [{ t: 'Cerrar', cls: 'pri', fn: c => c() }]);
    dlg.addEventListener('close', () => u && URL.revokeObjectURL(u), { once: true }); void m;
  } else if (a === 'yes') {
    await setVerdict(p, 'si');
  } else if (a === 'no') {
    modal(`¿Qué es, si no es un bache? (bache ${p.n})`, `<p class="mut">Tu respuesta ayuda a que el detector deje de confundirlo.</p><div style="display:grid;gap:8px">${Object.entries(REASONS).map(([k, l]) => `<button class="btn" data-r="${k}" style="justify-content:flex-start">${esc(l)}</button>`).join('')}</div>`, [{ t: 'Cancelar', fn: c => c() }]);
    $('#dlg-b').querySelectorAll('[data-r]').forEach(el => el.addEventListener('click', async () => { dlg.close(); await setVerdict(p, 'no', el.dataset.r); }));
  } else if (a === 'place') {
    PLACING = p; document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'center' });
    modal('Situar en el mapa', `<p>Toca en el mapa el punto exacto del bache ${p.n}.</p>`, [{ t: 'Entendido', cls: 'pri', fn: c => c() }]);
  } else if (a === 'zoom' && MAP && p.lat != null) {
    MAP.setView([p.lat, p.lon], 19); document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'center' });
  } else if (a === 'text') {
    const m = mailFor(p, SUM.route, S);
    modal(`Aviso del bache ${p.n}`, `<pre class="mail">${esc('Para: ' + m.to + '\nAsunto: ' + m.subject + '\n\n' + m.body)}</pre>`, [{ t: 'Copiar', fn: async () => { try { await navigator.clipboard.writeText(m.body); toast('Texto copiado'); } catch { /* ignore */ } } }, { t: 'Cerrar', cls: 'pri', fn: c => c() }]);
  }
});
$('#plist').addEventListener('change', async e => {
  if (e.target.dataset.a !== 'sel') return;
  const p = findP(e.target.closest('.pc').dataset.id); p.selected = e.target.checked;
  e.target.closest('.pc').classList.toggle('sel', p.selected); updateSel(); await saveP(p);
});
$('#fl-dud').addEventListener('change', () => SUM && renderList());
$('#fl-done').addEventListener('change', () => SUM && renderList());
async function setAll(fn) { for (const p of SUM.ps) p.selected = fn(p); renderList(); await putMany('potholes', SUM.ps.map(({ prev, outside, ...r }) => r)); }
$('#b-selall').addEventListener('click', () => setAll(p => p.confirmed && eligible(p) && !p.prev));
$('#b-selnone').addEventListener('click', () => setAll(() => false));
$('#b-nosend').addEventListener('click', () => { location.hash = '#historial'; });

function renderMap() {
  if (!window.L) { $('#map').innerHTML = '<p class="mut" style="padding:16px">Mapa no disponible sin conexión.</p>'; return; }
  if (!MAP) {
    MAP = window.L.map('map', { zoomControl: true });
    window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(MAP);
    LAYER = window.L.layerGroup().addTo(MAP);
    MAP.on('click', async ev => {
      if (!PLACING) return;
      if (!insideValencia(ev.latlng.lat, ev.latlng.lng)) { toast('Ese punto está fuera del término municipal de València. Elige un punto dentro del límite discontinuo.', 5000); return; }
      const p = PLACING; PLACING = null; p.lat = ev.latlng.lat; p.lon = ev.latlng.lng; p.gpsAcc = null; p.address = null; p.outside = false;
      p.selected = p.confirmed && eligible(p); await saveP(p); renderList(); renderMap(); geocodeQueue([p]);
    });
  }
  LAYER.clearLayers();
  for (const ring of boundaryLatLngs()) window.L.polyline(ring, { color: '#ffd400', weight: 2, opacity: .7, dashArray: '6 6', interactive: false }).addTo(LAYER);
  const pts = [], tr = (SUM.route.track || []).map(f => [f.lat, f.lon]);
  if (tr.length > 1) { window.L.polyline(tr, { color: '#4fd2ff', weight: 4, opacity: .75 }).addTo(LAYER); pts.push(...tr); }
  for (const p of SUM.ps) {
    if (p.lat == null || !visible(p)) continue;
    const mk = window.L.circleMarker([p.lat, p.lon], { radius: p.confirmed ? 9 : 6, color: '#111', weight: 2, fillColor: p.status === 'descartado' ? '#777' : sevColor(p.sev), fillOpacity: .95 }).addTo(LAYER);
    mk.bindTooltip(`Bache ${p.n} · ${SEV[p.sev]} · ${Math.round(p.conf * 100)} %`);
    mk.on('click', () => { const el = document.getElementById('pc-' + p.id); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
    pts.push([p.lat, p.lon]);
  }
  setTimeout(() => { MAP.invalidateSize(); if (pts.length) MAP.fitBounds(pts, { padding: [24, 24], maxZoom: 18 }); else MAP.setView([39.4699, -0.3763], 13); }, 60);
}

// Dirección postal con Nominatim (máx. 1 petición por segundo, según su política de uso).
const GEOQ = []; let geoBusy = false;
function geocodeQueue(ps) {
  if (!S.geocode) return;
  for (const p of ps) if (p.lat != null && !p.address && !GEOQ.includes(p)) GEOQ.push(p);
  if (!geoBusy) geoRun();
}
async function geoRun() {
  geoBusy = true;
  while (GEOQ.length) {
    const p = GEOQ.shift();
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${p.lat.toFixed(6)}&lon=${p.lon.toFixed(6)}&zoom=18&addressdetails=1&accept-language=es`);
      if (r.ok) {
        const a = (await r.json()).address || {};
        const road = a.road || a.pedestrian || a.footway || a.square;
        if (road) {
          p.address = road + (a.house_number ? ', ' + a.house_number : '') + (a.suburb || a.city_district ? ` (${a.suburb || a.city_district})` : '');
          await saveP(p);
          const el = document.querySelector(`#pc-${CSS.escape(p.id)} .addr`); if (el) el.textContent = where(p);
        }
      }
    } catch { /* sin conexión */ }
    await sleep(1100);
  }
  geoBusy = false;
}

// ---------- envío a Ocoval ----------
async function markSent(p, method) {
  p.status = 'enviado'; p.method = method; p.sentAt = Date.now(); p.selected = false;
  if (!p.verdict) { p.verdict = 'si'; p.fbQueued = false; }
  await saveP(p);
  await put('reported', { id: 'rep-' + p.id, potholeId: p.id, lat: p.lat, lon: p.lon, t: p.sentAt, method });
  queueFeedback(p);
}

// ---------- revisiones para reentrenar ----------
const fbOn = () => !!(S.shareFeedback && S.feedbackUrl);
async function queueFeedback(p) {
  if (!fbOn() || !p.verdict || p.lat == null || !insideValencia(p.lat, p.lon)) return;
  try {
    const payload = await buildFeedback(p, DEVICE, MODEL ? MODEL.version : '');
    if (!payload) return;
    await put('feedback', { id: payload.id, routeId: p.routeId, potholeId: p.id, payload, sent: false, tries: 0 });
    p.fbQueued = true; await saveP(p);
    flushFeedback();
  } catch { /* se reintenta en la próxima visita al resumen */ }
}
let fbBusy = false;
async function flushFeedback() {
  if (fbBusy || !fbOn() || navigator.onLine === false) return;
  fbBusy = true; let changed = false;
  try {
    for (const it of (await all('feedback')).filter(x => !x.sent)) {
      let r;
      try { r = await fetch(S.feedbackUrl.replace(/\/+$/, '') + '/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + S.feedbackKey }, body: JSON.stringify(it.payload) }); }
      catch { break; }
      if (r.ok) {
        it.sent = true; it.sentAt = Date.now(); delete it.payload.image; await put('feedback', it);
        const p = SUM && SUM.ps.find(x => x.id === it.potholeId);
        if (p) { p.fbSent = true; await saveP(p); changed = true; }
      } else {
        it.tries = (it.tries || 0) + 1; it.lastError = 'HTTP ' + r.status;
        if (r.status === 422 || r.status === 400 || it.tries > 5) { it.sent = true; it.rejected = true; delete it.payload.image; }
        await put('feedback', it);
        if (r.status === 401 || r.status === 429) break;
      }
    }
  } finally { fbBusy = false; if (changed && SUM && !$('#v-resumen').hidden) renderList(); }
}
window.addEventListener('online', flushFeedback);
function fbBanner() {
  const old = $('#fb-banner'); if (old) old.remove();
  if (S.shareFeedback || !S.feedbackUrl) return;
  let dismissed = false; try { dismissed = localStorage.getItem('bachebus.fbAsked') === '1'; } catch { /* ignore */ }
  if (dismissed) return;
  const d = document.createElement('div'); d.id = 'fb-banner'; d.className = 'card warn'; d.style.marginBottom = '10px';
  d.innerHTML = '<b>Ayuda a mejorar el detector.</b> Marca cada detección con «Sí es un bache» o «No es un bache». Si lo permites, se envía solo un recorte de la calzada alrededor del bache, su posición y tu respuesta, y el modelo se reentrena con ello. <div class="row" style="margin-top:8px"><button class="btn pri" id="fb-yes">Compartir mis revisiones</button><button class="btn" id="fb-no">Ahora no</button></div>';
  $('#plist').before(d);
  $('#fb-yes').onclick = () => { S.shareFeedback = true; saveSettings(S); d.remove(); for (const p of SUM.ps) if (p.verdict && !p.fbQueued) queueFeedback(p); };
  $('#fb-no').onclick = () => { try { localStorage.setItem('bachebus.fbAsked', '1'); } catch { /* ignore */ } d.remove(); };
}
function reporterForm(next) {
  modal('Tus datos de contacto', `<p>Ocoval pide nombre y un correo o teléfono para poder contactar contigo sobre el aviso.</p>
    <div style="display:grid;gap:10px"><div><label for="rq-n">Nombre y apellidos</label><input id="rq-n" type="text" autocomplete="name" value="${esc(S.reporterName)}"></div>
    <div><label for="rq-e">Correo electrónico</label><input id="rq-e" type="email" autocomplete="email" value="${esc(S.reporterEmail)}"></div>
    <div><label for="rq-p">Teléfono</label><input id="rq-p" type="tel" autocomplete="tel" value="${esc(S.reporterPhone)}"></div><p class="mut" id="rq-msg"></p></div>`,
  [{ t: 'Cancelar', fn: c => c() }, { t: 'Guardar y continuar', cls: 'pri', fn: c => {
    const n = $('#rq-n').value.trim(), em = $('#rq-e').value.trim(), ph = $('#rq-p').value.trim();
    if (!n || !(em || ph)) { $('#rq-msg').textContent = 'Indica tu nombre y al menos un correo o teléfono.'; return; }
    Object.assign(S, { reporterName: n, reporterEmail: em, reporterPhone: ph }); saveSettings(S); c(); next();
  } }]);
}
function sendFlow() {
  const sel = SUM.ps.filter(p => p.selected && eligible(p));
  if (!sel.length) return;
  if (!S.reporterName || !(S.reporterEmail || S.reporterPhone)) { reporterForm(sendFlow); return; }
  const relay = !!(S.relayUrl && S.relayToken), m = mailFor(sel[0], SUM.route, S);
  modal(`Enviar ${sel.length} ${sel.length === 1 ? 'aviso' : 'avisos'} a Ocoval`, `
    <p>Destino: <b>${esc(S.ocovalEmail)}</b>. Un correo por bache con la foto de detalle y el fotograma completo.</p>
    <p class="mut">${relay ? 'Envío automático a través de tu servidor de reenvío.' : 'No hay servidor de reenvío configurado: para cada bache prepararé el correo y tú lo envías desde tu app de correo.'}</p>
    <details><summary>Vista previa del primer aviso</summary><pre class="mail">${esc('Para: ' + m.to + '\nAsunto: ' + m.subject + '\n\n' + m.body)}</pre></details>
    <label class="ck" style="margin-top:14px;font-weight:500"><input type="checkbox" id="ck-rev" style="width:22px;height:22px;accent-color:#ffd400"> He revisado las fotos, ubicaciones y datos de ${sel.length === 1 ? 'este bache' : `estos ${sel.length} baches`}.</label><p class="mut" id="ck-msg"></p>`,
  [{ t: 'Cancelar', fn: c => c() }, { t: relay ? 'Enviar ahora' : 'Continuar', cls: 'pri', fn: () => {
    if (!$('#ck-rev').checked) { $('#ck-msg').textContent = 'Marca la casilla para confirmar la revisión.'; return; }
    if (relay) relaySend(sel); else assistant(sel, 0);
  } }]);
}
async function relaySend(sel) {
  const m = modal('Enviando a Ocoval', '<ol id="snd" style="padding-left:20px"></ol>', []);
  const ol = $('#snd', m.body); let ok = 0;
  for (const p of sel) {
    const li = document.createElement('li'); li.textContent = `Bache ${p.n}: enviando…`; ol.appendChild(li);
    try { await sendViaRelay(p, SUM.route, S); await markSent(p, 'relay'); ok++; li.textContent = `Bache ${p.n}: enviado ✓`; }
    catch (e) { li.textContent = `Bache ${p.n}: no enviado (${e.message})`; li.style.color = 'var(--grave)'; }
  }
  const f = $('#dlg-f'); f.innerHTML = '';
  const b = document.createElement('button'); b.className = 'btn pri'; b.textContent = `Hecho: ${ok} de ${sel.length} enviados`; b.onclick = () => dlg.close(); f.appendChild(b);
  renderList(); renderMap();
}
async function assistant(sel, i) {
  if (i >= sel.length) { dlg.close(); renderList(); renderMap(); toast(`Asistente terminado.`); return; }
  const p = sel[i], m = mailFor(p, SUM.route, S), crop = await cropFor(p), u = crop ? URL.createObjectURL(crop) : '';
  const canShare = !!(navigator.canShare && window.File);
  modal(`Aviso ${i + 1} de ${sel.length} · bache ${p.n}`, `
    ${u ? `<img src="${u}" alt="Detalle del bache ${p.n}" style="max-height:220px">` : ''}
    <p style="margin-top:10px">Para: <b>${esc(m.to)}</b> · Asunto: ${esc(m.subject)}</p>
    <div class="row" style="margin:10px 0">
      <a class="btn pri" href="${esc(mailtoHref(m))}">Abrir correo</a>
      ${canShare ? '<button class="btn" id="as-share">Compartir con fotos</button>' : ''}
      <button class="btn" id="as-dl">Descargar fotos</button>
      <button class="btn" id="as-copy">Copiar texto</button>
      <a class="btn" href="${OCOVAL_FORM}" target="_blank" rel="noopener">Formulario de Ocoval</a>
    </div>
    <p class="mut">«Abrir correo» rellena destinatario, asunto y texto; las fotos se adjuntan con «Compartir con fotos» (móvil) o descargándolas. Cuando lo hayas enviado, márcalo abajo.</p>
    <details><summary>Texto completo</summary><pre class="mail">${esc(m.body)}</pre></details>`,
  [{ t: 'Saltar', fn: () => { u && URL.revokeObjectURL(u); assistant(sel, i + 1); } },
   { t: 'Lo he enviado, siguiente', cls: 'pri', fn: async () => { await markSent(p, 'manual'); u && URL.revokeObjectURL(u); assistant(sel, i + 1); } }]);
  const sh = $('#as-share'); if (sh) sh.onclick = () => shareWithPhotos(p, SUM.route, S).catch(e => toast(e.message));
  $('#as-dl').onclick = async () => { for (const a of await attachmentsFor(p)) download(a.blob, a.name); };
  $('#as-copy').onclick = async () => { try { await navigator.clipboard.writeText(`Para: ${m.to}\nAsunto: ${m.subject}\n\n${m.body}`); toast('Texto copiado'); } catch { toast('No se pudo copiar'); } };
}
$('#b-send').addEventListener('click', sendFlow);

// ---------- exportar ----------
$('#b-export').addEventListener('click', async () => {
  const items = await byRoute('dataset', SUM.route.id), neg = SUM.ps.filter(p => p.status === 'descartado');
  const base = 'baches-' + new Date(SUM.route.start).toISOString().slice(0, 10);
  modal('Exportar la ruta', `<p>Descarga los resultados para tu SIG, para compartirlos o para reentrenar el modelo.</p>
    <div style="display:grid;gap:8px">
      <button class="btn" id="ex-csv">Tabla CSV (Excel)</button>
      <button class="btn" id="ex-geo">GeoJSON (QGIS, ArcGIS)</button>
      <button class="btn" id="ex-html">Informe HTML con fotos</button>
      <button class="btn" id="ex-zip" ${items.length + neg.length ? '' : 'disabled'}>Recortes para reentrenar (${items.length} fotogramas, ${neg.length} descartados)</button>
    </div>${items.length ? '' : '<p class="mut" style="margin-top:8px">Activa «Guardar recortes de calzada…» en Ajustes para reunir imágenes de València con pre-etiquetas.</p>'}`,
  [{ t: 'Cerrar', cls: 'pri', fn: c => c() }]);
  $('#ex-csv').onclick = () => download(new Blob([toCSV(SUM.ps)], { type: 'text/csv;charset=utf-8' }), base + '.csv');
  $('#ex-geo').onclick = () => download(new Blob([toGeoJSON(SUM.route, SUM.ps)], { type: 'application/geo+json' }), base + '.geojson');
  $('#ex-html').onclick = async () => download(new Blob([await toHTML(SUM.route, SUM.ps.filter(p => p.confirmed))], { type: 'text/html' }), base + '-informe.html');
  $('#ex-zip').onclick = async () => {
    const negs = []; for (const p of neg) { const b = await cropFor(p); if (b) negs.push({ name: `bache-${p.n}.jpg`, blob: b }); }
    download(await datasetZip(SUM.route, items, negs), base + '-dataset.zip');
  };
});

// ---------- historial ----------
async function renderHistory() {
  const rs = (await all('routes')).sort((a, b) => b.start - a.start), ps = await all('potholes');
  if (!rs.length) { $('#hlist').innerHTML = '<div class="card"><h3>Aún no hay rutas</h3><p class="mut">Inicia una ruta con la cámara o analiza un vídeo grabado.</p><a class="btn pri" href="#inicio">Empezar</a></div>'; return; }
  $('#hlist').innerHTML = rs.map(r => {
    const mine = ps.filter(p => p.routeId === r.id), c = mine.filter(p => p.confirmed).length, sent = mine.filter(p => p.status === 'enviado').length, pend = mine.filter(p => p.confirmed && p.status === 'pendiente').length;
    return `<div class="card row" style="justify-content:space-between" data-id="${esc(r.id)}"><div><h3 style="margin:0">${esc(r.name)}${r.partial ? ' <span class="chip">incompleta</span>' : ''}</h3><div class="mut">${esc(fmtNum(r.km, 1))} km · ${c} baches · ${sent} enviados · ${pend} pendientes</div></div>
      <div class="row"><a class="btn pri" href="#resumen-${esc(r.id)}">Abrir</a><button class="btn dan" data-del>Borrar</button></div></div>`;
  }).join('');
}
$('#hlist').addEventListener('click', e => {
  const b = e.target.closest('[data-del]'); if (!b) return;
  const id = b.closest('[data-id]').dataset.id;
  modal('Borrar ruta', '<p>Se borrarán la ruta, sus baches y sus fotos de este dispositivo. Los avisos ya enviados a Ocoval no se ven afectados.</p>', [{ t: 'Cancelar', fn: c => c() }, { t: 'Borrar', cls: 'dan', fn: async c => { await deleteRoute(id); c(); renderHistory(); } }]);
});

// ---------- ajustes ----------
function renderSettings() {
  let html = '', open = false;
  for (const f of SCHEMA) {
    if (f.g) { if (open) html += '</div></fieldset>'; html += `<fieldset><legend>${esc(f.g)}</legend><div class="sgrid">`; open = true; continue; }
    const id = 'set-' + f.k, v = S[f.k], help = f.h ? `<p class="help">${esc(f.h)}</p>` : '';
    if (f.t === 'check') html += `<div class="ck" style="grid-column:1/-1"><input type="checkbox" id="${id}" ${v ? 'checked' : ''}><label for="${id}" style="font-weight:500">${esc(f.l)}</label></div>`;
    else if (f.t === 'select') html += `<div><label for="${id}">${esc(f.l)}</label><select id="${id}">${f.o.map(([a, b]) => `<option value="${a}" ${a === v ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select>${help}</div>`;
    else html += `<div><label for="${id}">${esc(f.l)}</label><input id="${id}" type="${f.t}" value="${esc(v)}" ${f.step ? `step="${f.step}"` : ''} ${f.min != null ? `min="${f.min}"` : ''} ${f.max != null ? `max="${f.max}"` : ''} ${f.ac ? `autocomplete="${f.ac}"` : ''}>${help}</div>`;
  }
  if (open) html += '</div></fieldset>';
  $('#sform').innerHTML = html; $('#s-saved').textContent = '';
}
$('#sform').addEventListener('submit', e => e.preventDefault());
$('#b-ssave').addEventListener('click', () => {
  const prevBackend = S.backend;
  for (const f of SCHEMA) {
    if (!f.k) continue; const el = $('#set-' + f.k); if (!el) continue;
    if (f.t === 'check') S[f.k] = el.checked;
    else if (f.t === 'number') { const n = parseFloat(el.value); S[f.k] = Number.isFinite(n) ? clamp(n, f.min ?? -1e9, f.max ?? 1e9) : DEFAULTS[f.k]; }
    else S[f.k] = el.value.trim();
  }
  if (S.sevHigh <= S.sevMid) S.sevHigh = +(S.sevMid + 0.1).toFixed(2);
  if (S.bottom - S.horizon < 0.12) S.bottom = Math.min(1, S.horizon + 0.12);
  let msg = saveSettings(S) ? 'Guardado ✓' : 'No se pudo guardar en este navegador';
  if (prevBackend !== S.backend) msg += ' · recarga la página para cambiar de motor';
  renderSettings(); $('#s-saved').textContent = msg;
});
$('#b-sreset').addEventListener('click', () => {
  const keep = { reporterName: S.reporterName, reporterEmail: S.reporterEmail, reporterPhone: S.reporterPhone, relayUrl: S.relayUrl, relayToken: S.relayToken };
  S = { ...DEFAULTS, ...keep }; saveSettings(S); renderSettings(); $('#s-saved').textContent = 'Valores por defecto restablecidos';
});

// ---------- PWA ----------
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});

route();
// Reintenta en segundo plano las revisiones pendientes de rutas anteriores.
Promise.all([CONFIG, BOUNDARY, READY.catch(() => null)]).then(async () => {
  if (!fbOn()) return;
  for (const p of await all('potholes')) if (p.verdict && !p.fbQueued && p.lat != null) await queueFeedback(p);
  flushFeedback();
}).catch(() => {});
window.__bachebus = { LV, get SUM() { return SUM; }, S: () => S, finish };
}
