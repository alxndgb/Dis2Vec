"""Gene / pathway entry point, per-disease briefing card and map cluster labels for the DisAtlas web interface.

  GET /api/guide/search?q=            genes, Reactome pathways and GO biological processes that link to diseases
                                      (q empty + browse=1&offset=: paged list, best-connected first)
  GET /api/guide/diseases?kind=&id=   diseases connected to one gene / pathway / process (+ plain confidence, map weights)
  GET /api/guide/briefing/{disease}   one-page card: what it is, key genes and pathways, nearest diseases, confidence
  GET /api/guide/clusters             plain-language label, centre and example diseases for every map cluster

Evidence sources (release data, read through release_data):
  disease-gene             raw/{gencc,orphanet,public_disease_gene,opentargets,bikg_habcd} (Ensembl ids; tier 1 = strongest)
  gene-GO, GO BP names     raw/specific_channels/gene2go.parquet, raw/go/go_bp_terms.tsv.gz
  gene symbols and names   raw/ncbi_gene/gene_symbols.tsv.gz (NCBI Gene)
  Reactome pathways        raw/reactome/ensembl_pathway_leaf.tsv.gz (lowest-level pathways, with names)
Drugs come from drugs._load() (release data: first-trial records for every drug; approved / failed / ongoing for the SI classes).
"""
from __future__ import annotations

import json
import math
import os
import disatlas_config as cfg
import threading
from collections import defaultdict

import pandas as pd
from fastapi import APIRouter, HTTPException, Query, Request
from . import display_rules as _infectious
from . import release_data as rd

router = APIRouter(tags=["guide"])
_lock = threading.Lock()
_idx: dict | None = None
_cache: dict = {}

TIER_WORD = {1: "well supported", 2: "supported", 3: "tentative", 4: "tentative"}
TIER_LEVEL = {1: "high", 2: "medium", 3: "low", 4: "low"}
LEVEL_WEIGHT = {"high": 1.0, "medium": 0.7, "low": 0.45}
LEVEL_WORD = {"high": "strong", "medium": "moderate", "low": "weak"}
GO_MIN, GO_MAX = 3, 400          # GO biological-process sets that are neither trivial nor generic

# Link confidence on the DisAtlas score (5-seed mean cosine). Thresholds are all-pairs quantiles of that score, from
# data/zenodo/model_outputs/cosine_matrix/matrix_meta.json (84,766,710 pairs): q99.9 = 0.8824 -> HIGH_COS, q99 = 0.6307 ->
# MED_COS. Seed-spread limits SD_HIGH / SD_MED are on the SD of the 5 per-seed cosines. static/map.js and static/guide.js
# use the same numbers (tests/test_release_thresholds.py checks them against matrix_meta.json).
HIGH_COS, MED_COS = 0.88, 0.63
SD_HIGH, SD_MED = 0.05, 0.12


# ------------------------------------------------------------------ pure helpers (unit-tested)
def link_level(p, sd) -> str:
    """Plain confidence for a disease-disease link from the 5-seed mean cosine and its spread across seeds."""
    if p is None:
        return "low"
    sd = 0.0 if sd is None else sd
    if p >= HIGH_COS and sd <= SD_HIGH:
        return "high"
    if (p >= MED_COS and sd <= SD_MED) or (p >= HIGH_COS):
        return "medium"
    return "low"


def hyper_sf(x: int, M: int, K: int, n: int) -> float:
    """P(X >= x) for X ~ Hypergeometric(population M, K successes, n draws). Exact, log-space."""
    if x <= 0:
        return 1.0
    hi = min(K, n)
    if x > hi:
        return 0.0
    lc = lambda a, b: math.lgamma(a + 1) - math.lgamma(b + 1) - math.lgamma(a - b + 1)   # noqa: E731
    base = lc(M, n)
    tot = 0.0
    for i in range(x, min(hi, x + 400) + 1):
        if n - i > M - K:
            continue
        tot += math.exp(lc(K, i) + lc(M - K, n - i) - base)
    return min(1.0, tot)


def enrich_level(hits: int, p: float) -> str:
    if hits >= 3 and p < 1e-6:
        return "high"
    if hits >= 2 and p < 1e-3:
        return "medium"
    return "low"


_STOP = set("""disease diseases disorder disorders syndrome syndromes type types with due and the for from that this other not
 autosomal dominant recessive linked susceptibility familial early onset late primary secondary congenital hereditary acquired chronic
 acute isolated non mild severe form forms related associated induced complementation group groups unspecified specified
 without having caused cause causing deficiency abnormality abnormalities nos unknown part spectrum cell factor cells""".split())


def _tokens(label: str) -> list:
    import re
    return [w for w in re.findall(r"[a-z][a-z0-9\-']+", (label or "").lower()) if len(w) >= 3]


def _terms(label: str) -> set:
    t = _tokens(label)
    out = {w for w in t if w not in _STOP}
    out |= {a + " " + b for a, b in zip(t, t[1:]) if a not in _STOP and b not in _STOP}
    return out


def name_doc_freq(labels) -> dict:
    df: dict = defaultdict(int)
    for lab in labels:
        for t in _terms(lab):
            df[t] += 1
    return df


def cluster_terms(member_labels, df: dict, n_total: int, used=()) -> list:
    """Words / word pairs that are frequent in a cluster's disease names and rare elsewhere: [(term, count, score)]."""
    n = len(member_labels)
    cnt: dict = defaultdict(int)
    for lab in member_labels:
        for t in _terms(lab):
            cnt[t] += 1
    need = max(3, int(0.08 * n))
    out = []
    for t, c in cnt.items():
        if c < need or t in used:
            continue
        sc = (c / n) * math.log((n_total + 1) / (df.get(t, 0) + 1)) * (1.3 if " " in t else 1.0)
        out.append((t, c, sc))
    out.sort(key=lambda r: -r[2])
    if out and " " not in out[0][0]:               # prefer a longer phrase that covers most of the same diseases
        w, cw, _ = out[0]
        for t, c, sc in out:
            if " " in t and w in t.split() and c >= 0.6 * cw:
                out.remove((t, c, sc))
                out.insert(0, (t, c, sc))
                break
    return out


def dense_point(xs, ys, frac: float = 0.25):
    """Index of the point with the tightest group of nearest same-cluster points (label anchor, robust to scattered clusters)."""
    import numpy as np
    P = np.column_stack([xs, ys]).astype(float)
    n = len(P)
    kk = max(2, int(frac * n))
    D = np.sqrt(((P[:, None, :] - P[None, :, :]) ** 2).sum(-1))
    return int(np.argmin(np.sort(D, axis=1)[:, :kk].mean(1)))


def clean_drug(name: str) -> str:
    import re
    n = re.sub(r"^\((?:[SR]|\+|-|RS)\)-\s*", "", (name or "").strip())
    n = n.split(",")[0].strip()
    return n.title() if n.isupper() or n.islower() else n


