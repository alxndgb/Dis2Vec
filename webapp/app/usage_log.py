"""Optional append-only usage log (off by default).

Set DISATLAS_USAGE_LOG=<path> to switch it on; unset, nothing is written. Each line is one JSON event: ``turn`` (the
grounding tally and retrieval fingerprint of a chat turn, and the first 300 characters of the question), ``feedback``
(helpful / not helpful on a reply, user role) or ``event`` (a follow-up action). No credentials, cookies or owner ids are
ever written. Operators who switch it on should tell their users.
"""
from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path

PATH = Path(os.environ["DISATLAS_USAGE_LOG"]).expanduser() if os.environ.get("DISATLAS_USAGE_LOG") else None
_LOCK = threading.Lock()


def enabled() -> bool:
    return PATH is not None


def clip(text, n: int) -> str:
    t = " ".join(str(text or "").split())
    return t if len(t) <= n else t[: n - 1] + "…"


def append(event: dict) -> None:
    """Never raises: logging must not break a chat turn. No-op when the log is off."""
    if PATH is None:
        return
    try:
        row = {"ts": round(time.time(), 3), **event}
        line = json.dumps(row, default=str, ensure_ascii=False)
        with _LOCK:
            PATH.parent.mkdir(parents=True, exist_ok=True)
            with open(PATH, "a", encoding="utf-8") as fh:
                fh.write(line + "\n")
    except Exception:  # noqa: BLE001
        pass


def read() -> list[dict]:
    if PATH is None or not PATH.exists():
        return []
    out = []
    with open(PATH, encoding="utf-8") as fh:
        for ln in fh:
            try:
                out.append(json.loads(ln))
            except ValueError:
                continue
    return out
