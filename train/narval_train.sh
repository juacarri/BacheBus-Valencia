#!/bin/bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0 · BacheBus València © 2026 Juan Pedro Carbonell-Rivera
# Entrenamiento de BacheBus en Narval (Alliance). Los nodos de cálculo no tienen Internet:
# prepara antes, desde un nodo de acceso, el entorno, los datos y los pesos (ver train/README.md).
#SBATCH --job-name=bachebus-yolo26
#SBATCH --account=def-CAMBIAR          # tu cuenta de asignación
#SBATCH --gpus-per-node=a100:1
#SBATCH --cpus-per-task=12
#SBATCH --mem=64G
#SBATCH --time=0-12:00
#SBATCH --output=%x-%j.out

set -euo pipefail
module load StdEnv/2023 python/3.11      # comprueba versiones con: module spider python
source "$HOME/venvs/bachebus/bin/activate"
export YOLO_CONFIG_DIR="$SCRATCH/ultralytics_cfg"   # aquí debe estar Arial.ttf (descargado en el nodo de acceso)
export YOLO_OFFLINE=1

# Copia los datos al disco local del nodo (mucho más rápido que /scratch para leer miles de imágenes).
mkdir -p "$SLURM_TMPDIR/data"
tar -xf "$SCRATCH/bachebus/data.tar" -C "$SLURM_TMPDIR/data"
sed -i "s#^path: .*#path: $SLURM_TMPDIR/data/bachebus_data#" "$SLURM_TMPDIR/data/bachebus_data/data.yaml"

cd "$SCRATCH/bachebus/app/train"
python train.py \
  --data "$SLURM_TMPDIR/data/bachebus_data/data.yaml" \
  --model "$SCRATCH/bachebus/weights/yolo26s.pt" \
  --epochs 150 --imgsz 640 --device 0 --workers 10 \
  --project "$SCRATCH/bachebus/runs" --name "yolo26s-$SLURM_JOB_ID" \
  --export-name "baches-yolo26s-$SLURM_JOB_ID" --out "$SCRATCH/bachebus/model_out"