# ------------------------------------------------------------------ data loading (release_data only)
def _termset(term_genes: dict, universe: set, names: dict, lo: int, hi: int) -> dict:
    terms = {}
    for t, gs in term_genes.items():
        g = frozenset(gs & universe)
        if lo <= len(g) <= hi and t in names:
            terms[t] = g
    gene_terms = defaultdict(set)
    for t, gs in terms.items():
        for g in gs:
            gene_terms[g].add(t)
    return dict(terms=terms, gene_terms=gene_terms, names=names, M=len(universe), universe=universe)


def _build() -> dict:
    g = rd.gene_edges()
    ens = g["gene_symbol"].astype(str).str.replace("ENSEMBL:", "", regex=False)
    dis_genes: dict = defaultdict(dict)
    gene_dis: dict = defaultdict(dict)
    for d, e, t in zip(g["disease_id"].astype(str), ens, g["evidence_tier"]):
        t = int(t)
        if e not in dis_genes[d] or t < dis_genes[d][e][0]:
            dis_genes[d][e] = (t, 1)                     # (evidence tier, number of sources: not in the released table)
        gene_dis[e][d] = dis_genes[d][e]
    # ---- gene symbols and names (raw/ncbi_gene/gene_symbols.tsv.gz)
    ens_info = {}
    if rd.exists("gene_symbols"):
        gs = rd.gene_symbols()
        for e, sym, name, syn, gid in zip(gs["ensembl"], gs["symbol"], gs["name"], gs["synonyms"], gs["ncbi_gene_id"]):
            ens_info[e] = dict(symbol=sym, name=name, synonyms=[s for s in syn.split("|") if s], gene_id=gid)
    # ---- Reactome lowest-level pathways (raw/reactome/ensembl_pathway_leaf.tsv.gz)
    path_genes, rnames = defaultdict(set), {}
    if rd.exists("reactome_leaf"):
        rl = rd.reactome_leaf()
        for e, pw, nm in zip(rl["ensembl"], rl["pathway_id"], rl["pathway_name"]):
            path_genes[pw].add(e); rnames[pw] = str(nm).strip()
    # ---- GO biological processes (raw/specific_channels/gene2go.parquet, raw/go/go_bp_terms.tsv.gz)
    go = rd.gene2go()
    go = go[go["namespace"] == "biological_process"]
    go_genes = defaultdict(set)
    for s, t in zip(go["gene_symbol"].astype(str).str.replace("ENSEMBL:", "", regex=False), go["GO_ID"]):
        go_genes[t].add(s)
    gnames = rd.go_bp_names()
    linked = set(gene_dis)
    return dict(dis_genes=dis_genes, gene_dis=gene_dis, ens_info=ens_info, linked=linked,
                reactome=_termset(path_genes, linked, rnames, 2, 2000),
                go=_termset(go_genes, linked, gnames, GO_MIN, GO_MAX))


def _load() -> dict:
    global _idx
    if _idx is None:
        with _lock:
            if _idx is None:
                _idx = _build()
    return _idx


def warm() -> None:
    def run():
        try:
            _load()
        except Exception:                                       # noqa: BLE001 - surfaced on first request instead
            import logging
            logging.getLogger("disatlas.guide").exception("guide index build failed")
    threading.Thread(target=run, name="guide-index", daemon=True).start()


def available() -> bool:
    try:
        return rd.exists("gene2go") and rd.exists("go_bp_terms")
    except Exception:  # noqa: BLE001
        return False


# ------------------------------------------------------------------ small lookups
def _sym(I, e):
    inf = I["ens_info"].get(e)
    return inf["symbol"] if inf else None


def _gene_row(I, e, tier=None):
    inf = I["ens_info"].get(e, {})
    r = dict(ensembl=e, symbol=inf.get("symbol") or "unnamed gene", name=inf.get("name", ""))
    if tier is not None:
        r.update(level=TIER_LEVEL[tier], support=TIER_WORD[tier])
    return r


def _store(request: Request, release):
    try:
        return request.app.state.reg.get(release)
    except KeyError as e:
        raise HTTPException(404, str(e.args[0]) if e.args else str(e))
    except (FileNotFoundError, ValueError) as e:
        raise HTTPException(500, f"cannot load release {release}: {e}")


def _enrich(R: dict, genes) -> list:
    """Terms of resource R over-represented in a gene set: [(term, hits, term_size, p)] sorted by p."""
    gs = {g for g in genes if g in R["universe"]}
    if not gs:
        return []
    n, M, cand = len(gs), R["M"], defaultdict(int)
    for g in gs:
        for t in R["gene_terms"].get(g, ()):
            cand[t] += 1
    out = []
    for t, h in cand.items():
        K = len(R["terms"][t])
        out.append((t, h, K, hyper_sf(h, M, K, n)))
    out.sort(key=lambda r: (r[3], -r[1], r[2]))
    return out


def _dedupe(R: dict, genes, rows: list, limit: int) -> list:
    gs = set(genes)
    keep, seen = [], []
    for t, h, K, p in rows:
        hit = R["terms"][t] & gs
        if any(len(hit & s) / max(1, len(hit | s)) > 0.7 for s in seen):
            continue
        seen.append(hit)
        keep.append(dict(id=t, name=R["names"][t], hits=h, size=K, p=p, level=enrich_level(h, p), genes=[]))   # genes filled by caller
        if len(keep) >= limit:
            break
    return keep


_BROWSE: dict = {}


def _browse_list(I: dict) -> list:
    """Genes (by no. of linked diseases), Reactome pathways and GO processes (by no. of genes), interleaved 2:1:1."""
    key = id(I)
    if key in _BROWSE:
        return _BROWSE[key]
    genes = sorted(((len(I["gene_dis"][e]), inf["symbol"], e, inf["name"]) for e, inf in I["ens_info"].items() if e in I["linked"]),
                   key=lambda r: (-r[0], r[1]))
    genes = [dict(kind="gene", id=e, label=s, detail=f"{nm} \u00b7 {n} diseases", n_diseases=n) for n, s, e, nm in genes]
    other = {}
    for kind, k2 in (("pathway", "reactome"), ("process", "go")):
        R = I[k2]
        rows = sorted(((len(R["terms"][t]), nm, t) for t, nm in R["names"].items() if t in R["terms"]), key=lambda r: (-r[0], r[1]))
        other[kind] = [dict(kind=kind, id=t, label=nm, detail=f"{n} genes", n_genes=n) for n, nm, t in rows]
    out, gi, pi, ri = [], 0, 0, 0
    G, P, Rr = genes, other["pathway"], other["process"]
    while gi < len(G) or pi < len(P) or ri < len(Rr):
        for _ in range(2):
            if gi < len(G):
                out.append(G[gi]); gi += 1
        if pi < len(P):
            out.append(P[pi]); pi += 1
        if ri < len(Rr):
            out.append(Rr[ri]); ri += 1
    _BROWSE.clear(); _BROWSE[key] = out
    return out


