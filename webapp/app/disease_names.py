"""Disease names for ids that have no label in the store: the release map table (derived/fig5_clustering/disease_map_k55.tsv.gz)
and the release MONDO term names (raw/mondo/mondo_terms.tsv). An id with no name in either is shown as its id.
"""
from __future__ import annotations

import functools

from . import release_data as rd


@functools.lru_cache(maxsize=1)
def _names() -> dict:
    out = {}
    try:
        t = rd.mondo_terms()
        out.update(zip(t["term_id"].astype(str), t["name"].astype(str)))
    except Exception:  # noqa: BLE001
        pass
    try:
        m = rd.disease_map()
        out.update((d, l) for d, l in zip(m["disease_id"], m["label"]) if isinstance(l, str) and l)
    except Exception:  # noqa: BLE001
        pass
    return out


def fill(ids, labels) -> tuple[list[str], list[str]]:
    """(labels, sources): keeps a given label ("meta"), else the release name ("release"), else the id ("id")."""
    N = _names()
    out, src = [], []
    for d, l in zip(ids, labels):
        if isinstance(l, str) and l:
            out.append(l); src.append("meta")
        elif str(d) in N:
            out.append(N[str(d)]); src.append("release")
        else:
            out.append(str(d)); src.append("id")
    return out, src
