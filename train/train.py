#!/usr/bin/env python3
# SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
"""Entrena el detector de BacheBus (Ultralytics YOLO26) y exporta el modelo para la web app.

Ejemplo (GPU):
  python train.py --data /ruta/datos/data.yaml --model yolo26s.pt --epochs 150 --imgsz 640 --device 0
Al terminar escribe model/<nombre>.onnx y model/model.json listos para copiar a la carpeta de la app.
"""
import argparse, csv, json, shutil
from pathlib import Path
from ultralytics import YOLO


def best_metrics(run):
    f = Path(run) / 'results.csv'
    if not f.exists():
        return {}
    rows = list(csv.DictReader(open(f)))
    key = next((k for k in rows[0] if k.strip() == 'metrics/mAP50(B)'), None)
    if not key:
        return {}
    best = max(rows, key=lambda r: float(r[key]))
    g = lambda k: round(float(next(v for kk, v in best.items() if kk.strip() == k)), 4)
    return {'epoch': int(float(best['epoch'])), 'mAP50': g('metrics/mAP50(B)'), 'mAP50_95': g('metrics/mAP50-95(B)'),
            'precision': g('metrics/precision(B)'), 'recall': g('metrics/recall(B)')}


def export_web(weights, outdir, name, label, metrics, input_hw=(384, 640)):
    m = YOLO(weights)
    p = Path(m.export(format='onnx', imgsz=list(input_hw), opset=17, simplify=True, end2end=True, dynamic=False))
    outdir = Path(outdir); outdir.mkdir(parents=True, exist_ok=True)
    dst = outdir / f'{name}.onnx'; shutil.copy2(p, dst)
    names = [m.names[i] for i in sorted(m.names)]
    meta = {'name': label, 'file': dst.name, 'version': name, 'inputHW': list(input_hw), 'names': names,
            'reportClasses': [names.index('bache')] if 'bache' in names else [0], 'output': 'end2end [1,300,6]', 'metrics': metrics}
    (outdir / 'model.json').write_text(json.dumps(meta, ensure_ascii=False, indent=2))
    print('Exportado:', dst, '\n', json.dumps(meta, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data', required=True)
    ap.add_argument('--model', default='yolo26s.pt', help='yolo26n.pt (más rápido en móviles modestos) o yolo26s.pt (más preciso)')
    ap.add_argument('--epochs', type=int, default=150)
    ap.add_argument('--imgsz', type=int, default=640)
    ap.add_argument('--batch', type=int, default=-1)
    ap.add_argument('--device', default='0')
    ap.add_argument('--workers', type=int, default=8)
    ap.add_argument('--project', default='runs')
    ap.add_argument('--name', default='bachebus')
    ap.add_argument('--export-name', default='baches-yolo26')
    ap.add_argument('--out', default='model')
    a = ap.parse_args()
    model = YOLO(a.model)
    model.train(data=a.data, epochs=a.epochs, imgsz=a.imgsz, batch=a.batch, device=a.device, workers=a.workers,
                project=a.project, name=a.name, exist_ok=True, cos_lr=True, patience=40, close_mosaic=15,
                # Aumentos pensados para la vista desde el autobús: poca rotación, algo de perspectiva,
                # cambios fuertes de luz (sol bajo, sombras de arbolado, noche con farolas) y desenfoque.
                degrees=2.0, perspective=0.0005, scale=0.5, fliplr=0.5, hsv_v=0.5, hsv_s=0.6, mixup=0.05,
                plots=True)
    run = Path(a.project) / a.name
    best = run / 'weights' / 'best.pt'
    metrics = best_metrics(run)
    export_web(best, a.out, a.export_name, f'{Path(a.model).stem} baches València', metrics)


if __name__ == '__main__':
    main()