# ------------------------------------------------------------------ search
@router.get("/api/guide/search")
def guide_search(q: str = Query("", max_length=80), limit: int = Query(12, ge=1, le=50),
                 browse: int = Query(0, ge=0, le=1), offset: int = Query(0, ge=0), shuffle: int = Query(0, ge=0)):
    if not available():
        raise HTTPException(503, "gene and pathway data are not available on this server")
    I = _load()
    ql = q.strip().lower()
    if len(ql) < 2:
        if not browse:
            return dict(q=q, results=[])
        allr = _browse_list(I)                      # empty box clicked: scrollable list, best-connected first
        if shuffle:                                 # v4.4.8: seeded shuffle, stable while paging
            import random
            allr = list(allr); random.Random(int(shuffle)).shuffle(allr)
        return dict(q=q, results=allr[offset:offset + limit], total=len(allr), offset=offset, browse=True)
    res = []
    for e, inf in I["ens_info"].items():
        if e not in I["linked"]:
            continue
        s = inf["symbol"].lower()
        if s == ql:
            rank = 0
        elif s.startswith(ql):
            rank = 1
        elif ql in [x.lower() for x in inf["synonyms"]]:
            rank = 2
        elif len(ql) >= 4 and ql in inf["name"].lower():
            rank = 4
        else:
            continue
        res.append((rank, -len(I["gene_dis"][e]), dict(kind="gene", id=e, label=inf["symbol"], detail=inf["name"],
                                                         n_diseases=len(I["gene_dis"][e]))))
    for kind, key in (("pathway", "reactome"), ("process", "go")):
        R = I[key]
        for t, nm in R["names"].items():
            if t in R["terms"] and ql in nm.lower():
                rank = 3 if nm.lower().startswith(ql) else 5
                res.append((rank, -len(R["terms"][t]), dict(kind=kind, id=t, label=nm, detail=f"{len(R['terms'][t])} genes",
                                                              n_genes=len(R["terms"][t]))))
    res.sort(key=lambda r: (r[0], r[1], r[2]["label"]))
    out = []
    per = defaultdict(int)
    for _, _, r in res:                   # keep a mix of kinds: at most 60% of the list from one kind
        if per[r["kind"]] >= max(4, int(limit * 0.6)):
            continue
        per[r["kind"]] += 1
        out.append(r)
        if len(out) >= limit:
            break
    return dict(q=q, results=out)


# ------------------------------------------------------------------ diseases connected to a gene / pathway / process
@router.get("/api/guide/diseases")
def guide_diseases(request: Request, kind: str = Query(..., pattern="^(gene|pathway|process)$"), id: str = Query(..., max_length=40),
                   release: str | None = None, limit: int = Query(400, ge=1, le=2000)):
    if not available():
        raise HTTPException(503, "gene and pathway data are not available on this server")
    I, st = _load(), _store(request, release)
    rows, head = [], {}
    if kind == "gene":
        if id not in I["gene_dis"]:
            raise HTTPException(404, f"no disease links for gene {id}")
        g = _gene_row(I, id)
        paths = sorted(I["reactome"]["gene_terms"].get(id, ()), key=lambda t: len(I["reactome"]["terms"][t]))[:4]
        head = dict(kind="gene", id=id, label=g["symbol"], detail=g["name"], pathways=[I["reactome"]["names"][t] for t in paths])
        for d, (tier, nsrc) in I["gene_dis"][id].items():
            i = st.pos.get(d)
            if i is None:
                continue
            rows.append(dict(disease_id=d, label=st.labels[i], disease_class=st.disease_class[i], level=TIER_LEVEL[tier],
                             support=TIER_WORD[tier], why="%s link to %s" % (TIER_WORD[tier], g["symbol"]), _o=(tier, -nsrc)))
    else:
        R = I["reactome"] if kind == "pathway" else I["go"]
        if id not in R["terms"]:
            raise HTTPException(404, f"unknown {kind}: {id}")
        tg = R["terms"][id]
        head = dict(kind=kind, id=id, label=R["names"][id], detail=f"{len(tg)} genes in this {'pathway' if kind == 'pathway' else 'process'}")
        cand = defaultdict(set)
        for g in tg:
            for d in I["gene_dis"].get(g, ()):
                cand[d].add(g)
        for d, hit in cand.items():
            i = st.pos.get(d)
            if i is None:
                continue
            n_d = len(I["dis_genes"][d].keys() & R["universe"])
            h = len(hit)
            if h < 2 and len(tg) > 3:
                continue
            p = hyper_sf(h, R["M"], len(tg), n_d)
            if p > 0.05:
                continue
            lvl = enrich_level(h, p)
            top = sorted(hit, key=lambda e: I["dis_genes"][d][e][0])[:3]
            rows.append(dict(disease_id=d, label=st.labels[i], disease_class=st.disease_class[i], level=lvl, support=LEVEL_WORD[lvl],
                             n_genes=h, genes=[_sym(I, e) or "unnamed gene" for e in top],
                             why="%d of its %d known genes act here (%s…)" % (h, n_d, ", ".join(_sym(I, e) or "?" for e in top[:2])),
                             _o=(0 if lvl == "high" else 1 if lvl == "medium" else 2, p)))
    rows.sort(key=lambda r: (r["_o"], r["label"] or ""))
    n_total = len(rows)
    for r in rows:
        r.pop("_o")
        r["weight"] = LEVEL_WEIGHT[r["level"]]
    counts = {l: sum(1 for r in rows if r["level"] == l) for l in ("high", "medium", "low")}
    return dict(release=st.version, **head, n_diseases=n_total, counts=counts, rows=rows[:limit],
                note="Links come from curated disease-gene tables (and, for pathways, over-representation of the disease's genes). "
                     "They show where a gene or pathway is implicated, not that it causes the disease.")


# ------------------------------------------------------------------ briefing card
def _disease_drugs(df):
    key = id(df)
    c = _cache.get("drugs_by_dis")
    if c is None or c[0] != key:
        c = (key, {d: ix for d, ix in df.groupby("disease_id").indices.items()})
        _cache["drugs_by_dis"] = c
    return c[1]


def _drug_rows(df, by_dis, disease_id):
    ix = by_dis.get(disease_id)
    return df.iloc[ix] if ix is not None else df.iloc[0:0]


STATUS_ORDER = ["approved", "phase4", "phase3", "phase2", "phase1", "other"]


