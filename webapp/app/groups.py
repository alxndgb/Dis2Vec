"""Group anchors: a MONDO category and the atlas diseases below it in the is_a graph.

A group anchor is a name that stands for a SET of diseases rather than one point on the map, for example "neuromuscular
disease". Broad categories (display_rules broad-term rule) are left off the map, but they are still atlas nodes with their
own gene links, so selecting one shows neighbours of that node only. Group members are the atlas diseases recorded under the
term in the release MONDO table raw/mondo/mondo_terms_13021.tsv.gz (the MONDO term each disease maps to and its is_a
ancestors; the table keeps the 1,124 terms with at least 5 atlas diseases below them). Display only: nothing here changes a
score or a ranking.
"""
from __future__ import annotations

import threading
from collections import defaultdict

from . import release_data as rd

_lock = threading.Lock()
_state: dict = {}
MIN_GROUP = 5                      # a term with fewer atlas diseases below it is an ordinary disease, not a group anchor


def _graph() -> dict:
    with _lock:
        if _state:
            return _state
        try:
            t = rd.mondo_disease_terms()
            under = defaultdict(set)
            for d, term in zip(t["disease_id"], t["term_id"]):
                if d != term:
                    under[term].add(d)
            names = dict(zip(rd.mondo_terms()["term_id"], rd.mondo_terms()["name"]))
            _state.update(under=dict(under), names=names, ok=True)
        except Exception as e:                       # never break the page: no groups, everything behaves as before
            _state.update(under={}, names={}, ok=False, error=f"{type(e).__name__}: {e}")
        _state["cache"] = {}
        return _state


def below(term_id: str) -> set:
    """Atlas diseases recorded strictly below term_id (release MONDO table)."""
    return set(_graph()["under"].get(term_id, ()))


def members(store, term_id: str) -> list:
    """Atlas disease ids below term_id in this release's store, in atlas order. The term itself is not a member."""
    g = _graph()
    key = (store.version, term_id)
    hit = g["cache"].get(key)
    if hit is None:
        b = below(term_id)
        hit = [d for d in store.ids if d in b and d != term_id]
        g["cache"][key] = hit
    return hit


def label_of(term_id: str) -> str | None:
    return _graph()["names"].get(term_id)


def info(store, term_id: str) -> dict | None:
    """Group description for a disease id, or None when it is an ordinary disease (fewer than MIN_GROUP atlas diseases below it)."""
    if term_id not in store.pos:
        return None
    from . import display_rules
    m = members(store, term_id)
    broad = display_rules.is_broad(term_id)
    if len(m) < MIN_GROUP and not broad:
        return None
    return {"id": term_id, "n_members": len(m), "broad": bool(broad), "on_map": not broad}
