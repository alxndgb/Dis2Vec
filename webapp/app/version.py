"""Webapp version shown at the top left of the page (GET /api/version).

version  - webapp/VERSION, bumped by hand for each release of the web app (independent of the DisAtlas data release)
build    - first 8 hex of a SHA-1 over the served code (webapp/app/**/*.py, webapp/static/*, webapp/VERSION), so any
           code change shows a new build even if VERSION was not bumped
started  - when this server process started (UTC, ISO 8601)
"""
from __future__ import annotations

import hashlib
import os
from datetime import datetime, timezone

_WEBAPP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _read_version() -> str:
    try:
        return open(os.path.join(_WEBAPP, "VERSION")).read().strip() or "unknown"
    except OSError:
        return "unknown"


def _build_hash() -> str:
    h = hashlib.sha1()
    files = []
    for sub, exts in (("app", (".py",)), ("static", (".js", ".css", ".html"))):
        for root, dirs, names in os.walk(os.path.join(_WEBAPP, sub)):
            dirs[:] = sorted(d for d in dirs if d != "__pycache__")
            files += [os.path.join(root, n) for n in names if n.endswith(exts)]
    files.append(os.path.join(_WEBAPP, "VERSION"))
    for f in sorted(files):
        try:
            data = open(f, "rb").read()
        except OSError:
            continue
        h.update(os.path.relpath(f, _WEBAPP).encode() + b"\0" + data + b"\0")
    return h.hexdigest()[:8]


VERSION = _read_version()
BUILD = _build_hash()
STARTED = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def info() -> dict:
    return {"version": VERSION, "build": BUILD, "started": STARTED}
