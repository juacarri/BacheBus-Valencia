# Entrenar el modelo de baches para València

El modelo incluido en `model/` es **provisional**: YOLO26n ajustado durante poco más de una hora en CPU con 1.094 fotos de baches recogidas de la web (conjunto de Chitale et al., IVCNZ 2020). Sirve para probar la app de principio a fin, pero no ha visto calzadas de València ni la vista desde un autobús. Este directorio contiene lo necesario para entrenar el modelo bueno.

## 1. Clases

| id | clase | para qué sirve |
|---|---|---|
| 0 | `bache` | lo único que la app comunica a Ocoval |
| 1 | `tapa` | tapas de registro, alcantarillas, rejillas e imbornales (se confunden mucho con baches) |
| 2 | `marca_vial` | pasos de cebra, flechas, texto «BUS» del carril bus, líneas, sobre todo si están borrosas |
| 3 | `parche` | reparaciones de asfalto ya hechas (manchas oscuras rectangulares) |
| 4 | `piel_cocodrilo` | fisuración en malla, a menudo antesala del bache |

Las clases 1–4 son negativos difíciles: el detector aprende a separarlas del bache en lugar de dispararse con ellas. En València conviene etiquetar además como `marca_vial` o `tapa` los raíles de tranvía, el adoquinado del centro y las sombras fuertes de arbolado si provocan falsos positivos (o dejarlas sin etiqueta como imagen negativa).

## 2. Datos

1. **RDD2022** (47.420 imágenes de 6 países, Pascal VOC, licencia CC BY-SA 4.0). Descarga desde Figshare o el repositorio `sekilab/RoadDamageDetector`. Incluye `D40` bache, `D50` tapa, `D43`/`D44` marcas viales borrosas y `Repair` en parte de los países; `prepare_data.py` los mapea a las clases de arriba.
2. **Conjuntos de una sola clase «bache»** en formato YOLO (p. ej. el de Chitale et al. que usa el modelo provisional).
3. **Imágenes de València desde el autobús**, lo que más mejora el resultado:
   - En la app, *Ajustes → Guardar recortes de calzada para reentrenar*.
   - Haz rutas normales. En el resumen, marca como «No es un bache» los falsos positivos.
   - *Exportar → Recortes para reentrenar* descarga un ZIP con los recortes de calzada y pre-etiquetas del modelo, más las fotos descartadas.
   - Corrige las etiquetas en CVAT o Label Studio con las 5 clases y expórtalas en formato YOLO.
   - Con 1.500–3.000 recortes revisados de varias rutas, horas del día y meteorología el modelo se adapta bien al dominio local.

```bash
python prepare_data.py --out /datos/bachebus_data \
  --rdd /datos/RDD2022 --countries Japan Czech India United_States Norway \
  --yolo /datos/pothole_chitale \
  --valencia /datos/valencia_cvat_export_1 /datos/valencia_cvat_export_2 --valencia-repeat 3
```

## 3. Entrenar

Cualquier GPU con CUDA (Colab, estación de trabajo, Narval):

```bash
pip install ultralytics onnx onnxslim
python train.py --data /datos/bachebus_data/data.yaml --model yolo26s.pt --epochs 150 --imgsz 640 --device 0
```

`yolo26s` es el equilibrio recomendado (unos 9 M de parámetros): en móviles con WebGPU va holgado a 6 fps. Para móviles modestos sin WebGPU usa `yolo26n`. Al terminar, `train.py` exporta `model/<nombre>.onnx` (entrada 384×640, salida sin NMS `[1,300,6]`) y `model/model.json` con las clases y métricas. Copia ambos a la carpeta `model/` de la app y cambia la versión de caché en `sw.js` (`bachebus-v1` → `bachebus-v2`) para que los móviles descarguen el modelo nuevo.

### En Narval

Los nodos de cálculo no tienen Internet. Desde un nodo de acceso:

```bash
module load StdEnv/2023 python/3.11
virtualenv --no-download $HOME/venvs/bachebus && source $HOME/venvs/bachebus/bin/activate
pip install --no-index --upgrade pip
pip install ultralytics onnx onnxslim        # si falla opencv-python, instala opencv-python-headless o usa el módulo opencv
mkdir -p $SCRATCH/bachebus/weights $SCRATCH/ultralytics_cfg
python -c "from ultralytics import YOLO; YOLO('yolo26s.pt')" && mv yolo26s.pt $SCRATCH/bachebus/weights/
curl -L -o $SCRATCH/ultralytics_cfg/Arial.ttf https://ultralytics.com/assets/Arial.ttf
python prepare_data.py --out $SCRATCH/bachebus/bachebus_data ...   # rutas de tus datos
tar -C $SCRATCH/bachebus -chf $SCRATCH/bachebus/data.tar bachebus_data   # -h copia los ficheros enlazados
```

Copia la carpeta de la app a `$SCRATCH/bachebus/app`, edita `--account` en `narval_train.sh` y lánzalo con `sbatch narval_train.sh`.

## 4. Reentrenamiento automático con las revisiones de los usuarios

`retrain.py` parte de `weights/current.pt` (el modelo publicado), descarga las revisiones «sí / no» del servidor, aparta de forma estable un 20 % como conjunto reservado, hace un ajuste fino mezclando los datos base y solo publica el modelo nuevo si mejora al actual en ese conjunto reservado sin perder precisión ni olvidar los datos base. Lo lanza cada semana `.github/workflows/retrain.yml`; detalles y criterios en el README principal.

```bash
python retrain.py --feedback-url https://tu-servidor --trainer-token XXX --dry-run   # evalúa sin publicar
```

Las revisiones se convierten en etiquetas con las clases del modelo actual: «sí» → `bache`; «no» con motivo `tapa`, `marca_vial` o `parche` → esa clase si el modelo la tiene; el resto → imagen negativa. Así, al pasar a un modelo de 5 clases (sección 3), los «no» empiezan a enseñar también las clases negativas.

## 5. Validar antes de publicar

- Reserva una o dos rutas completas de València solo para validación (no las mezcles con entrenamiento).
- Mira sobre todo la **precisión de la clase bache**: cada falso positivo es un aviso erróneo a Ocoval.
- Ajusta en la app el umbral de confianza y las «detecciones mínimas» con esas rutas.

## Licencias

Los scripts de este directorio son CC BY-NC-SA 4.0, como el resto de BacheBus. Los modelos que produzcan heredan la licencia del software y de los datos con que se entrenan: Ultralytics YOLO es AGPL-3.0 (incompatible con la cláusula «no comercial»; ver `../model/LICENSE-MODEL.md`) y RDD2022 es CC BY-SA 4.0 y pide citar a Arya et al. Para un modelo sin AGPL, entrena un detector con licencia permisiva (p. ej. RF-DETR, Apache-2.0) y expórtalo a ONNX con salida `[1,300,6]`. Revisa las licencias de cualquier otro conjunto que añadas.