@router.get("/api/guide/briefing/{disease_id}")
def guide_briefing(request: Request, disease_id: str, release: str | None = None, k: int = Query(8, ge=3, le=20)):
    st = _store(request, release)
    try:
        i = st.get(disease_id)
    except KeyError as e:
        raise HTTPException(404, str(e.args[0]))
    I = _load() if available() else None
    dis = st.disease(i)
    label = dis["label"] or "this disease"
    # ---- genes and pathways
    genes, pathways, processes, G = [], [], [], {}
    if I is not None:
        G = I["dis_genes"].get(disease_id, {})
        ranked = sorted(G.items(), key=lambda kv: (kv[1][0], -kv[1][1], _sym(I, kv[0]) or "~"))
        named = [kv for kv in ranked if _sym(I, kv[0])]
        genes = [_gene_row(I, e, t[0]) for e, t in named[:12]]
        for key, out in (("reactome", pathways), ("go", processes)):
            R = I[key]
            rows = _enrich(R, G)
            rows = [r for r in rows if r[1] >= 2 or (len(G) <= 3 and r[1] >= 1)]
            for item in _dedupe(R, G.keys(), rows, 6):
                hit = sorted(R["terms"][item["id"]] & G.keys(), key=lambda e: G[e][0])
                item["genes"] = [_sym(I, e) for e in hit if _sym(I, e)][:4]
                out.append(item)
    n_strong = sum(1 for t in G.values() if t[0] == 1)
    top3 = sorted(processes[:3], key=lambda x: (-x["hits"], x["p"]))
    head_term = ("“%s”" % top3[0]["name"]) if top3 else (("“%s”" % pathways[0]["name"]) if pathways else "")
    # ---- nearest diseases with the shared biology
    nb = st.neighbours(disease_id, k=k)["rows"]
    near = []
    for r in nb:
        lvl = link_level(r["probability"], r["probability_sd"])
        ent = dict(disease_id=r["disease_id"], label=r["label"], disease_class=r["disease_class"], probability=round(r["probability"], 3),
                   probability_sd=round(r["probability_sd"], 3), level=lvl, level_word=LEVEL_WORD[lvl], seeds_disagree=r["probability_sd"] > 0.1)
        if I is not None:
            Gb = I["dis_genes"].get(r["disease_id"], {})
            sh = sorted(G.keys() & Gb.keys(), key=lambda e: (min(G[e][0], Gb[e][0]), _sym(I, e) or "~"))
            ent["shared_genes"] = [_sym(I, e) for e in sh if _sym(I, e)][:4]
            ent["n_shared_genes"] = len(sh)
            pb = {t for t, *_ in _enrich(I["reactome"], Gb)[:25]}
            ent["shared_pathways"] = [I["reactome"]["names"][t] for t in [x["id"] for x in pathways] if t in pb][:2]
            gtxt = ("shares %d gene%s (%s)" % (len(sh), "" if len(sh) == 1 else "s", ", ".join(ent["shared_genes"][:3]))) if sh else "no gene in common"
            ent["shared_text"] = gtxt + ((("; both involve “%s”" if sh else ", but both involve “%s”") % ent["shared_pathways"][0]) if ent["shared_pathways"] else "")
        try:                                             # v4.15.20: broad MONDO grouping term? (display only)
            from . import groups as _groups
            nbel = len(_groups.below(r["disease_id"]))
            ent["group_size"] = nbel if nbel >= _groups.MIN_GROUP else 0
        except Exception:
            ent["group_size"] = 0
        near.append(ent)
    near_by_score = list(near)                          # score order, used for the confidence wording below
    near = _infectious.stable_rerank(near)              # H51 display order: infectious diseases after disease-specific ones
    # ---- drugs: in this disease, and used in nearby diseases (hypothesis only)
    drugs_here, drugs_near = [], []
    try:
        from . import drugs as D
        dx = D._load()
        df, by_dis = dx["df"], _disease_drugs(dx["df"])
        mine = _drug_rows(df, by_dis, disease_id).sort_values(["_r", "max_phase", "n_trials"], ascending=[True, False, False])
        seen_n = set()
        for r in mine.itertuples(index=False):
            nm = clean_drug(r.compound_label)
            if nm.lower() in seen_n:
                continue
            seen_n.add(nm.lower())
            drugs_here.append(dict(compound_id=r.compound_id, drug=nm, status=r.status, status_word=D.STATUS_LABEL[r.status], n_trials=int(r.n_trials)))
            if len(drugs_here) >= 8:
                break
        have = {clean_drug(x).lower() for x in mine["compound_label"].head(3000)}
        agg: dict = {}
        for r in near[:min(len(near), 8)]:
            sub = _drug_rows(df, by_dis, r["disease_id"])
            for x in sub.itertuples(index=False):
                nm = clean_drug(x.compound_label)
                if x.status not in ("approved", "phase4", "phase3", "phase2") or nm.lower() in have:
                    continue
                a = agg.setdefault(nm.lower(), dict(compound_id=x.compound_id, drug=nm, status=x.status, from_=[]))
                if STATUS_ORDER.index(x.status) < STATUS_ORDER.index(a["status"]):
                    a["status"] = x.status
                if r["label"] not in a["from_"]:
                    a["from_"].append(r["label"])
        for a in sorted(agg.values(), key=lambda a: (-len(a["from_"]), STATUS_ORDER.index(a["status"]), a["drug"] or ""))[:8]:
            drugs_near.append(dict(compound_id=a["compound_id"], drug=a["drug"], status=a["status"], status_word=D.STATUS_LABEL[a["status"]],
                                   used_in=a["from_"][:3], n_diseases=len(a["from_"])))
        n_drugs_total = int(len(mine))
    except Exception:                                           # noqa: BLE001 - drug index still building or missing
        n_drugs_total = None
    # ---- plain-language text
    cls = dis.get("disease_class")
    kind_txt = ("a rare " if cls == "rare" else "a common " if cls == "common" else "a ") + ("cancer" if dis.get("is_cancer") else "disease")
    if I is None:
        what = "%s is %s in this atlas." % (label, kind_txt)
    elif G:
        top = ", ".join(g["symbol"] for g in genes[:3] if g["symbol"] != "unnamed gene")
        what = "%s is %s with %d known gene link%s%s%s." % (
            label, kind_txt, len(G), "" if len(G) == 1 else "s", (" (best supported: %s)" % top) if top else "",
            ("; its genes are enriched for %s" % head_term) if head_term else "")
    else:
        what = "%s is %s. No gene links are recorded for it in the curated tables." % (label, kind_txt)
    grp = None
    try:                                                                  # v4.11.0: is this a group (a category), not one disease?
        from . import groups as _groups
        grp = _groups.info(st, disease_id)
    except Exception:                                                     # noqa: BLE001 - display only
        grp = None
    if grp:
        what = ("%s is a group of diseases, not a single disease: %d atlas diseases sit below it in the disease ontology. "
                "Its own record has %s, and the neighbours below come from those, not from its members." % (
                    label, grp["n_members"], ("%d gene link%s" % (len(G), "" if len(G) == 1 else "s")) if G else "no gene links"))
    lv = [n["level"] for n in near_by_score[:5]]
    near_word = "strong" if lv.count("high") >= 3 else "moderate" if lv.count("high") + lv.count("medium") >= 3 else "weak"
    if len(G) >= 5 and near_word != "weak":
        conf = "high"
        conf_txt = "Well characterised: %d gene links%s and clear nearest neighbours. Still a similarity result, not proof of a shared cause." % (
            len(G), "" if n_strong == len(G) else " (%d well supported)" % n_strong)
    elif len(G) == 0 or near_word == "weak":
        conf = "low"
        conf_txt = ("No known genes recorded, so the neighbours rest on phenotype and ontology similarity only. " if not G else "")\
            + "Treat the neighbours as leads to check, not conclusions."
    else:
        conf = "medium"
        conf_txt = "Some gene evidence (%d link%s) and %s neighbours. Check the shared genes before relying on a link." % (len(G), "" if len(G) == 1 else "s", near_word)
    if grp:
        conf_txt += " This name is a group, so the neighbours reflect the category's own gene links only; use the members to see the group."
    prompt = ("Write a one-page plain-language briefing on %s for a bench scientist: what the disease is, the biology behind it (key genes and pathways), "
              "which nearby diseases share that biology and why, and which drugs or experiments are worth considering. "
              "Say how confident each statement is, and mark what is a hypothesis." % label)
    return dict(release=st.version, disease=dis, what=what, group=grp, genes=genes, n_genes=len(G), n_genes_strong=n_strong, n_genes_unnamed=(len(G) - len([1 for e in G if _sym(I, e)])) if I else 0,
                pathways=pathways, processes=processes, nearest=near, drugs=drugs_here, n_drugs=n_drugs_total, drugs_nearby=drugs_near,
                confidence=dict(level=conf, word=LEVEL_WORD[{"high": "high", "medium": "medium", "low": "low"}[conf]], text=conf_txt),
                prompt=prompt,
                note="Scores are DisAtlas similarity scores (5-seed mean embedding cosine), not causal evidence.")


