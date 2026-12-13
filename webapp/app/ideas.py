"""Starter ideas for the chat panel: 5 different, clickable questions per page load, built from DisAtlas data.

Every disease and gene named comes from the release's own tables (labelled diseases only, no raw ids). Pairs are a
disease and one of its top-8 neighbours, chosen with the same display rules as the pair panel (hub and
infectious-disease neighbours skipped). v4.10.0: skipping hubs here is a ranking choice for suggestion seeds only (a hub
pair makes a weak starter question); the pages and chat tools show hub diseases, shaded and tagged. Drug ideas name a disease only, never a drug-disease pair. Nothing here changes
a score; the chat answers each idea with its normal tools.
"""
from __future__ import annotations

import random
import re

from . import display_rules

_BAD = re.compile(r"susceptibility|, type \d|\(disease\)|^obsolete|not otherwise|unspecified|\bof\b.*\bof\b|related|"
                  r"(\b\d+[A-Z]?|\bgroup [A-Z0-9]+|\btype [0-9IVX]+[A-Z]?|\b[A-Z]|\bcomplementation group.*|, X-linked)$", re.I)
_STOP = {"syndrome", "disease", "disorder", "deficiency", "type", "autosomal", "recessive", "dominant", "congenital",
         "familial", "hereditary", "primary", "of", "the", "and", "with", "due", "to", "x-linked", "early", "onset", "late"}
CASE_PAIRS = [("MONDO:0016244", "MONDO:0100244"),
              ("MONDO:0019100", "MONDO:0100244"),
              ("MONDO:0005011", "MONDO:0005101")]


def _words(s):
    return {w for w in re.findall(r"[a-z0-9-]+", str(s).lower()) if w not in _STOP and len(w) > 2}
_pool: dict = {}


def _good(store, i) -> bool:
    lab = str(store.labels[i] or "")
    return (store.label_source[i] not in ("id", None, "") and 6 <= len(lab) <= 48 and "," not in lab and not _BAD.search(lab)
            and not lab.upper().startswith(("MONDO", "ORPHANET", "OMIM")) and not display_rules.is_infectious(store.ids[i])
            and not display_rules.is_hub(store.ids[i]) and not store.is_cancer[i])


def _diseases(store):
    k = ("d", store.version)
    if k not in _pool:
        _pool[k] = [i for i in range(len(store.ids)) if _good(store, i)]
    return _pool[k]


def _genes():
    if "g" not in _pool:
        try:
            from . import page_tools
            g2d = page_tools._gene_index()["g2d"]
            from . import release_data as _rd
            e2s = _rd.ens2sym()
            sym = lambda g: e2s.get(g) or e2s.get(g.split(":", 1)[-1]) or e2s.get("ENSEMBL:" + g.split(":", 1)[-1])
            _pool["g"] = sorted({sym(g) for g, d in g2d.items() if 8 <= len(d) <= 60 and sym(g)
                                 and re.fullmatch(r"[A-Z][A-Z0-9]{1,7}", str(sym(g)))})
        except Exception:
            _pool["g"] = []
    return _pool["g"]


def _pair(store, rng):
    D = _diseases(store)
    for _ in range(12):
        i = rng.choice(D)
        try:
            rows = store.neighbours(store.ids[i], k=8)["rows"]
        except Exception:
            continue
        wa = _words(store.labels[i])
        ok = [r for r in rows if not display_rules.is_hub(r["disease_id"]) and not display_rules.is_infectious(r["disease_id"])
              and _good(store, store.get(r["disease_id"])) and not (wa & _words(r["label"]))]   # cross-family pairs only
        if ok:
            return store.disease(i), rng.choice(ok)
    return None


def ideas(store, n: int = 5, seed: int | None = None) -> list[dict]:
    rng = random.Random(seed)
    D = _diseases(store)
    out, used = [], set()

    def add(kind, text):
        if text not in used:
            used.add(text); out.append({"kind": kind, "text": text})

    makers = [
        ("pair", lambda: (lambda p: p and f"Why are {p[0]['label']} and {p[1]['label']} close in DisAtlas? Trace the shared evidence.")(_pair(store, rng))),
        ("pair", lambda: (lambda p: p and f"Compare {p[0]['label']} with {p[1]['label']}: which genes and pathways do they share?")(_pair(store, rng))),
        ("rare", lambda: (lambda d: f"Which common diseases sit closest to {d['label']}, and what links them?")(store.disease(rng.choice([i for i in D if store.disease_class[i] == 'rare'] or D)))),
        ("map", lambda: (lambda d: f"Colour the map by the neighbours of {d['label']} and explain the pattern")(store.disease(rng.choice(D)))),
        ("gene", lambda: (lambda g: g and f"Which diseases in the atlas are linked to {g}, and do they cluster together?")(rng.choice(_genes()) if _genes() else None)),
        ("case", lambda: None if rng.random() < 0.5 else (lambda p: f"Walk me through why {store.disease(store.get(p[0]))['label']} and {store.disease(store.get(p[1]))['label']} are linked: which shared evidence matters most?")(rng.choice([p for p in CASE_PAIRS if p[0] in store.pos and p[1] in store.pos]))),
        ("explore", lambda: (lambda d: f"What surprising neighbours does {d['label']} have, and are they supported by the literature?")(store.disease(rng.choice(D)))),
    ]
    order = makers[:]
    rng.shuffle(order)
    kinds = set()
    for kind, mk in order + order:              # second pass only if a maker failed
        if len(out) >= n:
            break
        if kind in kinds and len(out) < n and any(k not in kinds for k, _ in order):
            continue
        try:
            t = mk()
        except Exception:
            t = None
        if t:
            add(kind, t); kinds.add(kind)
    return out[:n]
