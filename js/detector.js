// SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
// Interfaz del hilo principal con el worker de inferencia.
export class Detector {
  constructor() {
    this.w = new Worker(new URL('./detector-worker.js', import.meta.url), { type: 'module' });
    this.seq = 0; this.pending = new Map(); this.info = null;
    this.w.onmessage = (e) => {
      const m = e.data, p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.rej(new Error(m.error)); else p.res(m);
    };
    this.w.onerror = (e) => {
      for (const p of this.pending.values()) p.rej(new Error(e.message || 'Error en el worker'));
      this.pending.clear();
    };
  }
  call(msg, transfer = []) {
    const id = ++this.seq;
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.w.postMessage({ ...msg, id }, transfer); });
  }
  async init(model, pref) {
    this.info = await this.call({
      type: 'init', pref, inputHW: model.inputHW,
      model: new URL('../model/' + model.file, import.meta.url).href,
      vendor: new URL('../vendor/ort/', import.meta.url).href
    });
    return this.info;
  }
  detect(bitmap, opts) { return this.call({ type: 'frame', bitmap, ...opts }, [bitmap]); }
}