# ------------------------------------------------------------------ cluster labels for the map
def curated_cluster_names(version: str) -> dict:
    """{cluster: {name, confidence, evidence}} from the release cluster themes (Table S10;
    zenodo/model_outputs/clusters/cluster_summary_k55.parquet). Name: the tested mechanism term if that test passed, else
    the organ system if the anatomy test passed, else the tested GO process if that test passed; clusters whose theme is
    'unresolved' keep the automatic name. confidence is the release theme."""
    if version != rd.RELEASE or not rd.exists("cluster_summary"):
        return {}
    out = {}
    for r in rd.cluster_summary().itertuples(index=False):
        c = int(str(r.cluster).lstrip("c"))
        if r.mechanism_test and isinstance(r.mechanism_term, str):
            name, ev = r.mechanism_term, "mechanism term %s, share %.2f, fold %.1f" % (r.mechanism_term_id, r.mechanism_share, r.mechanism_fold)
        elif r.anatomy_test and isinstance(r.organ_system, str):
            name, ev = r.organ_system, "organ system share %.2f, fold %.1f" % (r.organ_share, r.organ_fold)
        elif r.go_test and isinstance(r.go_term_tested, str):
            name, ev = r.go_term_tested, "GO process %s, share %.2f, fold %.1f" % (r.go_term_id, r.go_share, r.go_fold)
        else:
            continue
        out[c] = dict(cluster=c, name=name[:1].upper() + name[1:], confidence=str(r.theme), evidence=ev)
    return out


@router.get("/api/guide/clusters")
def guide_clusters(request: Request, release: str | None = None):
    from .map_api import get_map
    st = _store(request, release)
    key = ("clusters", st.version)
    if key in _cache:
        return _cache[key]
    m = get_map(request, release=st.version, layout="manuscript")
    pts = [p for p in m["points"] if p.get("cluster") is not None]
    by = defaultdict(list)
    for p in pts:
        by[p["cluster"]].append(p)
    names = [p["label"] for p in m["points"] if p.get("label")]
    df, N = name_doc_freq(names), len(names)
    used, out = set(), []
    for c, mem in sorted(by.items(), key=lambda kv: -len(kv[1])):
        ai = dense_point([p["x"] for p in mem], [p["y"] for p in mem])
        cx, cy = mem[ai]["x"], mem[ai]["y"]
        near = sorted(mem, key=lambda p: (p["x"] - cx) ** 2 + (p["y"] - cy) ** 2)
        label = None
        cands = cluster_terms([p["label"] for p in mem if p.get("label")], df, N, used)
        if cands and len(mem) >= 8:
            label = cands[0][0]
            for w in label.split():
                used.add(w)
            used.add(label)
        ex = [p["label"] for p in near[:3] if p.get("label")]
        out.append(dict(cluster=c, n=len(mem), x=round(cx, 4), y=round(cy, 4),
                        label=(label[:1].upper() + label[1:]) if label else ("Near " + (ex[0] if ex else "cluster %d" % c)),
                        basis="names" if label else "central", examples=ex))
    note = "Cluster names are the words most characteristic of the disease names in each cluster; if none stands out, the name of the most central disease is used."
    cur = curated_cluster_names(st.version)
    if cur:
        for o in out:
            k = cur.get(o["cluster"])
            o["code"] = "C%d" % o["cluster"]
            if k:
                o.update(auto_label=o["label"], label=k["name"], basis="curated", confidence=k.get("confidence"),
                         evidence=k.get("evidence"))
        note = ("Cluster names are the release cluster themes (Table S10): the enriched mechanism term, organ system or GO "
                "process of each cluster; unresolved clusters keep the name built from their disease names.")
    res = dict(release=st.version, clusters=out, note=note)
    _cache[key] = res
    return res


# ------------------------------------------------------------------ briefing for a SET of diseases (v4.15.1)
TIER_WEIGHT = {1: 1.0, 2: 0.6, 3: 0.3}          # curated gene-link tiers as weights for the set average


