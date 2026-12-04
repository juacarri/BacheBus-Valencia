#!/usr/bin/env python3
# SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
"""Reentrena BacheBus con las revisiones «sí es un bache / no lo es» de los usuarios y publica el modelo
nuevo solo si es mejor que el actual.

1. Descarga las revisiones del servidor (GET /feedback/export) o las lee de una carpeta.
2. Descarta las que están fuera del término municipal de València y limita el peso de cada dispositivo.
3. Separa, de forma estable por identificador, un conjunto reservado que nunca se usa para entrenar.
4. Ajuste fino desde train/weights/current.pt, mezclando datos base para que el modelo no olvide.
5. Evalúa el modelo actual y el nuevo con las mismas imágenes reservadas (y con los datos base).
6. Solo si mejora: exporta el ONNX para la web, actualiza model/model.json, los pesos y la versión de caché.

Uso local:      python train/retrain.py --feedback-url https://tu-servidor --trainer-token XXX
En GitHub:      .github/workflows/retrain.yml (semanal), con los secretos FEEDBACK_URL y TRAINER_TOKEN.
"""
import argparse, datetime, hashlib, io, json, os, random, re, shutil, sys, urllib.request, zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE_URL = 'https://github.com/jaygala24/pothole-detection/releases/download/v1.0.0/Pothole.Dataset.IVCNZ.zip'


def log(*a):
    print('[retrain]', *a, flush=True)


