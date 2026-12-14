"""The only module of the web interface that reads data files. Every file comes from the DisAtlas release data folder
(``disatlas_config.DATA``, default ``<repo>/data``); ``path()`` refuses anything outside it.

Model: the final (gene-anchored) DisAtlas ensemble of the manuscript, 5 seeds (4707-4711), loaded with the release's own
``disatlas.model.Ensemble``. A pair score is the 5-seed mean cosine of the two unit-norm 32-d embeddings; there is no decoder.

| what                         | release file                                                                   |
|------------------------------|--------------------------------------------------------------------------------|
| embeddings                   | zenodo/model_outputs/embeddings/gene_anchored/embedding_s<seed>.npz             |
| disease flags                | raw/benchmarks/disease_labels.tsv                                               |
| names, map, K=55 clusters    | derived/fig5_clustering/disease_map_k55.tsv.gz (Figure 5 layout: map_x, map_y)  |
| cluster themes               | zenodo/model_outputs/clusters/cluster_summary_k55.parquet                       |
| disease-gene edges           | raw/{gencc,orphanet,public_disease_gene,opentargets,bikg_habcd} via raw_build   |
| disease-phenotype (HPO)      | raw/hpo/disease_phenotype*.parquet via raw_build                                |
| gene-GO, GO BP names         | raw/specific_channels/gene2go.parquet, raw/go/go_bp_terms.tsv.gz                |
| gene symbols                 | raw/ncbi_gene/gene_symbols.tsv.gz                                               |
| Reactome leaf pathways       | raw/reactome/ensembl_pathway_leaf.tsv.gz                                        |
| MONDO terms per disease      | raw/mondo/mondo_terms_13021.tsv.gz, mondo_terms.tsv, mondo_body_system_13021.tsv|
| training graph               | raw/training_graph/training_graph_edges.parquet                                 |
| Figure 4 case-pair traces    | derived/fig4_evidence_trace/*.tsv                                               |
| FDA repurposing pairs        | raw/benchmarks/fda_repurposing/fda_repurposing_pairs.tsv                        |
| drug-disease first trials    | zenodo/event_time/event_percentiles.parquet (compound, disease, first-trial year) |
| drug status (SI classes)     | derived/si_mechanism_timelines/mechanism_timeline_*_indications.tsv             |
| drug names                   | raw/chembl/compound_names.tsv.gz (ChEMBL 37)                                    |
| drug trial phase             | raw/drug_trials/trial_phase.tsv.gz (highest phase per drug-disease pair)        |

Everything is loaded lazily, once, and cached in memory; nothing here writes.
"""
from __future__ import annotations

import functools
import os
import sys

import numpy as np
import pandas as pd

import disatlas_config as cfg

if cfg.SRC not in sys.path:
    sys.path.insert(0, cfg.SRC)

SEEDS = (4707, 4708, 4709, 4710, 4711)
RELEASE = "v3.2.0"
MODEL_NAME = "DisAtlas v3.2, gene-anchored final model (5-seed cosine ensemble)"
MODEL_DIR = "zenodo/model_outputs/embeddings/gene_anchored"

FILES = dict(
    disease_labels="raw/benchmarks/disease_labels.tsv",
    disease_map="derived/fig5_clustering/disease_map_k55.tsv.gz",
    cluster_summary="zenodo/model_outputs/clusters/cluster_summary_k55.parquet",
    gene2go="raw/specific_channels/gene2go.parquet",
    go_bp_terms="raw/go/go_bp_terms.tsv.gz",
    gene_symbols="raw/ncbi_gene/gene_symbols.tsv.gz",
    reactome_leaf="raw/reactome/ensembl_pathway_leaf.tsv.gz",
    mondo_disease_terms="raw/mondo/mondo_terms_13021.tsv.gz",
    mondo_terms="raw/mondo/mondo_terms.tsv",
    mondo_body_system="raw/mondo/mondo_body_system_13021.tsv",
    training_graph="raw/training_graph/training_graph_edges.parquet",
    fig4_items="derived/fig4_evidence_trace/trace_displayed_items.tsv",
    fig4_shares="derived/fig4_evidence_trace/trace_evidence_type_shares.tsv",
    fig4_cosines="derived/fig4_evidence_trace/case_cosines.tsv",
    fda_pairs="raw/benchmarks/fda_repurposing/fda_repurposing_pairs.tsv",
    drug_events="zenodo/event_time/event_percentiles.parquet",
    drug_si_approved="derived/si_mechanism_timelines/mechanism_timeline_approved_indications.tsv",
    drug_si_failed_ongoing="derived/si_mechanism_timelines/mechanism_timeline_failed_ongoing_indications.tsv",
    chembl_names="raw/chembl/compound_names.tsv.gz",
    trial_phase="raw/drug_trials/trial_phase.tsv.gz",
    body_system_classes="raw/mondo/body_system_classes.tsv",
)


