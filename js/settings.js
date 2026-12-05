// SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
// Ajustes persistentes (localStorage) y esquema del formulario de ajustes.
export const DEFAULTS = {
  reporterName: '', reporterEmail: '', reporterPhone: '',
  ocovalEmail: 'incidencias@ocoval.es',
  relayUrl: '', relayToken: '',
  camHeight: 2.1, hfov: 66, horizon: 0.42, bottom: 0.95,
  conf: 0.35, minConf: 0.75, minHits: 2, markMax: 0.15, geomFilter: true, clusterRadius: 6, maxDist: 30, fps: 6,
  sevMid: 0.30, sevHigh: 0.60, jolt: 4, joltStrong: 7,
  privacy: true, saveDataset: false, geocode: true,
  dedupDays: 30, dedupRadius: 10, videoStep: 0.2, backend: 'auto',
  shareFeedback: false, feedbackUrl: '', feedbackKey: ''
};

export const SCHEMA = [
  { g: 'Remitente (Ocoval pide nombre y un correo o teléfono)' },
  { k: 'reporterName', l: 'Nombre y apellidos', t: 'text', ac: 'name' },
  { k: 'reporterEmail', l: 'Correo electrónico', t: 'email', ac: 'email' },
  { k: 'reporterPhone', l: 'Teléfono', t: 'tel', ac: 'tel' },
  { k: 'ocovalEmail', l: 'Destinatario de los avisos', t: 'email', h: 'Canal oficial de Ocoval para incidencias en la vía pública.' },
  { g: 'Envío automático (opcional)' },
  { k: 'relayUrl', l: 'URL del servidor de reenvío', t: 'url', h: 'Si lo configuras, «Enviar» manda los correos con foto sin abrir tu app de correo. Ver relay/README.md.' },
  { k: 'relayToken', l: 'Clave del servidor de reenvío', t: 'password', ac: 'off' },
  { g: 'Montaje de la cámara (puesto de conducción)' },
  { k: 'camHeight', l: 'Altura de la cámara sobre la calzada (m)', t: 'number', step: 0.05, min: 0.8, max: 4, h: 'En un autobús urbano de piso bajo el parabrisas a la altura del conductor suele estar entre 1,9 y 2,4 m.' },
  { k: 'hfov', l: 'Campo de visión horizontal (°)', t: 'number', step: 1, min: 30, max: 120, h: 'Cámara principal de un móvil grabando en 16:9: 60–75°. Gran angular: 100–120°.' },
  { k: 'horizon', l: 'Horizonte (fracción de la altura)', t: 'number', step: 0.005, min: 0.05, max: 0.9, h: 'Se ajusta arrastrando la línea azul antes de iniciar la ruta.' },
  { k: 'bottom', l: 'Límite inferior útil (fracción)', t: 'number', step: 0.005, min: 0.3, max: 1 },
  { g: 'Detección' },
  { k: 'minConf', l: 'Confianza mínima para dar un bache por bueno', t: 'number', step: 0.01, min: 0.3, max: 0.99, h: 'Los baches por debajo quedan como «dudosos» y no se proponen para enviar.' },
  { k: 'conf', l: 'Umbral para seguir una detección', t: 'number', step: 0.01, min: 0.05, max: 0.95, h: 'Por debajo, la detección se ignora. Más bajo que el anterior para poder seguir el bache entre fotogramas.' },
  { k: 'minHits', l: 'Detecciones mínimas para confirmar un bache', t: 'number', step: 1, min: 1, max: 10 },
  { k: 'markMax', l: 'Máximo de pintura (blanco o amarillo) dentro del recuadro', t: 'number', step: 0.01, min: 0, max: 1, h: 'Fracción de píxeles de marca vial a partir de la cual se descarta la detección. 1 = sin filtro.' },
  { k: 'geomFilter', l: 'Descartar tapas, rejillas y formas rectas (RANSAC de elipses y rectas)', t: 'check' },
  { k: 'clusterRadius', l: 'Radio para agrupar detecciones (m)', t: 'number', step: 0.5, min: 1, max: 30 },
  { k: 'maxDist', l: 'Distancia máxima delante del autobús (m)', t: 'number', step: 1, min: 5, max: 80 },
  { k: 'fps', l: 'Fotogramas analizados por segundo (máx.)', t: 'number', step: 1, min: 1, max: 20, h: 'Bájalo si el móvil se calienta.' },
  { k: 'backend', l: 'Motor de cálculo', t: 'select', o: [['auto', 'Automático (WebGPU si existe)'], ['wasm', 'Solo CPU (WASM)']] },
  { g: 'Severidad' },
  { k: 'sevMid', l: 'Anchura para «moderada» (m)', t: 'number', step: 0.05, min: 0.05, max: 3 },
  { k: 'sevHigh', l: 'Anchura para «grave» (m)', t: 'number', step: 0.05, min: 0.1, max: 4 },
  { k: 'jolt', l: 'Impacto que eleva a «moderada» (m/s²)', t: 'number', step: 0.5, min: 1, max: 30, h: 'Pico de aceleración medido si el autobús pasa por encima del bache.' },
  { k: 'joltStrong', l: 'Impacto que eleva a «grave» (m/s²)', t: 'number', step: 0.5, min: 1, max: 40 },
  { g: 'Mejora del modelo con tus revisiones' },
  { k: 'shareFeedback', l: 'Compartir mis revisiones («sí es un bache» / «no lo es») para reentrenar el modelo. Solo se envía un recorte de la calzada alrededor de cada bache revisado, su posición y tu respuesta.', t: 'check' },
  { k: 'feedbackUrl', l: 'Servidor de revisiones', t: 'url', h: 'Normalmente lo fija quien publica la app (config.json).' },
  { k: 'feedbackKey', l: 'Clave del servidor de revisiones', t: 'password', ac: 'off' },
  { g: 'Privacidad y datos' },
  { k: 'privacy', l: 'Pixelar la parte superior de las fotos (fachadas, peatones en acera)', t: 'check' },
  { k: 'geocode', l: 'Obtener la dirección postal con OpenStreetMap (Nominatim)', t: 'check' },
  { k: 'saveDataset', l: 'Guardar recortes de calzada para reentrenar el modelo con imágenes de València', t: 'check' },
  { k: 'dedupDays', l: 'No volver a proponer baches ya avisados en los últimos (días)', t: 'number', step: 1, min: 0, max: 365 },
  { k: 'dedupRadius', l: 'Radio para considerar que es el mismo bache (m)', t: 'number', step: 1, min: 2, max: 50 },
  { k: 'videoStep', l: 'Vídeo grabado: analizar cada (s)', t: 'number', step: 0.05, min: 0.05, max: 2 }
];

const KEY = 'bachebus.settings.v1';
export function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; }
  catch { return { ...DEFAULTS }; }
}
export function saveSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); return true; } catch { return false; }
}
