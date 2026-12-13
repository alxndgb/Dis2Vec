"""GET /api/map?release=&layout= : 2-D disease map of the web interface.

layout=manuscript (default): the Figure 5 map of the release, read through release_data from
derived/fig5_clustering/disease_map_k55.tsv.gz: Isomap (k=15) on 1 - 5-seed mean cosine of the final gene-anchored model,
after the similarity transform used for the figure (map_x, map_y), and the K = 55 k-medoids cluster of each disease.
layout=umap is not shipped; it falls back to a 2-D PCA of the seed-mean embedding (method='pca-fallback').
Responses are cached per (release, layout) in memory.
"""
from __future__ import annotations

import threading

import numpy as np
import pandas as pd
from fastapi import APIRouter, HTTPException, Query, Request

from . import release_data as rd

router = APIRouter()
_cache: dict[str, dict] = {}
_lock = threading.Lock()


def _manuscript(version):
    if version != rd.RELEASE or not rd.exists("disease_map"):
        return None
    m = rd.disease_map()
    df = pd.DataFrame(dict(disease_id=m["disease_id"], x=m["map_x"], y=m["map_y"], cluster=m["cluster"]))
    meta = dict(layout="Isomap, k=15, on 1 - 5-seed mean cosine (manuscript Figure 5)",
                cluster="k-medoids, K=55, on 1 - 5-seed mean cosine", K=55, sources=[rd.FILES["disease_map"]],
                note="Figure 5 map of the release")
    return df, "isomap", meta


def _pca_fallback(store):
    M = np.mean([store.X[s] for s in sorted(store.X)], axis=0)
    M = M - M.mean(0, keepdims=True)
    U, S, _ = np.linalg.svd(M, full_matrices=False)
    xy = U[:, :2] * S[:2]
    return pd.DataFrame(dict(disease_id=store.ids, x=xy[:, 0], y=xy[:, 1], cluster=None))


def _build(store, layout="manuscript") -> dict:
    params = None
    ms = _manuscript(store.version) if layout == "manuscript" else None
    if ms is not None:
        df, method, params = ms
    else:
        df, method = _pca_fallback(store), "pca-fallback"
    if "cluster" not in df.columns:
        df["cluster"] = None
    points = []
    for d, x, y, c in zip(df["disease_id"], df["x"], df["y"], df["cluster"]):
        i = store.pos.get(str(d))
        if i is None:          # coordinate for an id not in this release: skip
            continue
        points.append(dict(id=store.ids[i], label=store.labels[i], x=round(float(x), 4), y=round(float(y), 4),
                           disease_class=store.disease_class[i], is_cancer=store.is_cancer[i],
                           cluster=None if c is None or (isinstance(c, float) and np.isnan(c)) else int(c)))
    n_unmapped = len(store.ids) - len(points)
    return dict(release=store.version, method=method, layout=layout if ms is not None else "umap" if method == "umap"
                else method, meta=params, n=len(points), n_unmapped=n_unmapped,
                n_clusters=len({q["cluster"] for q in points if q["cluster"] is not None}), points=points)


def _without_broad(m: dict) -> dict:
    # broad-term display rule: the points of the very broad categories are left off the map; clusters, scores and the stored
    # layout are untouched (n_clusters is kept from the full layout)
    from . import display_rules
    B = display_rules.broad_ids()
    keep = [p for p in m["points"] if p["id"] not in B]
    gone = [p["id"] for p in m["points"] if p["id"] in B]
    return {**m, "points": keep, "n": len(keep), "n_hidden_broad": len(gone), "hidden_broad_ids": gone, "rules": "broad_terms"}


@router.get("/api/map")
def get_map(request: Request, release: str | None = Query(None),
            layout: str = Query("manuscript", pattern="^(manuscript|umap)$"), rules: bool = Query(True)):
    # rules=1 (default): broad terms left off. rules=0: the unfiltered map, byte-identical to the earlier versions. A direct Python
    # call (atlas_guide.py) passes no rules value, so it always gets the unfiltered map.
    rules = rules if isinstance(rules, bool) else False
    try:
        store = request.app.state.reg.get(release)
    except KeyError as e:
        raise HTTPException(404, str(e).strip("'\""))
    key = (store.version, layout)
    if key not in _cache:
        with _lock:
            if key not in _cache:
                _cache[key] = _build(store, layout)
    if not rules:
        return _cache[key]
    fkey = key + ("broad",)
    if fkey not in _cache:
        with _lock:
            if fkey not in _cache:
                _cache[fkey] = _without_broad(_cache[key])
    return _cache[fkey]
