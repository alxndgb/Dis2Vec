"""Display rules of the DisAtlas web interface (display only): infectious-last ordering (H51), the hub rule, the broad-term
rule and the specificity order (H54). All sets are computed from the release data (through release_data):

  infectious  atlas diseases recorded under MONDO:0005550 "infectious disease" (itself or an is_a ancestor) in
              raw/mondo/mondo_terms_13021.tsv.gz
  hub         diseases whose number of training-graph neighbours (raw/training_graph/training_graph_edges.parquet) is
              in the top 1% of all diseases (degree >= the 99th percentile)
  broad       atlas diseases that are MONDO terms with at least BROAD_MIN_ATLAS_DESCENDANTS atlas diseases below them
              (mondo_terms_13021); their points are left off the map when the rule is on
  specificity rows ordered by share x IDF, IDF = ln(N / degree) within each entity class (diseases: training-graph
              degree; genes and annotation items: number of diseases annotated), ties keep the incoming order; then
              infectious rows last and hub neighbours after the others

Nothing here changes a score, rank, k, neighbour count, clustering or embedding; it only adds flags that the page uses to
order and group rows.
"""
from __future__ import annotations

import math
import threading
from types import SimpleNamespace

import numpy as np
import pandas as pd

from . import release_data as rd

ROOT = "MONDO:0005550"
BROAD_MIN_ATLAS_DESCENDANTS = 200
RANKS = ("specificity", "contribution")
_lock = threading.Lock()
_state: dict = {}
_hub_state: dict = {}
_broad_state: dict = {}
_spec_state: dict = {}


def _term_counts() -> pd.Series:
    t = rd.mondo_disease_terms()
    return t[t["disease_id"] != t["term_id"]]["term_id"].value_counts()


# ------------------------------------------------------------------ H51 infectious set
def _load() -> dict:
    with _lock:
        if _state:
            return _state
        info = dict(rule="H51: MONDO:0005550 infectious disease and all is_a descendants; display ordering only", root=ROOT,
                    mondo_file=rd.FILES["mondo_disease_terms"])
        try:
            t = rd.mondo_disease_terms()
            ids = set(t.loc[t["term_id"] == ROOT, "disease_id"].astype(str)) | ({ROOT} & set(t["disease_id"]))
            info.update(ok=True, source="release MONDO term table", n_node_ids=len(ids), n_mondo_terms_in_branch=None,
                        mondo_data_version=None)
        except Exception as e:                       # never break the page: no flags, original order everywhere
            ids = set(); info.update(ok=False, error=f"{type(e).__name__}: {e}")
        _state.update(ids=ids, info=info)
        return _state


def is_infectious(disease_id) -> bool:
    return str(disease_id) in _load()["ids"]


def info() -> dict:
    return dict(_load()["info"])


def flag_rows(rows: list) -> list:
    """Adds row['infectious'] (bool) in place; nothing else in the row changes. Returns rows."""
    ids = _load()["ids"]
    for r in rows:
        r["infectious"] = str(r.get("disease_id")) in ids
    return rows


def stable_rerank(rows: list, on: bool = True) -> list:
    """New list: non-infectious rows in their original order, then infectious rows in their original order."""
    flag_rows(rows)
    if not on:
        return list(rows)
    return [r for r in rows if not r["infectious"]] + [r for r in rows if r["infectious"]]


# ------------------------------------------------------------------ hub rule
def _hubs() -> dict:
    with _lock:
        if _hub_state:
            return _hub_state
        info = dict(rule="Hub rule: diseases with a number of neighbours in the top 1% of all diseases are hub diseases; "
                         "they are shown in a lighter shade with a 'hub' tag and listed after the other rows (display only; "
                         "nothing is left out)", path=rd.FILES["training_graph"])
        try:
            deg = rd.degree()
            n_all = len(rd.model().ids)
            vals = np.array([deg.get(d, 0) for d in rd.model().ids], dtype=float)
            p99 = float(np.quantile(vals, 0.99))
            ids = {d for d in rd.model().ids if deg.get(d, 0) >= p99}
            info.update(ok=True, n_hubs=len(ids), degree_p99=p99, n_diseases=n_all)
        except Exception as e:
            ids = set(); info.update(ok=False, error=f"{type(e).__name__}: {e}")
        info["tooltip"] = _hub_tooltip(info)
        _hub_state.update(ids=ids, info=info)
        return _hub_state


