"""Per-disease annotation columns for the map: hover card, colour-by, size-by, filters and agent annotation.

Computed once from the release data (through release_data):
  symptom_count           distinct HPO terms per disease (raw/hpo, direct and propagated)
  gene_count              distinct genes per disease (released disease-gene edges)
  pathway_count           Reactome lowest-level pathways that contain any of the disease's genes (raw/reactome)
  area_fine               MONDO body-system class (raw/mondo/mondo_body_system_13021.tsv; 'multiple' if more than one)
  therapeutic_area_proxy  theme of the disease's K = 55 cluster (Table S10; cluster_summary_k55.parquet)
  drug_count, drug_approved  distinct drugs per disease from the drug index (app/drugs.py: event-time first trials, SI timelines)
The release has no GWAS or prevalence tables, so those columns of the earlier web app are not served.

  GET /api/annotations?release=          columns for every map point + field descriptions + coverage
  GET /api/annotations/gwas/{disease_id} 404 (no GWAS data in the release)
"""
from __future__ import annotations

import threading
from collections import defaultdict

from fastapi import APIRouter, HTTPException, Request

from . import release_data as rd

router = APIRouter()
_cache: dict[str, dict] = {}
_lock = threading.Lock()

# key -> (label, kind, help). kind: count | pct | cat
FIELDS = {
    "symptom_count": ("Symptoms (HPO terms)", "count", "distinct HPO phenotype annotations (release HPO table)"),
    "gene_count": ("Genes with evidence", "count",
                   "genes linked by the released disease-gene table (GenCC, Orphanet, Open Targets, public curated sources)"),
    "pathway_count": ("Pathways (Reactome, via genes)", "count", "Reactome lowest-level pathways containing any of the disease's genes"),
    "area_fine": ("Body system", "cat", "MONDO body-system class of the disease (one of 19; 'multiple body systems' if more than one)"),
    "therapeutic_area_proxy": ("Cluster type", "cat", "theme of the disease's cluster (Table S10)"),
    "drug_count": ("Drugs (trial or approved)", "count",
                   "distinct drugs with a recorded trial (event-time data, 1996-2021) or an FDA approval (SI mechanism-timeline classes)"),
    "drug_approved": ("Approved drugs (SI classes)", "count", "distinct drugs FDA-approved for this disease, SI mechanism-timeline classes only"),
}
SERVED = list(FIELDS)


def _flagged() -> dict:
    return {}


def sources_text(src: dict | None, n: int = 3) -> str:
    if not src:
        return ""
    return ", ".join(f"{k} {v}" for k, v in list(src.items())[:n])


def _build(release: str) -> dict:
    ids = list(rd.model().ids)
    ge = rd.gene_edges().drop_duplicates(["disease_id", "gene_symbol"])
    genes = ge.groupby("disease_id")["gene_symbol"].agg(lambda s: set(s.astype(str).str.replace("ENSEMBL:", "", regex=False))).to_dict()
    hpo = rd.hpo_edges().drop_duplicates(["disease_id", "hpo_id"]).groupby("disease_id").size().to_dict()
    gene_rx = defaultdict(set)
    if rd.exists("reactome_leaf"):
        rl = rd.reactome_leaf()
        for e, p in zip(rl["ensembl"], rl["pathway_id"]):
            gene_rx[e].add(p)
    bs = rd.mondo_body_system()
    names = rd.body_system_names()                    # categories hold MONDO class ids; show their names
    area = {}
    for d, c in zip(bs["disease_id"], bs["categories"]):
        parts = [names.get(x, x) for x in str(c or "").split("|") if x]
        area[d] = parts[0] if len(parts) == 1 else ("multiple body systems" if parts else None)
    m = rd.disease_map()
    theme_of = {int(str(c).lstrip("c")): t for c, t in zip(rd.cluster_summary()["cluster"], rd.cluster_summary()["theme"])}
    cl = {d: theme_of.get(int(c)) for d, c in zip(m["disease_id"], m["cluster"])}
    cols = dict(
        symptom_count=[int(hpo.get(d, 0)) for d in ids],
        gene_count=[len(genes.get(d, ())) for d in ids],
        pathway_count=[len(set().union(*[gene_rx.get(e, set()) for e in genes.get(d, ())])) if genes.get(d) else 0 for d in ids],
        area_fine=[area.get(d) for d in ids],
        therapeutic_area_proxy=[cl.get(d) for d in ids],
    )
    cols["gene_src"] = [""] * len(ids)
    try:
        from . import drugs
        D = drugs._load()["df"]
        dc = D.groupby("disease_id")["compound_id"].nunique().to_dict()
        da = D[D["status"] == "approved"].groupby("disease_id")["compound_id"].nunique().to_dict()
        cols["drug_count"] = [int(dc.get(d, 0)) for d in ids]
        cols["drug_approved"] = [int(da.get(d, 0)) for d in ids]
    except Exception:  # noqa: BLE001 - drug index unavailable: no drug columns
        pass
    cov = {k: sum(1 for v in col if v not in (None, 0)) for k, col in cols.items() if k != "gene_src"}
    return dict(release=release, ids=ids, pos={d: i for i, d in enumerate(ids)}, columns=cols, gwas={},
                coverage=dict(n=len(ids), **cov))


def load(release: str) -> dict | None:
    with _lock:
        if release in _cache:
            return _cache[release]
        try:
            out = _build(release) if release == rd.RELEASE else None
        except Exception as e:  # noqa: BLE001 - annotations unavailable: the page hides them
            import logging
            logging.getLogger("disatlas.annotations").warning("annotations unavailable: %s: %s", type(e).__name__, str(e)[:200])
            out = None
        _cache[release] = out
        return out


def ids_where(release: str, field: str, min_value: float = 1, max_value: float | None = None,
              value: str | None = None) -> list[str]:
    """Disease ids whose `field` passes the test (categorical: equals `value`; numeric: within [min, max])."""
    A = load(release)
    if not A or field not in A["columns"]:
        return []
    col, out = A["columns"][field], []
    for d, v in zip(A["ids"], col):
        if v is None:
            continue
        if value is not None:
            if str(v) == str(value):
                out.append(d)
        elif isinstance(v, (int, float)) and v >= min_value and (max_value is None or v <= max_value):
            out.append(d)
    return out


def value(release: str, disease_id: str, field: str):
    A = load(release)
    if not A or disease_id not in A["pos"] or field not in A["columns"]:
        return None
    return A["columns"][field][A["pos"][disease_id]]


def _release(request: Request, release: str | None) -> str:
    try:
        return request.app.state.reg.get(release).version
    except Exception:
        if release:
            return release
        raise HTTPException(404, "no release")


@router.get("/api/annotations")
def get_annotations(request: Request, release: str | None = None):
    rel = _release(request, release)
    A = load(rel)
    if not A:
        return dict(release=rel, available=False, fields=[], ids=[], columns={})
    return dict(release=rel, available=True, ids=A["ids"], columns=A["columns"], coverage=A["coverage"],
                fields=[dict(key=k, label=v[0], kind=v[1], help=v[2]) for k, v in FIELDS.items()],
                flagged_genes=_flagged())


@router.get("/api/annotations/gwas/{disease_id}")
def get_gwas(request: Request, disease_id: str, release: str | None = None):
    raise HTTPException(404, "the release has no GWAS data")
