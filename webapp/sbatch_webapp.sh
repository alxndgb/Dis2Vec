#!/usr/bin/env bash
# Run the DisAtlas web interface as a Slurm batch job (HPC clusters). Submit from the repository root:
#   sbatch webapp/sbatch_webapp.sh            # then open http://<node>:${DISATLAS_PORT:-8000}/ (tunnel if needed)
# Partition, time and resources are site settings: pass them to sbatch (-p, -t, -c, --mem) as your cluster requires.
#SBATCH -J disatlas-web
#SBATCH -c 4
#SBATCH --mem=16G
#SBATCH -o slurm-disatlas-web-%j.out
set -euo pipefail
exec webapp/run_webapp.sh --host 0.0.0.0 --port "${DISATLAS_PORT:-8000}"