# ---------- límite municipal ----------
def load_boundary(path):
    g = json.load(open(path, encoding='utf-8')); g = g.get('geometry', g)
    return [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']


def in_ring(x, y, r):
    ins, j = False, len(r) - 1
    for i in range(len(r)):
        xi, yi = r[i]; xj, yj = r[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            ins = not ins
        j = i
    return ins


def inside(polys, lat, lon):
    return any(in_ring(lon, lat, p[0]) and not any(in_ring(lon, lat, h) for h in p[1:]) for p in polys)


# ---------- datos ----------
def fetch_feedback(url, token, dest):
    req = urllib.request.Request(url.rstrip('/') + '/feedback/export', headers={'Authorization': 'Bearer ' + token})
    with urllib.request.urlopen(req, timeout=600) as r:
        data = r.read()
    zipfile.ZipFile(io.BytesIO(data)).extractall(dest)
    log(f'revisiones descargadas: {len(data) / 1e6:.1f} MB')


def read_feedback(folder, polys, max_share):
    items = []
    for js in sorted(Path(folder).glob('*.json')):
        m = json.load(open(js, encoding='utf-8')); img = js.with_suffix('.jpg')
        if not img.exists() or m.get('verdict') not in ('si', 'no'):
            continue
        if not inside(polys, float(m['lat']), float(m['lon'])):
            continue
        m['img'] = str(img); items.append(m)
    # Ningún dispositivo puede aportar más de max_share de las revisiones (limita errores o abusos de una sola fuente).
    if len(items) > 40:
        cap = max(10, int(len(items) * max_share)); by = {}
        for m in items:
            by.setdefault(m['device'], []).append(m)
        items = [m for v in by.values() for m in sorted(v, key=lambda x: hashlib.md5(x['id'].encode()).hexdigest())[:cap]]
    return items


def is_holdout(key, frac):
    return int(hashlib.sha256(key.encode()).hexdigest()[:8], 16) / 0xFFFFFFFF < frac


def label_for(m, names):
    """Etiqueta YOLO de una revisión según las clases del modelo actual."""
    cls = 'bache' if m['verdict'] == 'si' else m.get('reason', '')
    if cls in names:
        cx, cy, w, h = m['box']
        return f'{names.index(cls)} {cx:.6f} {cy:.6f} {w:.6f} {h:.6f}'
    return ''  # «no es un bache» sin clase propia: imagen negativa (fondo)


def base_items(work, url):
    d = Path(work) / 'base'
    if not d.exists():
        log('descargando datos base…')
        with urllib.request.urlopen(url, timeout=600) as r:
            zipfile.ZipFile(io.BytesIO(r.read())).extractall(d)
    out = []
    for img in sorted(d.rglob('*.jpg')):
        lab = img.with_suffix('.txt')
        lines = [l.split() for l in lab.read_text().splitlines()] if lab.exists() else []
        out.append({'id': 'base-' + img.stem, 'img': str(img), 'gt': [list(map(float, l[1:5])) for l in lines if len(l) == 5]})
    return out


def write_split(root, split, items, names, repeat=1):
    (root / 'images' / split).mkdir(parents=True, exist_ok=True); (root / 'labels' / split).mkdir(parents=True, exist_ok=True)
    bi = names.index('bache') if 'bache' in names else 0
    for m in items:
        lines = [label_for(m, names)] if 'verdict' in m else [f'{bi} ' + ' '.join(f'{v:.6f}' for v in g) for g in m['gt']]
        for r in range(repeat):
            stem = re.sub(r'[^A-Za-z0-9_.-]', '_', m['id']) + (f'_r{r}' if r else '')
            dst = root / 'images' / split / (stem + '.jpg')
            if not dst.exists():
                shutil.copy2(m['img'], dst)
            (root / 'labels' / split / (stem + '.txt')).write_text('\n'.join(l for l in lines if l) + '\n')


# ---------- evaluación (solo la clase «bache», válida aunque cambien las clases del modelo) ----------
def iou(a, b):
    ix = max(0, min(a[2], b[2]) - max(a[0], b[0])); iy = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    i = ix * iy; u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i
    return i / u if u > 0 else 0


def xyxy(box):
    cx, cy, w, h = box
    return [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2]


def evaluate(weights, items, imgsz, conf_app=0.35):
    from ultralytics import YOLO
    if not items:
        return None
    m = YOLO(str(weights)); names = [m.names[i] for i in sorted(m.names)]
    bi = names.index('bache') if 'bache' in names else 0
    preds, n_gt, fired, n_no = [], 0, 0, 0
    for it in items:
        gts = [xyxy(it['box'])] if it.get('verdict') == 'si' else ([] if 'verdict' in it else [xyxy(g) for g in it['gt']])
        n_gt += len(gts)
        r = m.predict(it['img'], imgsz=imgsz, conf=0.01, verbose=False)[0]
        ps = [(float(c), b) for b, c, k in zip(r.boxes.xyxyn.tolist(), r.boxes.conf.tolist(), r.boxes.cls.tolist()) if int(k) == bi]
        ps.sort(key=lambda x: -x[0]); used = set()
        for sc, b in ps:
            best, bj = 0, -1
            for j, g in enumerate(gts):
                if j not in used and iou(b, g) > best:
                    best, bj = iou(b, g), j
            if best >= 0.5:
                used.add(bj); preds.append((sc, 1))
            else:
                preds.append((sc, 0))
        if it.get('verdict') == 'no':
            n_no += 1
            rb = xyxy(it['box'])
            fired += any(sc >= conf_app and iou(b, rb) >= 0.3 for sc, b in ps)
    preds.sort(key=lambda x: -x[0])
    tp = fp = 0; prec, rec = [], []
    for sc, ok in preds:
        tp += ok; fp += 1 - ok; prec.append(tp / (tp + fp)); rec.append(tp / max(1, n_gt))
    mrec, mpre = [0.0] + rec + [1.0], [1.0] + prec + [0.0]
    for i in range(len(mpre) - 2, -1, -1):
        mpre[i] = max(mpre[i], mpre[i + 1])
    ap = sum((mrec[i] - mrec[i - 1]) * mpre[i] for i in range(1, len(mrec)))
    at = [ok for sc, ok in preds if sc >= conf_app]
    return {'ap50': round(ap, 4), 'precision': round(sum(at) / len(at), 4) if at else 0.0, 'recall': round(sum(at) / max(1, n_gt), 4),
            'false_alarm_on_rejected': round(fired / n_no, 4) if n_no else None, 'images': len(items), 'potholes': n_gt}


# ---------- publicación ----------
def bump_sw(sw):
    s = sw.read_text(encoding='utf-8')
    m = re.search(r"const V = 'bachebus-v(\d+)'", s)
    if m:
        sw.write_text(s.replace(m.group(0), f"const V = 'bachebus-v{int(m.group(1)) + 1}'"), encoding='utf-8')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--app-dir', default=str(HERE.parent))
    ap.add_argument('--feedback-url', default=os.environ.get('FEEDBACK_URL', ''))
    ap.add_argument('--trainer-token', default=os.environ.get('TRAINER_TOKEN', ''))
    ap.add_argument('--feedback-dir', help='carpeta con revisiones ya descargadas (en lugar del servidor)')
    ap.add_argument('--base-url', default=os.environ.get('BASE_DATA_URL', BASE_URL))
    ap.add_argument('--no-base', action='store_true', help='no mezclar datos base (desaconsejado)')
    ap.add_argument('--work', default=os.environ.get('RETRAIN_WORK', '/tmp/bachebus-retrain'))
    ap.add_argument('--epochs', type=int, default=20)
    ap.add_argument('--hours', type=float, default=3.0, help='tiempo máximo de entrenamiento')
    ap.add_argument('--imgsz', type=int, default=512)
    ap.add_argument('--batch', type=int, default=16)
    ap.add_argument('--device', default='')
    ap.add_argument('--holdout', type=float, default=0.2)
    ap.add_argument('--min-holdout-pos', type=int, default=15, help='baches confirmados mínimos en el conjunto reservado')
    ap.add_argument('--min-new', type=int, default=20, help='revisiones nuevas mínimas desde el último modelo')
    ap.add_argument('--min-gain', type=float, default=0.005)
    ap.add_argument('--max-prec-drop', type=float, default=0.02)
    ap.add_argument('--max-base-drop', type=float, default=0.03)
    ap.add_argument('--max-device-share', type=float, default=0.25)
    ap.add_argument('--force', action='store_true', help='publicar aunque no cumpla los criterios (sigue evaluando)')
    ap.add_argument('--dry-run', action='store_true', help='entrenar y evaluar sin publicar')
    a = ap.parse_args()

    app = Path(a.app_dir).resolve(); work = Path(a.work); work.mkdir(parents=True, exist_ok=True)
    weights = app / 'train' / 'weights' / 'current.pt'
    model_json = app / 'model' / 'model.json'
    meta = json.load(open(model_json, encoding='utf-8'))
    polys = load_boundary(app / 'data' / 'valencia-municipio.geojson')
    out = {'changed': 'false', 'summary': ''}

    def finish(msg, code=0):
        out['summary'] = msg; log(msg)
        gh = os.environ.get('GITHUB_OUTPUT')
        if gh:
            with open(gh, 'a') as f:
                for k, v in out.items():
                    f.write(f'{k}={v}\n')
        sys.exit(code)

    fb_dir = Path(a.feedback_dir) if a.feedback_dir else work / 'feedback'
    if not a.feedback_dir:
        if not (a.feedback_url and a.trainer_token):
            finish('Sin servidor de revisiones configurado (FEEDBACK_URL / TRAINER_TOKEN): nada que hacer.')
        shutil.rmtree(fb_dir, ignore_errors=True); fb_dir.mkdir(parents=True)
        fetch_feedback(a.feedback_url, a.trainer_token, fb_dir)
    items = read_feedback(fb_dir, polys, a.max_device_share)
    hold = [m for m in items if is_holdout(m['id'], a.holdout)]
    train = [m for m in items if not is_holdout(m['id'], a.holdout)]
    n_hold_pos = sum(m['verdict'] == 'si' for m in hold)
    last_n = int(meta.get('feedback', {}).get('train_items', 0))
    log(f'revisiones válidas: {len(items)} (sí {sum(m["verdict"] == "si" for m in items)}, no {sum(m["verdict"] == "no" for m in items)}) · '
        f'entrenamiento {len(train)} · reservadas {len(hold)} ({n_hold_pos} baches)')
    if not a.force:
        if len(train) - last_n < a.min_new:
            finish(f'Solo {len(train) - last_n} revisiones nuevas para entrenar (mínimo {a.min_new}): se mantiene el modelo actual.')
        if n_hold_pos < a.min_holdout_pos:
            finish(f'Solo {n_hold_pos} baches confirmados en el conjunto reservado (mínimo {a.min_holdout_pos}): se mantiene el modelo actual.')

    from ultralytics import YOLO
    _m = YOLO(str(weights)); names = [_m.names[i] for i in sorted(_m.names)]; del _m
    base = [] if a.no_base else base_items(work, a.base_url)
    random.Random(0).shuffle(base)
    base_val = [b for b in base if is_holdout(b['id'], 0.1)]
    base_train = [b for b in base if not is_holdout(b['id'], 0.1)]

    ds = work / 'dataset'; shutil.rmtree(ds, ignore_errors=True)
    write_split(ds, 'train', train, names, repeat=2)
    write_split(ds, 'train', base_train, names)
    write_split(ds, 'val', hold or base_val[:100], names)
    write_split(ds, 'val', base_val[:100], names)
    (ds / 'data.yaml').write_text(f'path: {ds}\ntrain: images/train\nval: images/val\nnames:\n' + ''.join(f'  {i}: {n}\n' for i, n in enumerate(names)))

    log('evaluando el modelo actual…')
    old_h, old_b = evaluate(weights, hold, a.imgsz), evaluate(weights, base_val, a.imgsz)
    log('ajuste fino…')
    YOLO(str(weights)).train(data=str(ds / 'data.yaml'), epochs=a.epochs, time=a.hours, imgsz=a.imgsz, batch=a.batch, device=a.device or None,
                             workers=min(4, os.cpu_count() or 2), project=str(work), name='ft', exist_ok=True, optimizer='AdamW', lr0=0.0005,
                             warmup_epochs=1, close_mosaic=3, patience=10, cos_lr=True, degrees=2.0, perspective=0.0005, hsv_v=0.5, plots=False)
    best = work / 'ft' / 'weights' / 'best.pt'
    log('evaluando el modelo nuevo…')
    new_h, new_b = evaluate(best, hold, a.imgsz), evaluate(best, base_val, a.imgsz)

    rep = ['| | AP50 reservadas | Precisión reservadas | Exhaustividad reservadas | Falsas alarmas en rechazados | AP50 datos base |', '|---|---|---|---|---|---|']
    for lab, h, b in (('Actual', old_h, old_b), ('Nuevo', new_h, new_b)):
        g = lambda d, k: '–' if not d or d.get(k) is None else f'{d[k]:.3f}'
        rep.append(f'| {lab} | {g(h, "ap50")} | {g(h, "precision")} | {g(h, "recall")} | {g(h, "false_alarm_on_rejected")} | {g(b, "ap50")} |')
    report = '\n'.join(rep); log('\n' + report)
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as f:
            f.write(f'## Reentrenamiento BacheBus\n\n{len(train)} revisiones para entrenar, {len(hold)} reservadas.\n\n{report}\n')

    reasons = []
    if old_h and new_h:
        if new_h['ap50'] < old_h['ap50'] + a.min_gain:
            reasons.append(f'AP50 reservadas {new_h["ap50"]:.3f} < {old_h["ap50"]:.3f} + {a.min_gain}')
        if new_h['precision'] < old_h['precision'] - a.max_prec_drop:
            reasons.append(f'precisión {new_h["precision"]:.3f} cae más de {a.max_prec_drop}')
    if old_b and new_b and new_b['ap50'] < old_b['ap50'] - a.max_base_drop:
        reasons.append(f'AP50 datos base {new_b["ap50"]:.3f} cae más de {a.max_base_drop} (olvido)')
    if reasons and not a.force:
        finish('No mejora; se mantiene el modelo actual: ' + '; '.join(reasons))
    if a.dry_run:
        finish('Ensayo (--dry-run): el modelo nuevo no se publica.')

    sys.path.insert(0, str(HERE)); import train as T  # noqa: E402
    n = len(meta.get('history', [])) + 1
    name = f'baches-yolo26n-ft{n}'
    old_files = [p for p in (app / 'model').glob('*.onnx')]
    T.export_web(best, app / 'model', name, f'YOLO26n baches · reentrenado con revisiones (v{n})', {'holdout': new_h, 'base': new_b}, tuple(meta.get('inputHW', (384, 640))))
    for p in old_files:
        if p.name != name + '.onnx':
            p.unlink()
    new_meta = json.load(open(model_json, encoding='utf-8'))
    hist = meta.get('history', []) + [{'version': name, 'date': datetime.date.today().isoformat(), 'feedback_train': len(train), 'feedback_holdout': len(hold),
                                       'before': {'holdout': old_h, 'base': old_b}, 'after': {'holdout': new_h, 'base': new_b}, 'forced': bool(reasons)}]
    new_meta.update({'trainedOn': meta.get('trainedOn', '') + f' + {len(train)} revisiones de usuarios de València', 'license': meta.get('license', ''),
                     'feedback': {'train_items': len(train), 'holdout_items': len(hold)}, 'history': hist})
    model_json.write_text(json.dumps(new_meta, ensure_ascii=False, indent=2), encoding='utf-8')
    shutil.copy2(best, weights)
    bump_sw(app / 'sw.js')
    out['changed'] = 'true'
    finish(f'Publicado {name}: AP50 reservadas {old_h["ap50"] if old_h else "–"} → {new_h["ap50"] if new_h else "–"}')


if __name__ == '__main__':
    main()
