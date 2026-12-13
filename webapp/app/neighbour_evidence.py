"""Overlap evidence behind DisAtlas neighbour links, shared by the in-process chat tools (app/chat.py) and the
disatlas_mcp stdio server (app/mcp/disatlas_mcp.py), so both return identical neighbour rows.

Each row gains: confidence (high / medium / low from probability and seed spread), n_shared_genes, shared_genes
(HGNC symbols), shared_functions (GO terms via genes, generic terms removed), n_shared_phenotypes and
shared_phenotypes (HPO names). Exact-id overlap from the MechDist input tables; zero overlap is not zero similarity.
"""
from __future__ import annotations

import concurrent.futures as cf
import re
from functools import lru_cache

from . import evidence
from .atlas_guide import link_level

GENERIC_GO = {"protein binding", "identical protein binding", "extracellular exosome", "cytoplasm", "cytosol",
              "nucleus", "nucleoplasm", "membrane", "plasma membrane", "metal ion binding", "extracellular region",
              "RNA binding", "ATP binding", "mitochondrion"}


@lru_cache(maxsize=4096)
def _ols_label(curie: str) -> str | None:
    onto = curie.split(":")[0].lower()
    try:
        import httpx
        r = httpx.get(f"https://www.ebi.ac.uk/ols4/api/ontologies/{onto}/terms", params={"obo_id": curie}, timeout=10)
        return r.json()["_embedded"]["terms"][0]["label"]
    except Exception:
        return None


def term_names(ids: list[str]) -> dict[str, str]:
    """HPO / GO ids -> labels via EBI OLS4 (parallel, cached). Missing ids are omitted."""
    ids = list(dict.fromkeys(i for i in ids if re.match(r"^(HP|GO):\d+$", str(i))))[:60]
    if not ids:
        return {}
    with cf.ThreadPoolExecutor(8) as ex:
        labs = list(ex.map(_ols_label, ids))
    return {i: l for i, l in zip(ids, labs) if l}


def gene_symbols(ids: list[str]) -> dict[str, str]:
    """Ensembl gene ids (with or without the ENSEMBL: prefix) -> HGNC symbol; unknown ids are omitted."""
    bare = [str(i).replace("ENSEMBL:", "") for i in ids if "ENSG" in str(i)]
    if not bare:
        return {}
    try:
        try:
            from . import research_tools as rt
        except ImportError:
            import research_tools as rt  # type: ignore
        m = rt.ensg_to_symbols(bare) or {}
    except Exception:  # noqa: BLE001
        return {}
    return {k: (v or {}).get("symbol") for k, v in m.items() if (v or {}).get("symbol")}


def annotate(query_id: str, rows: list) -> None:
    """Add confidence and the shared genes / functions / phenotypes behind each neighbour link (in place)."""
    for x in rows:
        x["confidence"] = link_level(x.get("probability"), x.get("probability_sd"))
    if not evidence.available():
        return
    raws = []
    for x in rows:
        try:
            raws.append(evidence.shared_mechanism(query_id, x["disease_id"], cap=8, order="specificity"))
        except Exception:  # noqa: BLE001 - a missing entry just leaves the row without overlap
            raws.append(None)
    gids = [g for r in raws if r for g in r["genes"].get("shared", [])[:5]]
    hids = [h for r in raws if r for h in r["phenotypes_hpo"].get("shared", [])[:3]]
    goids = [g for r in raws if r for g in r["go_terms_via_genes"].get("shared", [])[:30]]
    sym = gene_symbols(gids) if gids else {}
    names = term_names(hids + goids) if (hids or goids) else {}
    for x, r in zip(rows, raws):
        if not r:
            continue
        x["n_shared_genes"] = r["genes"].get("n_shared", 0)
        x["shared_genes"] = [sym.get(str(g).replace("ENSEMBL:", "")) or "unnamed gene"
                             for g in r["genes"].get("shared", [])[:5]]
        x["n_shared_phenotypes"] = r["phenotypes_hpo"].get("n_shared", 0)
        x["shared_phenotypes"] = [names.get(h) or h for h in r["phenotypes_hpo"].get("shared", [])[:3]]
        go = [names.get(g) for g in r["go_terms_via_genes"].get("shared", [])]
        x["shared_functions"] = [n for n in go if n and n not in GENERIC_GO][:3]