def _set_drugs(member_ids: list, labels: dict, n: int, min_support: float) -> tuple:
    """Drugs tried in the selected diseases, with k of n: in how many of them each drug appears.

    Each drug is counted once per disease (a disease with 40 trials of one drug does not outvote the others)
    and nothing is truncated per disease before counting. -> (rows, n_distinct_drugs)
    """
    from . import drugs as D
    dx = D._load()
    df, by_dis = dx["df"], _disease_drugs(dx["df"])
    agg: dict = {}
    for d in member_ids:
        seen = set()
        for x in _drug_rows(df, by_dis, d).itertuples(index=False):
            nm = clean_drug(x.compound_label)
            key = nm.lower()
            if not nm or key in seen:
                continue
            seen.add(key)
            a = agg.setdefault(key, dict(compound_id=x.compound_id, drug=nm, status=x.status, n_trials=0, members=[]))
            if STATUS_ORDER.index(x.status) < STATUS_ORDER.index(a["status"]):
                a["status"] = x.status
            a["n_trials"] += int(x.n_trials)
            if d not in a["members"]:
                a["members"].append(d)
    rows = []
    for a in sorted(agg.values(), key=lambda a: (-len(a["members"]), STATUS_ORDER.index(a["status"]), a["drug"] or "")):
        k = len(a["members"])
        rows.append(dict(compound_id=a["compound_id"], drug=a["drug"], status=a["status"],
                         status_word=D.STATUS_LABEL[a["status"]], n_trials=a["n_trials"], k=k, n=n,
                         support=k / n, below_support=(k / n) < min_support, members=a["members"][:8],
                         member_labels=[labels.get(x, x) for x in a["members"]][:8]))
    return rows, len(agg)


_PAIRS_CACHE: dict = {}
_PAIRS_CACHE_MAX = 64


@router.get("/api/guide/set_pairs")
def guide_set_pairs(request: Request, ids: str, release: str | None = None):
    """v4.15.6: how close the selected diseases are to EACH OTHER (no target disease): every member pair with the
    similarity score and the rank the pair explorer shows, plus the closeness label of the set.

    The pair score is the seed-mean predicted link probability of the second disease given the first (the score of
    its row in the first disease's Top-K table); ``rank_ab`` is its row number there and ``rank_ba`` the position of
    the first disease in the second one's list. Pairs come closest first. ``members`` carries a mean over the
    pairs a member belongs to, so the least close member is easy to see. At most ``set_trace.CAP`` members are used;
    the rest are reported under ``capped``. Display only, not a model score.
    """
    st = _store(request, release)
    from . import set_trace as S
    sel = S.select([x for x in str(ids or "").replace(" ", "").split(",") if x], target="")
    members, unknown = [], []
    for d in sel["members"]:
        try:
            i = st.get(d)
        except KeyError:
            unknown.append(d)
            continue
        members.append(st.disease(i))
    mids = [m["disease_id"] for m in members]
    base = dict(release=st.version, kind="set_pairs", n_members=len(mids), members=members, member_ids=mids,
                unknown=unknown, capped=sel["capped"], duplicates=sel["duplicates"], cap=sel["cap"])
    if len(mids) < 2:
        return dict(base, available=False, pairs=[],
                    reason="Select at least two diseases; one disease has no pairs.")
    key = (st.version, tuple(sorted(mids)))
    hit = _PAIRS_CACHE.get(key)
    if hit is not None:
        return dict(base, **hit)
    pw = st.pairwise(mids)
    coh = S.coherence(pw["mean"])
    labels = {m["disease_id"]: m["label"] for m in members}
    pairs, failed = [], []
    try:
        sc = st.set_pair_scores(mids)
    except (KeyError, IndexError, ValueError):
        sc = {}
    smids = sorted(mids)        # a fixed direction per pair, so the cached answer does not depend on the order of the ids
    for x in range(len(smids)):
        for y in range(x + 1, len(smids)):
            a, b = smids[x], smids[y]
            ab, ba = sc.get((a, b)), sc.get((b, a))
            if ab is None or ba is None:
                failed.append(dict(a=a, b=b, a_label=labels[a], b_label=labels[b]))
                continue
            pairs.append(dict(a=a, b=b, a_label=labels[a], b_label=labels[b], probability=ab["probability"],
                              probability_sd=ab["probability_sd"], rank_ab=ab["rank"], rank_ba=ba["rank"],
                              n_candidates=ab["n_candidates"]))
    try:
        cp = st.cos_percentiles([(p["a"], p["b"]) for p in pairs])         # v4.15.16: the value of the radar
    except Exception:                                                      # noqa: BLE001 - the radar is left out, the table stays
        cp = [None] * len(pairs)
    for p, c in zip(pairs, cp):
        p["cosine"], p["cos_percentile"] = (round(c[0], 4), round(c[1], 3)) if c else (None, None)
    pairs.sort(key=lambda p: (-p["probability"], p["a"], p["b"]))
    per = {d: [] for d in mids}
    for p in pairs:
        per[p["a"]].append(p["probability"])
        per[p["b"]].append(p["probability"])
    mem_mean = [dict(disease_id=d, label=labels[d], n_pairs=len(per[d]),
                     mean_probability=(sum(per[d]) / len(per[d])) if per[d] else None) for d in mids]
    out = dict(available=bool(pairs), pairs=pairs, failed_pairs=failed, member_means=mem_mean, coherence=coh, cos_universe=len(st.ids) * (len(st.ids) - 1) // 2,
               pairwise=dict(n=pw["n"], mean=pw["mean"], min=pw["min"], max=pw["max"]),
               reason=None if pairs else "The pair scores could not be computed for this selection.")
    if pairs:
        if len(_PAIRS_CACHE) >= _PAIRS_CACHE_MAX:
            _PAIRS_CACHE.pop(next(iter(_PAIRS_CACHE)))
        _PAIRS_CACHE[key] = out
    return dict(base, **out)


