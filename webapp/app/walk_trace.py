"""Evidence trace for a disease pair (display only), from the release data.

Two kinds of trace, both returned in the row shape that display_rules.rank_walk_trace and pair_figure.build read:

* kind="figure4": the four case pairs of the manuscript's Figure 4 (aHUS-PNH, NMOSD-PNH, Crohn-UC, RA-polymyositis).
  Items, genes, neighbour diseases and their shares of the walk mass are the displayed rows of
  derived/fig4_evidence_trace/trace_displayed_items.tsv, and the evidence-type composition is
  trace_evidence_type_shares.tsv. Only the rows the figure shows are released.

* kind="release_graph": every other pair. The two-step walk mass over the released training graph
  (raw/training_graph/training_graph_edges.parquet, weight w_arm),

      M2(a, b) = sum_n  w_an * w_nb / s_n ,   s_n = sum_m w_nm ,

  is split exactly over the shared neighbour diseases n, and over channel classes of the two edges of each path:
  both edges broad-only, both specific-only, or anything else (mixed). Shared genes, Reactome pathways, GO processes and
  HPO phenotypes of a and b (release annotation tables) are listed as overlaps with their number of annotated diseases;
  they carry no share of the walk mass, because the module-level attribution of the manuscript uses tables that are not
  released.

Nothing here changes a graph, embedding, pair score, kNN list or cluster.
"""
from __future__ import annotations

import threading
from collections import OrderedDict, defaultdict

import numpy as np
import pandas as pd

from . import release_data as rd

RELEASE = rd.RELEASE
_lock = threading.Lock()
_state: dict = {}
_cache: "OrderedDict[tuple, dict]" = OrderedDict()
CHANNEL_ITEMS = {"BROAD": ("Broad similarity", "both edges of the path are broad-channel only (GO, HPA, HPO, Pfam similarity)"),
                 "SPECIFIC": ("Specific channel", "both edges of the path are specific-channel only (shared mechanism evidence)"),
                 "MIXED": ("Both channels", "at least one edge of the path is in both channels, or the two edges differ")}
FIG4_TYPE = {"Disease": None, "Gene": "Gene"}


def _load() -> dict:
    with _lock:
        if _state:
            return _state
        info = dict(release=RELEASE, source=rd.FILES["training_graph"], figure4=rd.FILES["fig4_items"])
        try:
            g = rd.training_graph()
            u, v = g["u"].astype(str).to_numpy(), g["v"].astype(str).to_numpy()
            w = g["w_arm"].astype(float).to_numpy()
            ch = np.where(g["in_broad"] & ~g["in_spec"], "b", np.where(g["in_spec"] & ~g["in_broad"], "s", "m"))
            adj: dict = defaultdict(dict)
            for a, b, x, c in zip(u, v, w, ch):
                adj[a][b] = (x, c); adj[b][a] = (x, c)
            strength = {n: sum(x for x, _ in nb.values()) for n, nb in adj.items()}
            ann = _annotations()
            info.update(ok=True, n_nodes=len(adj), n_edges=int(len(g)), kind="release_graph + figure4",
                        graph_matches_manifest=None, source_matches_bundle=None)
            _state.update(adj=adj, strength=strength, ann=ann, info=info)
        except Exception as e:                      # never break the page: the trace reports itself unavailable
            info.update(ok=False, error=f"{type(e).__name__}: {e}")
            _state.update(info=info)
        return _state


def _annotations() -> dict:
    """Per-disease gene, Reactome, GO BP and HPO sets, and the number of diseases annotated with each item."""
    ge = rd.gene_edges()
    genes = ge.groupby("disease_id")["gene_symbol"].agg(lambda s: set(s.astype(str))).to_dict()
    hpo = rd.hpo_edges().groupby("disease_id")["hpo_id"].agg(lambda s: set(s.astype(str))).to_dict()
    go = rd.gene2go(); go = go[go["namespace"] == "biological_process"]
    gene_go = go.groupby("gene_symbol")["GO_ID"].agg(set).to_dict()
    rl = rd.reactome_leaf() if rd.exists("reactome_leaf") else pd.DataFrame(columns=["ensembl", "pathway_id", "pathway_name"])
    gene_rx = rl.groupby("ensembl")["pathway_id"].agg(set).to_dict()
    rx_name = dict(zip(rl["pathway_id"], rl["pathway_name"]))

    def via(gs, m, strip):
        out = set()
        for e in gs:
            out |= m.get(e.replace("ENSEMBL:", "") if strip else e, set())
        return out
    dis_rx = {d: via(gs, gene_rx, True) for d, gs in genes.items()}
    dis_go = {d: via(gs, gene_go, False) for d, gs in genes.items()}

    def counts(m):
        c: dict = defaultdict(int)
        for s in m.values():
            for x in s:
                c[x] += 1
        return dict(c)
    return dict(genes=genes, hpo=hpo, rx=dis_rx, go=dis_go, rx_name=rx_name, go_name=rd.go_bp_names(),
                n=dict(gene=counts(genes), hpo=counts(hpo), rx=counts(dis_rx), go=counts(dis_go)), sym=rd.ens2sym())


def warm() -> None:
    threading.Thread(target=_load, daemon=True).start()


def info() -> dict:
    return dict(_load()["info"])


def available(release: str | None) -> bool:
    return (release or RELEASE) == RELEASE and bool(_load()["info"].get("ok"))


def _labels() -> dict:
    m = rd.disease_map()
    return dict(zip(m["disease_id"], m["label"]))