def _hub_tooltip(info: dict) -> str:
    n, d = info.get("n_diseases"), info.get("degree_p99")
    return ("Hub disease: its number of neighbours in the training graph is in the top 1% of all "
            + (f"{int(n):,} " if isinstance(n, (int, float)) else "") + "diseases"
            + (f" (at least {int(math.ceil(d))} neighbours)" if isinstance(d, (int, float)) else "")
            + ". Almost every pair shares it, so it says little about one pair; shown in a lighter shade for completeness.")


def hub_tooltip() -> str:
    return _hubs()["info"]["tooltip"]


def is_hub(disease_id) -> bool:
    return str(disease_id) in _hubs()["ids"]


def hub_info() -> dict:
    return dict(_hubs()["info"])


# ------------------------------------------------------------------ broad-term rule
def _broad() -> dict:
    with _lock:
        if _broad_state:
            return _broad_state
        info = dict(rule=f"Broad-term rule: MONDO categories with at least {BROAD_MIN_ATLAS_DESCENDANTS} diseases of the atlas below "
                         "them in the MONDO is_a graph are left off the map (display only)", path=rd.FILES["mondo_disease_terms"],
                    min_atlas_descendants=BROAD_MIN_ATLAS_DESCENDANTS)
        try:
            cnt = _term_counts()
            atlas = set(rd.model().ids)
            names = dict(zip(rd.mondo_terms()["term_id"], rd.mondo_terms()["name"]))
            terms = [dict(id=t, label=names.get(t, t), n_atlas_descendants=int(n)) for t, n in cnt.items()
                     if n >= BROAD_MIN_ATLAS_DESCENDANTS and t in atlas]
            terms.sort(key=lambda x: -x["n_atlas_descendants"])
            info.update(ok=True, n_terms=len(terms))
        except Exception as e:
            terms = []; info.update(ok=False, error=f"{type(e).__name__}: {e}", n_terms=0)
        _broad_state.update(ids={t["id"] for t in terms}, terms=terms, info=info)
        return _broad_state


def is_broad(disease_id) -> bool:
    return str(disease_id) in _broad()["ids"]


def broad_ids() -> set:
    return set(_broad()["ids"])


def broad_info() -> dict:
    s = _broad()
    return {**s["info"], "terms": [dict(t) for t in s["terms"]], "display_only": True}


def hub_last(rows: list) -> list:
    """Stable display order: non-infectious non-hub, non-infectious hub, infectious non-hub, infectious hub."""
    return sorted(rows, key=lambda r: (bool(r.get("infectious")), bool(r.get("hub"))))


def order_intermediates(rows: list, rules: bool = True) -> dict:
    """Shared-intermediate display (pair trace). Every row is returned (v4.10.0: hubs are flagged, not left out).
    rules=True: within non-infectious and infectious rows, hub rows come after the others (stable); infectious last.
    rules=False: every row, original order. Adds row['hub'] and row['infectious']; values untouched.
    Returns {rows, n_hubs, n_hidden_hubs (always 0, kept for older clients), n_infectious, hub_tooltip}."""
    flag_rows(rows); H = _hubs()["ids"]
    for r in rows:
        r["hub"] = str(r.get("disease_id")) in H
    out = hub_last(rows) if rules else list(rows)
    return dict(rows=out, n_hubs=sum(r["hub"] for r in rows), n_hidden_hubs=0,
                n_infectious=sum(r["infectious"] for r in rows), hub_tooltip=hub_tooltip())


def rules_info() -> dict:
    i, h = info(), hub_info()
    return dict(infectious=dict(ok=i.get("ok"), root=i.get("root"), mondo_data_version=i.get("mondo_data_version"),
                                n_node_ids=i.get("n_node_ids"), n_mondo_terms=i.get("n_mondo_terms_in_branch")),
                hub=dict(ok=h.get("ok"), n_hubs=h.get("n_hubs"), degree_p99=h.get("degree_p99"), n_diseases=h.get("n_diseases"),
                         rule=h.get("rule"), tooltip=h.get("tooltip"), shown=True),
                display_only=True)





