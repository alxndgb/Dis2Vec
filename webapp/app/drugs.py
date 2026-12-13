"""Drug layer: not available in this release.

The DisAtlas release data have no drug-disease tables (trials, approvals or drug names), so the web interface serves no drug
layer. The routes answer with available=false (search) or 404 (drug card), and _load() raises, so callers that degrade
gracefully (briefing, annotations, map links) show no drug information.
"""
from __future__ import annotations

import re

from fastapi import APIRouter, HTTPException, Query, Request

router = APIRouter()
STATUS_LABEL = {"approved": "Approved", "phase4": "Phase 4 trial", "phase3": "Phase 3", "phase2": "Phase 2",
                "phase1": "Phase 1", "other": "Trial, phase n/a"}
REASON = "the DisAtlas release data have no drug tables"


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(s).lower()).strip()


def available() -> bool:
    return False


def _load():
    raise RuntimeError(REASON)


def warm() -> None:
    return None


@router.get("/api/drugs")
def search_drugs(q: str = Query(""), limit: int = Query(20, ge=1, le=100), offset: int = Query(0, ge=0),
                 shuffle: int = Query(0, ge=0)):
    return {"available": False, "reason": REASON, "total": 0, "offset": 0, "results": []}


@router.get("/api/drug")
def drug_diseases(request: Request, id: str = Query(...), release: str | None = Query(None)):
    raise HTTPException(404, REASON)