@router.get("/api/guide/briefing_set")
def guide_briefing_set(request: Request, ids: str, release: str | None = None, k: int = Query(10, ge=3, le=30),
                       min_support: float = Query(0.3, ge=0.0, le=1.0)):
    """Plain-language briefing for a SET of selected diseases: what recurs across the members, with k of n.

    Every row says how many of the selected diseases back it, and a member that lacks the item counts as zero,
    so an item one disease carries cannot outrank an item they all share. Members with no gene links are listed
    under ``coverage`` rather than dropped, and the confidence panel is the same one the set trace returns.
    """
    st = _store(request, release)
    from . import set_trace as S
    sel = S.select([x for x in str(ids or "").replace(" ", "").split(",") if x], target="")
    members, unknown = [], []
    for d in sel["members"]:
        try:
            i = st.get(d)
        except KeyError:
            unknown.append(d)
            continue
        members.append(st.disease(i))
    mids = [m["disease_id"] for m in members]
    labels = {m["disease_id"]: m["label"] for m in members}
    n = len(mids)
    if n < 2:
        return dict(release=st.version, kind="set", available=False, n_members=n, members=members, member_ids=mids,
                    unknown=unknown, capped=sel["capped"], duplicates=sel["duplicates"], cap=sel["cap"],
                    reason="Select at least two diseases; a briefing on one disease is the disease briefing.")
    I = _load() if available() else None
    # ---- genes that recur across the members (tier-weighted, a member without the gene counts as zero)
    Gm, per, no_genes = {}, [], []
    for d in mids:
        G = (I["dis_genes"].get(d, {}) if I is not None else {})
        Gm[d] = G
        if G:
            per.append({e: TIER_WEIGHT.get(t[0], 0.3) for e, t in G.items()})
        else:
            no_genes.append(d)
    rows = S.aggregate(per, None, min_support) if per else []
    genes = []
    for r in rows:
        if I is None or len(genes) >= 12:
            break
        if not _sym(I, r["id"]):
            continue
        hold = [d for d in mids if r["id"] in Gm[d]]
        g = _gene_row(I, r["id"], min(Gm[d][r["id"]][0] for d in hold))
        g.update(k=r["k"], n=len(per), support=r["support"], below_support=r["below_support"],
                 members=hold[:8], member_labels=[labels[d] for d in hold][:8])
        genes.append(g)
    union = {e for G in Gm.values() for e in G}
    # ---- pathways and processes of the pooled genes, each with the number of members behind it
    pathways, processes = [], []
    if I is not None and union:
        for key, out in (("reactome", pathways), ("go", processes)):
            R = I[key]
            er = [x for x in _enrich(R, union) if x[1] >= 2 or (len(union) <= 3 and x[1] >= 1)]
            for item in _dedupe(R, union, er, 6):
                hit = sorted(R["terms"][item["id"]] & union, key=lambda e: min(Gm[d][e][0] for d in mids if e in Gm[d]))
                item["genes"] = [_sym(I, e) for e in hit if _sym(I, e)][:4]
                mem = [d for d in mids if R["terms"][item["id"]] & set(Gm[d])]
                item.update(k=len(mem), n=n, support=len(mem) / n, below_support=(len(mem) / n) < min_support,
                            members=mem[:8], member_labels=[labels[d] for d in mem][:8])
                out.append(item)
    # ---- drugs tried in the members
    drugs, n_drugs_total = [], None
    try:
        drugs, n_drugs_total = _set_drugs(mids, labels, n, min_support)
        drugs = drugs[:12]
    except Exception:                                   # noqa: BLE001 - drug index still building or missing
        drugs, n_drugs_total = [], None
    # ---- diseases closest to the set as a whole (the selected ones excluded)
    near = []
    try:
        nb = st.neighbours_multi(mids, k=k)["rows"]
    except KeyError:
        nb = []
    for r in S.drop_selected(nb, mids):
        lvl = link_level(r["probability"], r["probability_sd"])
        ent = dict(disease_id=r["disease_id"], label=r["label"], disease_class=r["disease_class"],
                   probability=round(r["probability"], 3), probability_sd=round(r["probability_sd"], 3),
                   level=lvl, level_word=LEVEL_WORD[lvl], seeds_disagree=r["probability_sd"] > 0.1)
        if I is not None:
            Gb = I["dis_genes"].get(r["disease_id"], {})
            sh = sorted(union & Gb.keys(), key=lambda e: (Gb[e][0], _sym(I, e) or "~"))
            mem = [d for d in mids if set(Gm[d]) & Gb.keys()]
            ent.update(shared_genes=[_sym(I, e) for e in sh if _sym(I, e)][:4], n_shared_genes=len(sh),
                       k=len(mem), n=n, support=len(mem) / n, member_labels=[labels[d] for d in mem][:8])
            ent["shared_text"] = ("shares %d gene%s (%s) with %d of the %d selected diseases" % (
                len(sh), "" if len(sh) == 1 else "s", ", ".join(ent["shared_genes"][:3]), len(mem), n)) if sh \
                else "no gene in common with the selected diseases"
        near.append(ent)
    near = _infectious.stable_rerank(near)
    # ---- how far to trust it: the set trace panel, on the gene evidence
    pw = st.pairwise(mids)
    coh = S.coherence(pw["mean"])
    _one = S.cut_ties(rows, S.LOO_TOP)
    loo = S.leave_one_out(per, None, min_support) if len(per) >= 2 else \
        dict(top=[x["id"] for x in _one], n_top=len(_one), overlaps=[], min_overlap=len(_one),
             mean_overlap=float(len(_one)), stability=None)
    cover = len(per) / n
    conf = S.confidence(S.cut_ties(rows, S.LOO_TOP), loo, cover, coh, cover_word="gene links recorded")
    # ---- plain language
    ncancer = sum(1 for m in members if m.get("is_cancer"))
    nrare = sum(1 for m in members if m.get("disease_class") == "rare")
    top_g = ", ".join(g["symbol"] for g in genes[:3] if g["symbol"] != "unnamed gene")
    head = ("\u201c%s\u201d" % processes[0]["name"]) if processes else (("\u201c%s\u201d" % pathways[0]["name"]) if pathways else "")
    mix = ([("%d cancer%s" % (ncancer, "" if ncancer == 1 else "s"))] if ncancer else []) + \
          ([("%d rare" % nrare)] if nrare else [])
    txt = ["%d selected diseases%s." % (n, (" (%s)" % ", ".join(mix)) if mix else ""), coh["text"]]
    if not union:
        txt.append("No gene links are recorded for any of them, so the shared biology cannot be read from the curated tables.")
    else:
        lead = [g for g in genes[:3] if g["symbol"] != "unnamed gene"]
        rec = [g for g in genes if g["k"] >= 2]
        if not rec:
            clause = "no gene is shared by more than one of them"
        elif lead and all(g["k"] == lead[0]["k"] for g in lead):
            clause = "%s %s in %d of the %d with gene links" % (
                ", ".join(g["symbol"] for g in lead), "recurs" if len(lead) == 1 else "recur", lead[0]["k"], len(per))
        else:
            clause = "the most shared are %s (of the %d with gene links)" % (
                ", ".join("%s in %d" % (g["symbol"], g["k"]) for g in lead), len(per))
        txt.append("%d gene link%s recorded across the set; %s." % (len(union), "" if len(union) == 1 else "s", clause))
        if head:
            txt.append("Pooled, their genes are enriched for %s." % head)
    if no_genes:
        txt.append("%d of the selected diseases have no gene links recorded (%s); they contribute nothing to the rows above." % (
            len(no_genes), ", ".join(labels[d] for d in no_genes[:3]) + (" and others" if len(no_genes) > 3 else "")))
    if drugs:
        shared_d = [x for x in drugs if x["k"] >= 2]
        txt.append("%d drug%s recorded against the selected diseases%s." % (
            n_drugs_total, "" if n_drugs_total == 1 else "s",
            ("; %s %s in %d of them" % (shared_d[0]["drug"], "appears", shared_d[0]["k"])) if shared_d else ", none of them in more than one"))
    if near:
        txt.append("Closest to the set as a whole: %s." % ", ".join(x["label"] for x in near[:3]))
    txt.append("Confidence %s: %s." % (conf["label"], "; ".join(conf["reasons"]) if conf["reasons"] else "nothing in the five numbers stands out"))
    prompt = ("Write a plain-language briefing for a bench scientist on what these %d diseases have in common: %s. "
              "Use the genes, pathways and drugs that recur across them (each row says in how many of the %d it appears), "
              "say which statements are well supported and which are hypotheses, and name the diseases closest to the set." % (
                  n, "; ".join(labels[d] for d in mids), n))
    return dict(release=st.version, kind="set", available=True, n_members=n, members=members, member_ids=mids,
                unknown=unknown, capped=sel["capped"], duplicates=sel["duplicates"], cap=sel["cap"],
                coverage=dict(n_selected=n, n_with_genes=len(per), fraction=cover,
                              no_genes=[dict(disease_id=d, label=labels[d]) for d in no_genes]),
                coherence=coh, pairwise=dict(n=pw["n"], mean=pw["mean"], min=pw["min"], max=pw["max"]),
                confidence=conf, leave_one_out=loo, min_support=min_support,
                genes=genes, n_genes=len(union), pathways=pathways, processes=processes,
                drugs=drugs, n_drugs=n_drugs_total, nearest=near, text=" ".join(txt), prompt=prompt,
                note="Every row shows k of n: how many of the selected diseases back it. Scores are DisAtlas "
                     "similarity scores (5-seed mean embedding cosine), not causal evidence.")