class OutsideRelease(ValueError):
    pass


def path(rel: str) -> str:
    """Absolute path of a release file; raises OutsideRelease for anything that resolves outside the data folder."""
    p = os.path.realpath(os.path.join(cfg.DATA, rel))
    if os.path.commonpath([p, cfg.DATA]) != cfg.DATA:
        raise OutsideRelease(f"{rel!r} is outside the release data folder")
    return p


def exists(key: str) -> bool:
    return os.path.exists(path(FILES[key]))


def status() -> dict:
    """{file key: present?} for every release file the web interface reads (shown by /api/data_status)."""
    out = {k: exists(k) for k in FILES}
    out["model"] = all(os.path.exists(path(f"{MODEL_DIR}/embedding_s{s}.npz")) for s in SEEDS)
    return out


# ------------------------------------------------------------------ model
@functools.lru_cache(maxsize=1)
def model(verify: bool = True):
    from disatlas.model import Ensemble
    return Ensemble(path(MODEL_DIR), verify=verify, seeds=SEEDS)


# ------------------------------------------------------------------ diseases, map, clusters
@functools.lru_cache(maxsize=1)
def disease_map() -> pd.DataFrame:
    """disease_id, label, cluster, map_x, map_y, isomap_x, isomap_y, disease_class, is_rare (13,021 rows)."""
    m = pd.read_csv(path(FILES["disease_map"]), sep="\t").rename(columns={"mondo_id": "disease_id"})
    m["disease_id"] = m["disease_id"].astype(str)
    return m


@functools.lru_cache(maxsize=1)
def disease_meta() -> pd.DataFrame:
    """Indexed by disease_id: label, disease_class, is_rare, is_cancer, is_malignant."""
    lab = pd.read_csv(path(FILES["disease_labels"]), sep="\t", dtype={"disease_id": str})
    names = disease_map()[["disease_id", "label"]]
    return lab.merge(names, on="disease_id", how="left").drop_duplicates("disease_id").set_index("disease_id")


@functools.lru_cache(maxsize=1)
def cluster_summary() -> pd.DataFrame:
    return pd.read_parquet(path(FILES["cluster_summary"]))


# ------------------------------------------------------------------ annotation tables
@functools.lru_cache(maxsize=1)
def gene_edges() -> pd.DataFrame:
    """disease_id, gene_symbol (ENSEMBL:ENSG...), evidence_tier (1 = strongest), tier_weight; the released table that the
    graph build reads (src/disatlas/graph/raw_build.gene_edges)."""
    from disatlas.graph.raw_build import gene_edges as _ge
    return _ge(path("raw"))


@functools.lru_cache(maxsize=1)
def hpo_edges() -> pd.DataFrame:
    """disease_id, hpo_id, evidence_tier (1 = direct, 9 = propagated)."""
    from disatlas.graph.raw_build import phenotype_edges
    return phenotype_edges(path("raw"))


@functools.lru_cache(maxsize=1)
def gene2go() -> pd.DataFrame:
    """gene_symbol (ENSEMBL:ENSG...), GO_ID, namespace."""
    g = pd.read_parquet(path(FILES["gene2go"]))
    return g.rename(columns={"gene": "gene_symbol", "go_id": "GO_ID"})[["gene_symbol", "GO_ID", "namespace"]]


@functools.lru_cache(maxsize=1)
def go_bp_names() -> dict:
    t = pd.read_csv(path(FILES["go_bp_terms"]), sep="\t", usecols=["term_id", "name"])
    return dict(zip(t["term_id"].astype(str), t["name"].astype(str)))


@functools.lru_cache(maxsize=1)
def gene_symbols() -> pd.DataFrame:
    """ensembl (ENSG..., no prefix), symbol, name, synonyms ('|'-joined), ncbi_gene_id."""
    return pd.read_csv(path(FILES["gene_symbols"]), sep="\t", dtype=str, keep_default_na=False)


@functools.lru_cache(maxsize=1)
def ens2sym() -> dict:
    g = gene_symbols()
    return dict(zip(g["ensembl"], g["symbol"]))


@functools.lru_cache(maxsize=1)
def reactome_leaf() -> pd.DataFrame:
    """ensembl, pathway_id, pathway_name (Homo sapiens lowest-level pathways)."""
    return pd.read_csv(path(FILES["reactome_leaf"]), sep="\t", dtype=str)


