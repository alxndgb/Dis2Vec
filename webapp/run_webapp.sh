#!/usr/bin/env bash
# Start the DisAtlas web interface.
#
#   webapp/run_webapp.sh [--port 8000] [--host 127.0.0.1]
#
# Reads only the release data folder (data/, with data/zenodo unpacked from the Zenodo record) and writes only to
# webapp/run/ (git-ignored). Chat is off unless DISATLAS_CHAT is set (see webapp/README.md and webapp/.env.example).
# Settings can be put in webapp/.env (git-ignored, mode 600); it is read here and never committed.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(dirname "$HERE")"
PORT=8000; HOST=127.0.0.1
while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="$2"; shift 2;;
    --host) HOST="$2"; shift 2;;
    *) echo "unknown option $1" >&2; exit 2;;
  esac
done
if [ -f "$HERE/.env" ]; then
  if [ "$({ stat -c %a "$HERE/.env" 2>/dev/null || stat -f %Lp "$HERE/.env"; })" != "600" ]; then echo "webapp/.env must be mode 600 (chmod 600 webapp/.env)" >&2; exit 1; fi
  set -a; . "$HERE/.env"; set +a
fi
PY="${PYTHON:-$REPO/.venv/bin/python}"
[ -d "$REPO/data/zenodo/model_outputs" ] || { echo "data/zenodo is missing: unpack the Zenodo record first (see README.md)" >&2; exit 1; }
export DISATLAS_CHAT="${DISATLAS_CHAT:-off}"
mkdir -p "$HERE/run"
cd "$HERE"
echo "DisAtlas web interface on http://$HOST:$PORT/  (chat: $DISATLAS_CHAT)"
# scripts/supervise.py runs uvicorn and starts it again when the chat watchdog asks for a restart (exit code 75)
exec "$PY" scripts/supervise.py --host "$HOST" --port "$PORT" --app-dir "$HERE"