# ------------------------------------------------------------------ v4.15.12: overall confidence of every disease (map size by confidence)
CONF_RANK = {"low": 1, "medium": 2, "high": 3}


def overall_level(n_genes: int, link_levels) -> str:
    """The overall confidence of a one-disease briefing: the same rule as guide_briefing. n_genes = recorded gene links;
    link_levels = the link levels (high / medium / low) of the nearest diseases in score order, of which the first 5 count."""
    lv = list(link_levels)[:5]
    near_word = "strong" if lv.count("high") >= 3 else "moderate" if lv.count("high") + lv.count("medium") >= 3 else "weak"
    if n_genes >= 5 and near_word != "weak":
        return "high"
    if n_genes == 0 or near_word == "weak":
        return "low"
    return "medium"


_CONF: dict = {}
_CONF_LOCK = threading.Lock()


_CONF_RULE = 1          # bump when overall_level / link_level / the neighbour count change, so a saved file is not reused


def _conf_cache_path(st) -> str:
    d = os.environ.get("DISATLAS_CONF_CACHE_DIR") or cfg.CONF_CACHE_DIR
    return os.path.join(d, "confidence_%s_cosine.json" % st.version)


def _conf_key(st) -> str:
    """What the saved levels depend on: the release, the rule, the disease list, the gene-link table and the score source."""
    import hashlib
    fs = []
    for sub in ("gencc/disease_gene.parquet", "orphanet/disease_gene.parquet", "public_disease_gene/disease_gene.parquet",
                "opentargets/disease_gene_direct.parquet", "opentargets/disease_gene_relaxed.parquet",
                "bikg_habcd/habcd_bikg_gene_edges.parquet"):
        try:
            t = os.stat(rd.path("raw/" + sub)); fs.append("%d:%d" % (t.st_size, int(t.st_mtime)))
        except OSError:
            fs.append("none")
    fs = ",".join(fs)
    h = hashlib.sha1()
    for part in (st.version, str(_CONF_RULE), str(len(st.ids)), fs, str(getattr(st, "score_source", "")), "|".join(st.ids)):
        h.update(part.encode("utf-8", "replace")); h.update(b"\0")
    return h.hexdigest()


def _conf_load(st):
    try:
        with open(_conf_cache_path(st), encoding="utf-8") as fh:
            d = json.load(fh)
        if d.get("key") == _conf_key(st) and isinstance(d.get("rank"), dict) and len(d["rank"]) == len(st.ids):
            return d["rank"]
    except (OSError, ValueError):
        pass
    return None


def _conf_save(st, rank: dict) -> None:
    p = _conf_cache_path(st)
    try:
        os.makedirs(os.path.dirname(p), exist_ok=True)
        tmp = p + ".%d.tmp" % os.getpid()
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(dict(key=_conf_key(st), rule=_CONF_RULE, release=st.version, rank=rank), fh, separators=(",", ":"))
        os.replace(tmp, p)
    except OSError:
        pass                                                    # a missing cache only costs the computation


def _conf_run(st, I, state: dict) -> None:
    try:
        rank = _conf_load(st)
        if rank is not None:
            state["done"] = state["total"]; state["rank"] = rank; state["cached"] = True
            return
        out = {}
        for n, d in enumerate(st.ids):
            rows = st.neighbours(d, k=5)["rows"]
            lv = [link_level(r["probability"], r["probability_sd"]) for r in rows]
            G = I["dis_genes"].get(d, {}) if I is not None else {}
            out[d] = CONF_RANK[overall_level(len(G), lv)]
            state["done"] = n + 1
        _conf_save(st, out)
        state["rank"] = out
    except Exception as e:                                      # noqa: BLE001 - reported to the page
        state["error"] = type(e).__name__ + ": " + str(e)[:200]


def _conf_start(st, I) -> dict:
    """Start the background computation for one release unless it has started already; returns its state."""
    with _CONF_LOCK:
        state = _CONF.get(st.version)
        if state is None:
            state = dict(done=0, total=len(st.ids), rank=None, error=None)
            _CONF[st.version] = state
            threading.Thread(target=_conf_run, args=(st, I, state), name="guide-conf", daemon=True).start()
        return state


def warm_conf(st) -> None:
    """v4.15.14: start the computation at server start (after the guide index is built), so it is usually ready when the map asks."""
    def run():
        try:
            _conf_start(st, _load() if available() else None)
        except Exception:                                       # noqa: BLE001 - the endpoint retries on first request
            import logging
            logging.getLogger("disatlas.guide").exception("confidence warm-up failed")
    threading.Thread(target=run, name="guide-conf-warm", daemon=True).start()


@router.get("/api/guide/confidence_all")
def guide_confidence_all(request: Request, release: str | None = None):
    """Overall confidence of every disease as 3 = high, 2 = medium, 1 = low (the rule of the briefing heading badge). It is computed once per
    release in a background thread on the first request; until then the answer carries the progress (ready false)."""
    st = _store(request, release)
    key = st.version
    state = _CONF.get(key) or _conf_start(st, _load() if available() else None)
    if state["rank"] is not None:
        return dict(ready=True, release=key, rank=state["rank"])
    if state["error"]:
        with _CONF_LOCK:
            _CONF.pop(key, None)
        return dict(ready=False, error=state["error"], done=state["done"], total=state["total"])
    return dict(ready=False, done=state["done"], total=state["total"])