# ------------------------------------------------------------------ H54 specificity rule (display only)
def _rank_neighbours(Nb: pd.DataFrame, idf: dict, ids_inf: set, rank: str = "specificity") -> pd.DataFrame:
    """Shared neighbour diseases: share of the walk mass x disease IDF (descending; ties keep the incoming order), then
    infectious diseases last. rank='contribution' keeps the incoming (contribution) order before the infectious rule."""
    D = Nb.copy()
    if rank == "specificity":
        key = D["frac_of_M2"].astype(float) * D["neighbour"].astype(str).map(idf.get("disease", {})).fillna(0.0)
        D = D.iloc[np.lexsort((np.arange(len(D)), -key.to_numpy()))]
    inf = D["neighbour"].astype(str).isin(ids_inf).to_numpy()
    return D.iloc[np.lexsort((np.arange(len(D)), inf))].copy()


def _rank_trace_items(T: pd.DataFrame, idf: dict, rx: set, rank: str = "specificity") -> pd.DataFrame:
    """Items and genes: share x IDF within each level (descending, ties keep the incoming order); items with no share
    are ordered by IDF alone; infection items (rx) last."""
    out = []
    for lvl in ("module", "gene"):
        D = T[T["level"] == lvl].copy()
        if not len(D):
            continue
        w = D["idf"].astype(float).fillna(0.0).to_numpy()
        sh = D["frac_of_M2"].astype(float).to_numpy() if "frac_of_M2" in D else np.full(len(D), np.nan)
        key = np.where(np.isnan(sh), w, sh * w)
        D = D.iloc[np.lexsort((np.arange(len(D)), -key))]
        inf = D["item"].astype(str).isin(rx).to_numpy()
        out.append(D.iloc[np.lexsort((np.arange(len(D)), inf))])
    rest = T[~T["level"].isin(("module", "gene"))]
    return pd.concat(out + [rest], ignore_index=True) if out else T


def _spec() -> dict:
    with _lock:
        if _spec_state:
            return _spec_state
        info = dict(rule="H54 specificity rule: share of walk mass x IDF, then infectious last (display only)",
                    path="webapp/app/display_rules.py")
        try:
            N = len(rd.model().ids)
            deg = rd.degree()
            idf = dict(disease={d: math.log(N / k) for d, k in deg.items() if k > 0})
            g = rd.gene_edges()
            gc = g.drop_duplicates(["disease_id", "gene_symbol"])["gene_symbol"].astype(str).value_counts()
            idf["gene"] = {e: math.log(N / k) for e, k in gc.items()}
            rx: set = set()                           # Reactome infection branch: not in the release data
            info.update(ok=True, N_diseases=N, n_idf={k: len(v) for k, v in idf.items()}, n_reactome_infectious=0)
            _spec_state.update(mod=SimpleNamespace(rank_neighbours=_rank_neighbours, rank_trace_items=_rank_trace_items),
                               idf=idf, rx=rx)
        except Exception as e:
            info.update(ok=False, error=f"{type(e).__name__}: {e}")
        _spec_state["info"] = info
        return _spec_state


def spec_info() -> dict:
    return dict(_spec()["info"])