def _figure4(name: str, A: str, B: str) -> dict:
    t = rd.fig4_items(); t = t[t["pair"] == name]
    rows, nbs, rx = [], [], set()
    for r in t.itertuples(index=False):
        if r.list == "neighbour":
            nbs.append(dict(neighbour=r.item, label=r.label, mass=None, frac_of_M2=float(r.frac_of_M2), degree=int(r.degree),
                            broad_frac_a=None, broad_frac_b=None))
        else:
            if bool(r.infectious):
                rx.add(r.item)
            rows.append(dict(item=r.item, type=r.type, label=(r.display_label if isinstance(r.display_label, str) and r.display_label
                                                              else r.label),
                             contribution=None, level="gene" if r.list == "gene" else "module", in_a=True, in_b=True,
                             n_diseases=int(r.degree), frac_of_M2=float(r.frac_of_M2)))
    sh = rd.fig4_shares(); sh = sh[sh["pair"] == name]
    comp = [dict(group=g, share=float(s)) for g, s in zip(sh["group"], sh["share"])]
    T = pd.DataFrame(rows, columns=["item", "type", "label", "contribution", "level", "in_a", "in_b", "n_diseases", "frac_of_M2"])
    N = pd.DataFrame(nbs, columns=["neighbour", "label", "mass", "frac_of_M2", "degree", "broad_frac_a", "broad_frac_b"])
    return dict(a=A, b=B, M2=None, items=T, neighbours=N, rx=rx, composition=comp, kind="figure4", pair_name=name,
                leg_decomposition_max_rel_err=None,
                note="Figure 4 case pair: the rows and shares shown in the manuscript figure (only displayed rows are released).")


def _overlap_rows(A: str, B: str) -> list:
    an = _state["ann"]; rows = []
    for key, typ, lvl, names in (("genes", "Gene", "gene", None), ("rx", "Reactome pathway", "module", an["rx_name"]),
                                 ("go", "GO process", "module", an["go_name"]), ("hpo", "HPO phenotype", "module", None)):
        sa, sb = an[key].get(A, set()), an[key].get(B, set())
        nkey = "gene" if key == "genes" else key
        for x in sa & sb:
            lab = an["sym"].get(x.replace("ENSEMBL:", ""), x) if key == "genes" else (names.get(x, x) if names else x)
            rows.append(dict(item=x, type=typ, label=lab, contribution=None, level=lvl, in_a=True, in_b=True,
                             n_diseases=int(an["n"][nkey].get(x, 0)), frac_of_M2=None))
    return rows


def trace(a: str, b: str) -> dict:
    """Trace of the pair (a, b); see the module docstring. Raises KeyError if a or b is not in the training graph."""
    st = _load()
    if not st["info"].get("ok"):
        raise RuntimeError(st["info"].get("error", "trace unavailable"))
    key = (a, b) if a < b else (b, a)
    with _lock:
        if key in _cache:
            _cache.move_to_end(key); return _cache[key]
    A, B = key
    f4 = rd.fig4_pairs().get(frozenset(key))
    if True:                                            # walk mass over the released training graph (every pair)
        adj, s = st["adj"], st["strength"]
        for x in key:
            if x not in adj:
                raise KeyError(x)
        lab = _labels()
        nbs, cls = [], dict(BROAD=0.0, SPECIFIC=0.0, MIXED=0.0)
        for n in adj[A].keys() & adj[B].keys():
            (wa, ca), (wb, cb) = adj[A][n], adj[n][B]
            m = wa * wb / s[n]
            c = "BROAD" if ca == cb == "b" else "SPECIFIC" if ca == cb == "s" else "MIXED"
            cls[c] += m
            bf = {"b": 1.0, "s": 0.0, "m": None}
            nbs.append(dict(neighbour=n, label=lab.get(n, n), mass=m, broad_frac_a=bf[ca], broad_frac_b=bf[cb],
                            channel_a=ca, channel_b=cb))
        M2 = float(sum(cls.values()))
        N = pd.DataFrame(nbs, columns=["neighbour", "label", "mass", "broad_frac_a", "broad_frac_b", "channel_a", "channel_b"])
        if len(N):
            N["frac_of_M2"] = N["mass"] / M2
            N = N.sort_values("mass", ascending=False, kind="stable").reset_index(drop=True)
        rows = [dict(item=k, type=CHANNEL_ITEMS[k][0], label=CHANNEL_ITEMS[k][1], contribution=v, level="module", in_a=True,
                     in_b=True, n_diseases=None, frac_of_M2=(v / M2 if M2 else 0.0)) for k, v in cls.items() if v > 0]
        rows += _overlap_rows(A, B)
        T = pd.DataFrame(rows, columns=["item", "type", "label", "contribution", "level", "in_a", "in_b", "n_diseases", "frac_of_M2"])
        if len(T):
            T = T.sort_values(["level", "contribution"], ascending=[False, False], kind="stable", na_position="last").reset_index(drop=True)
        out = dict(a=A, b=B, M2=M2, items=T, neighbours=N, rx=set(), kind="release_graph",
                   composition=[dict(group=CHANNEL_ITEMS[k][0], share=(v / M2 if M2 else 0.0)) for k, v in cls.items() if v > 0],
                   leg_decomposition_max_rel_err=0.0,
                   note="Walk mass over the released training graph, split exactly by shared neighbour and by edge channel; "
                        "shared genes, pathways, GO processes and phenotypes are overlaps without a share of the walk mass.")
    if f4 is not None:                                  # Figure 4 case pair: the manuscript's displayed rows and shares
        fig = _figure4(f4, A, B)
        out.update({k: fig[k] for k in ("items", "neighbours", "rx", "composition", "kind", "pair_name", "note")})
    with _lock:
        _cache[key] = out
        while len(_cache) > 256:
            _cache.popitem(last=False)
    return out