@functools.lru_cache(maxsize=1)
def mondo_disease_terms() -> pd.DataFrame:
    """disease_id, term_id: the MONDO terms (self and is_a ancestors) recorded for each atlas disease."""
    return pd.read_csv(path(FILES["mondo_disease_terms"]), sep="\t", dtype=str)


@functools.lru_cache(maxsize=1)
def mondo_terms() -> pd.DataFrame:
    """term_id, name, under_mech_root."""
    return pd.read_csv(path(FILES["mondo_terms"]), sep="\t", dtype={"term_id": str, "name": str})


@functools.lru_cache(maxsize=1)
def mondo_body_system() -> pd.DataFrame:
    """disease_id, mondo_id, categories ('|'-joined body-system class names, empty if none)."""
    return pd.read_csv(path(FILES["mondo_body_system"]), sep="\t", dtype=str, keep_default_na=False)


# ------------------------------------------------------------------ training graph
@functools.lru_cache(maxsize=1)
def training_graph() -> pd.DataFrame:
    """u, v (u < v), in_broad, in_spec, w_arm: the released training graph of the embedding (488,103 undirected edges)."""
    return pd.read_parquet(path(FILES["training_graph"]))


@functools.lru_cache(maxsize=1)
def degree() -> dict:
    """Number of training-graph neighbours of each disease."""
    g = training_graph()
    return pd.concat([g["u"], g["v"]]).astype(str).value_counts().to_dict()


# ------------------------------------------------------------------ Figure 4 traces, FDA pairs
@functools.lru_cache(maxsize=1)
def fig4_items() -> pd.DataFrame:
    return pd.read_csv(path(FILES["fig4_items"]), sep="\t")


@functools.lru_cache(maxsize=1)
def fig4_shares() -> pd.DataFrame:
    return pd.read_csv(path(FILES["fig4_shares"]), sep="\t")


@functools.lru_cache(maxsize=1)
def fig4_pairs() -> dict:
    """{frozenset({id_a, id_b}): pair name} for the four case pairs of Figure 4."""
    c = pd.read_csv(path(FILES["fig4_cosines"]), sep="\t")
    return {frozenset((a, b)): p for p, a, b in c[["pair", "id_a", "id_b"]].drop_duplicates().itertuples(index=False)}


@functools.lru_cache(maxsize=1)
def fda_pairs() -> set:
    t = pd.read_csv(path(FILES["fda_pairs"]), sep="\t", dtype=str)
    return {frozenset((a, b)) for a, b in zip(t["disease_a"], t["disease_b"])}


def unit_rows(X: np.ndarray) -> np.ndarray:
    return X / np.maximum(np.linalg.norm(X, axis=1, keepdims=True), 1e-12)


# ------------------------------------------------------------------ drugs
@functools.lru_cache(maxsize=1)
def drug_events() -> pd.DataFrame:
    """compound_id, disease_id, first_year: one row per drug-disease pair with its first-trial year (event-time inputs)."""
    e = pd.read_parquet(path(FILES["drug_events"]), columns=["compound_id", "event_v3", "y"])
    e = e.rename(columns={"event_v3": "disease_id", "y": "first_year"}).astype({"compound_id": str, "disease_id": str})
    return e.groupby(["compound_id", "disease_id"], as_index=False)["first_year"].min()


@functools.lru_cache(maxsize=1)
def drug_si_approved() -> pd.DataFrame:
    return pd.read_csv(path(FILES["drug_si_approved"]), sep="\t", dtype={"disease_id": str})


@functools.lru_cache(maxsize=1)
def drug_si_failed_ongoing() -> pd.DataFrame:
    return pd.read_csv(path(FILES["drug_si_failed_ongoing"]), sep="\t", dtype={"disease_id": str})


@functools.lru_cache(maxsize=1)
def chembl_names() -> pd.DataFrame:
    """chembl_id, pref_name, max_phase, matched_by (ChEMBL 37)."""
    return pd.read_csv(path(FILES["chembl_names"]), sep="\t", keep_default_na=False, dtype={"chembl_id": str, "pref_name": str})


@functools.lru_cache(maxsize=1)
def trial_phase() -> pd.DataFrame:
    """compound_id, disease_id, max_phase (1-4): highest trial phase of the event-time drug-disease pairs (phase only)."""
    return pd.read_csv(path(FILES["trial_phase"]), sep="\t", dtype={"compound_id": str, "disease_id": str})


@functools.lru_cache(maxsize=1)
def body_system_names() -> dict:
    """{MONDO id: name} of the 19 body-system classes (raw/mondo/body_system_classes.tsv)."""
    t = pd.read_csv(path(FILES["body_system_classes"]), sep="\t", dtype=str)
    return dict(zip(t["mondo_id"], t["name"]))