def rank_walk_trace(tr: dict, rules: bool = True, rank: str = "specificity") -> dict:
    """Display ordering of a walk-mass trace (walk_trace.trace output). Values are never changed.
    rules=False: every row in contribution order (raw). rules=True, rank='contribution': H51 (hub shared
    diseases after the others, infectious diseases last; modules/genes in contribution order). rules=True,
    rank='specificity': H54. v4.10.0: hub diseases are never dropped; row['hub'] flags them.
    Returns dict(modules, genes, neighbours, n_hubs, n_hidden_hubs (always 0), ...) as lists of row dicts with flags."""
    import pandas as pd
    assert rank in RANKS, rank
    S = _spec()
    if rank == "specificity" and not S["info"].get("ok"):
        rank = "contribution"                      # tables missing: fall back, and say so in the response
    T = tr["items"].copy(); Nb = tr["neighbours"].copy()
    ids_inf = _load()["ids"]; H = _hubs()["ids"]
    rx = set(S.get("rx", set())) | set(tr.get("rx") or ()); idf = S.get("idf", {})
    if len(Nb):
        Nb["hub"] = Nb.neighbour.astype(str).isin(H); Nb["infectious"] = Nb.neighbour.astype(str).isin(ids_inf)
        Nb["idf"] = Nb.neighbour.astype(str).map(idf.get("disease", {}))
    if len(T):
        T["reactome_infectious"] = T.item.astype(str).isin(rx) & (T.level == "module")
        N = S["info"].get("N_diseases") or 0
        nd = T["n_diseases"] if "n_diseases" in T else pd.Series([None] * len(T), index=T.index)
        T["idf"] = [idf.get(l, {}).get(str(i)) if idf.get(l, {}).get(str(i)) is not None
                    else (math.log(N / float(n)) if N and n is not None and n == n and float(n) > 0 else None)
                    for l, i, n in zip(T.level, T.item, nd)]
    n_hub = int(Nb.hub.sum()) if len(Nb) else 0
    if rules:
        if len(Nb):
            Nb = S["mod"].rank_neighbours(Nb, idf, ids_inf, rank=rank) if S["info"].get("ok") else \
                Nb.sort_values("infectious", kind="stable")
            hk = Nb.neighbour.astype(str).isin(H).to_numpy(); ik = Nb.neighbour.astype(str).isin(ids_inf).to_numpy()
            Nb = Nb.iloc[np.lexsort((np.arange(len(Nb)), hk, ik))].copy()   # stable: infectious last, hubs last per group
            Nb["hub"] = Nb.neighbour.astype(str).isin(H); Nb["infectious"] = Nb.neighbour.astype(str).isin(ids_inf)
        if len(T) and rank == "specificity":
            T = S["mod"].rank_trace_items(T, idf, rx, rank="specificity")
            T["reactome_infectious"] = T.item.astype(str).isin(rx) & (T.level == "module")
    def recs(D):
        D = D.replace({np.nan: None}) if len(D) else D
        return [dict((k, (v.item() if hasattr(v, "item") else v)) for k, v in r.items()) for r in D.to_dict("records")]
    mods = T[T.level == "module"] if len(T) else T; gen = T[T.level == "gene"] if len(T) else T
    for D in (mods, gen, Nb):
        if len(D):
            D.insert(0, "display_rank", range(1, len(D) + 1))
    specific = [r for r in recs(mods) if r["item"] != "BROAD" and not r.get("reactome_infectious")]
    return dict(rank=rank, rules_on=rules, modules=recs(mods), genes=recs(gen), neighbours=recs(Nb), n_hubs=n_hub, n_hidden_hubs=0,
                hub_tooltip=hub_tooltip(),
                has_pair_specific=bool(specific) or any(not r.get("infectious") and not r.get("hub") for r in recs(Nb)),
                broad_frac=_broad_frac(tr, T), composition=tr.get("composition"), kind=tr.get("kind"), note=tr.get("note"))





def order_gene_ids(ids: list, on: bool = True) -> list:
    """H54 gene order for display: most specific first (gene IDF, descending; unknown last), ties keep the incoming order."""
    S = _spec()
    if not on or not S["info"].get("ok"):
        return list(ids)
    idf = S["idf"].get("gene", {})
    key = lambda g: idf.get(g if str(g).startswith("ENSEMBL:") else "ENSEMBL:" + str(g), 0.0)
    return sorted(ids, key=lambda g: -key(g))


def _broad_frac(tr: dict, T) -> float:
    for c in tr.get("composition") or ():
        if c.get("group") == "Broad similarity":
            return float(c.get("share") or 0.0)
    return float(T[T.item == "BROAD"].frac_of_M2.astype(float).sum()) if len(T) else 0.0
