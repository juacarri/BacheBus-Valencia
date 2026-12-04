// SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
// Límite del término municipal de València (OpenStreetMap, relación 344953, simplificado a 6 m; © colaboradores de OSM, ODbL).
// Solo los baches dentro de este límite se pueden enviar a Ocoval o usar para reentrenar.
let polys = null, bbox = null;

export async function loadBoundary(url = new URL('../data/valencia-municipio.geojson', import.meta.url)) {
  const gj = await (await fetch(url)).json();
  const g = gj.geometry || gj;
  polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  bbox = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of polys) for (const [x, y] of p[0]) { bbox[0] = Math.min(bbox[0], x); bbox[1] = Math.min(bbox[1], y); bbox[2] = Math.max(bbox[2], x); bbox[3] = Math.max(bbox[3], y); }
  return polys;
}
function inRing(x, y, r) {
  let ins = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}
export function boundaryReady() { return !!polys; }
export function insideValencia(lat, lon) {
  if (!polys || lat == null || lon == null) return false;
  if (lon < bbox[0] || lon > bbox[2] || lat < bbox[1] || lat > bbox[3]) return false;
  return polys.some(p => inRing(lon, lat, p[0]) && !p.slice(1).some(h => inRing(lon, lat, h)));
}
export function boundaryLatLngs() { return polys ? polys.map(p => p[0].map(([x, y]) => [y, x])) : []; }
