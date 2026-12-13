"""Mechanism evidence behind DisAtlas: the released disease-gene, disease-phenotype (HPO) and gene-GO tables that the
training graph was built from (read through release_data: raw/gencc, orphanet, public_disease_gene, opentargets,
bikg_habcd, hpo, specific_channels/gene2go).

Loaded lazily on first use and cached in memory. Read-only.
Genes are Ensembl ids (``ENSEMBL:ENSG...``); HPO / GO terms are ids only (no term names in these tables).
"""
from __future__ import annotations

import threading

from . import release_data as rd

_lock = threading.Lock()
_cache: dict | None = None


def available() -> bool:
    try:
        return all(rd.exists(k) for k in ("gene2go",)) and rd.status()["model"]
    except Exception:  # noqa: BLE001
        return False


def _load() -> dict:
    global _cache
    if _cache is None:
        with _lock:
            if _cache is None:
                g = rd.gene_edges()[["disease_id", "gene_symbol", "evidence_tier"]]
                h = rd.hpo_edges()[["disease_id", "hpo_id", "evidence_tier"]]
                go = rd.gene2go()
                genes = {d: dict(zip(s["gene_symbol"], s["evidence_tier"])) for d, s in g.groupby("disease_id")}
                hpo = {d: set(s["hpo_id"]) for d, s in h.groupby("disease_id")}
                gene_go = {gn: set(s["GO_ID"]) for gn, s in go.groupby("gene_symbol")}
                go_ns = dict(zip(go["GO_ID"], go["namespace"]))
                _cache = dict(genes=genes, hpo=hpo, gene_go=gene_go, go_ns=go_ns)
    return _cache


def _go_terms(c: dict, genes) -> set:
    out = set()
    for gn in genes:
        out |= c["gene_go"].get(gn, set())
    return out


def disease_genes(disease_id: str, cap: int = 40) -> dict:
    c = _load()
    g = c["genes"].get(disease_id, {})
    ranked = sorted(g.items(), key=lambda kv: (kv[1], kv[0]))     # evidence tier 1 = strongest
    go = _go_terms(c, g)
    hp = c["hpo"].get(disease_id, set())
    return dict(disease_id=disease_id, n_genes=len(g), genes=[dict(gene=k, evidence_tier=int(v)) for k, v in ranked[:cap]],
                n_phenotypes=len(hp), phenotypes=sorted(hp)[:cap], n_go_terms_via_genes=len(go),
                note="genes are Ensembl ids; HPO/GO given as ids only; lists capped at %d" % cap)


def shared_mechanism(a: str, b: str, cap: int = 30, order: str = "id") -> dict:
    """order='id' (default) lists shared ids alphabetically, as before; order='specificity' lists shared genes most
    specific first (H54 gene IDF, display only; counts and Jaccard unchanged)."""
    c = _load()
    ga, gb = c["genes"].get(a, {}), c["genes"].get(b, {})
    ha, hb = c["hpo"].get(a, set()), c["hpo"].get(b, set())
    goa, gob = _go_terms(c, ga), _go_terms(c, gb)
    sg, sh, sgo = sorted(set(ga) & set(gb)), sorted(ha & hb), sorted(goa & gob)
    if order == "specificity":
        from . import display_rules
        sg = display_rules.order_gene_ids(sg)

    def jac(x, y):
        u = len(set(x) | set(y))
        return round(len(set(x) & set(y)) / u, 4) if u else None

    by_ns: dict[str, int] = {}
    for t in sgo:
        ns = c["go_ns"].get(t, "unknown")
        by_ns[ns] = by_ns.get(ns, 0) + 1
    return dict(a=a, b=b,
                genes=dict(n_a=len(ga), n_b=len(gb), n_shared=len(sg), jaccard=jac(ga, gb), shared=sg[:cap]),
                phenotypes_hpo=dict(n_a=len(ha), n_b=len(hb), n_shared=len(sh), jaccard=jac(ha, hb), shared=sh[:cap]),
                go_terms_via_genes=dict(n_a=len(goa), n_b=len(gob), n_shared=len(sgo), jaccard=jac(goa, gob),
                                        shared_by_namespace=by_ns, shared=sgo[:cap]),
                gene_order=("most specific first (gene IDF)" if order == "specificity" else "alphabetical by id"),
                note="exact-id overlap only (no ontology propagation); MechDist itself uses ontology-distance "
                     "similarity, so zero exact overlap does not imply zero mechanistic similarity; lists capped at %d" % cap)
