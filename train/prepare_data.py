#!/usr/bin/env python3
# SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
"""Prepara el conjunto de entrenamiento de BacheBus en formato YOLO.

Fuentes que admite (combínalas):
  --rdd DIR         RDD2022 descomprimido (carpetas <País>/train/images y <País>/train/annotations/xmls, Pascal VOC).
  --yolo DIR        Conjuntos ya en formato YOLO de una sola clase «bache» (imágenes .jpg + .txt con el mismo nombre).
  --valencia DIR    Exportaciones de BacheBus («Recortes para reentrenar») ya corregidas en CVAT/Label Studio,
                    exportadas como YOLO con las clases de CLASSES. Se repiten --valencia-repeat veces para
                    pesar más el dominio local (puesto de conducción, calzadas y marcas viales de València).

Clases: el modelo aprende también «negativos difíciles» para no confundirlos con baches.
La app solo avisa de la clase 0 (bache); el resto sirve para que el detector aprenda a descartarlas.
"""
import argparse, hashlib, os, random, shutil, sys
import xml.etree.ElementTree as ET
from pathlib import Path

CLASSES = ['bache', 'tapa', 'marca_vial', 'parche', 'piel_cocodrilo']
# RDD2022: D40 bache · D50 tapa de registro · D43/D44 paso de cebra / línea borrosa · Repair parche · D20 piel de cocodrilo.
RDD_MAP = {'D40': 0, 'D50': 1, 'D43': 2, 'D44': 2, 'Repair': 3, 'D20': 4}
IMG_EXT = {'.jpg', '.jpeg', '.png'}


def link(src, dst):
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        return
    try:
        os.symlink(os.path.abspath(src), dst)
    except OSError:
        shutil.copy2(src, dst)


def split_of(key, val):
    h = int(hashlib.md5(key.encode()).hexdigest()[:8], 16) / 0xFFFFFFFF
    return 'val' if h < val else 'train'


def add(out, split, name, img, lines):
    link(img, out / 'images' / split / (name + Path(img).suffix.lower()))
    (out / 'labels' / split).mkdir(parents=True, exist_ok=True)
    (out / 'labels' / split / (name + '.txt')).write_text('\n'.join(lines) + ('\n' if lines else ''))


def from_rdd(root, out, val, countries, stats):
    for xml in sorted(Path(root).rglob('*.xml')):
        if countries and not any(c.lower() in str(xml).lower() for c in countries):
            continue
        t = ET.parse(xml).getroot()
        img = None
        for cand in [xml.parent.parent.parent / 'images' / (xml.stem + '.jpg'), xml.parent.parent / 'images' / (xml.stem + '.jpg')]:
            if cand.exists():
                img = cand; break
        if img is None:
            continue
        W = float(t.findtext('size/width') or 0); H = float(t.findtext('size/height') or 0)
        if W <= 0 or H <= 0:
            continue
        lines = []
        for o in t.findall('object'):
            c = RDD_MAP.get((o.findtext('name') or '').strip())
            if c is None:
                continue
            b = o.find('bndbox')
            x1, y1, x2, y2 = (float(b.findtext(k)) for k in ('xmin', 'ymin', 'xmax', 'ymax'))
            if x2 - x1 < 2 or y2 - y1 < 2:
                continue
            lines.append(f'{c} {(x1 + x2) / 2 / W:.6f} {(y1 + y2) / 2 / H:.6f} {(x2 - x1) / W:.6f} {(y2 - y1) / H:.6f}')
            stats[c] += 1
        # Se conservan también imágenes sin baches (negativos) para reducir falsos positivos.
        parts = xml.parts
        country = parts[parts.index('train') - 1] if 'train' in parts and parts.index('train') > 0 else xml.parent.parent.parent.name
        name = 'rdd_' + country + '_' + xml.stem
        add(out, split_of(name, val), name, img, lines)
        stats['img'] += 1


def from_yolo(root, out, val, prefix, stats, repeat=1, keep_classes=False):
    for img in sorted(p for p in Path(root).rglob('*') if p.suffix.lower() in IMG_EXT):
        lab = img.with_suffix('.txt')
        if not lab.exists():
            alt = Path(str(img).replace('/images/', '/labels/')).with_suffix('.txt')
            lab = alt if alt.exists() else None
        lines = []
        for ln in (lab.read_text().splitlines() if lab else []):
            p = ln.split()
            if len(p) != 5:
                continue
            c = int(p[0]) if keep_classes else 0
            if c >= len(CLASSES):
                continue
            lines.append(' '.join([str(c)] + p[1:])); stats[c] += 1
        base = f'{prefix}_{hashlib.md5(str(img).encode()).hexdigest()[:10]}'
        split = split_of(base, val)
        for r in range(repeat if split == 'train' else 1):
            add(out, split, base + (f'_r{r}' if r else ''), img, lines)
        stats['img'] += 1


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--out', required=True)
    ap.add_argument('--rdd')
    ap.add_argument('--countries', nargs='*', default=['Japan', 'Czech', 'India', 'United_States', 'Norway'])
    ap.add_argument('--yolo', nargs='*', default=[])
    ap.add_argument('--valencia', nargs='*', default=[])
    ap.add_argument('--valencia-repeat', type=int, default=3)
    ap.add_argument('--val', type=float, default=0.1)
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    stats = {i: 0 for i in range(len(CLASSES))}; stats['img'] = 0
    if a.rdd:
        from_rdd(a.rdd, out, a.val, a.countries, stats)
    for i, d in enumerate(a.yolo):
        from_yolo(d, out, a.val, f'ext{i}', stats)
    for i, d in enumerate(a.valencia):
        from_yolo(d, out, a.val, f'vlc{i}', stats, repeat=a.valencia_repeat, keep_classes=True)
    names = '\n'.join(f'  {i}: {n}' for i, n in enumerate(CLASSES))
    (out / 'data.yaml').write_text(f'path: {out.resolve()}\ntrain: images/train\nval: images/val\nnames:\n{names}\n')
    print('imágenes:', stats['img'], '| instancias por clase:', {CLASSES[i]: stats[i] for i in range(len(CLASSES))})
    if stats[0] == 0:
        sys.exit('No se encontró ninguna instancia de «bache»: revisa las rutas.')


if __name__ == '__main__':
    main()
