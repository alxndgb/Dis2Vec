"""Figure 4 d/e/f style pair view (display only) of the release trace (walk_trace.py / display_rules.rank_walk_trace).

Display criteria follow the manuscript's interpretation figure:
  * rows are the app's H54 order (share x IDF, Reactome infection pathways and infectious neighbours last);
  * channel rows (broad, specific, both channels) are not items (they are shown in the evidence-type bar only);
  * hub neighbour diseases (top 1% by number of neighbours) are left out; an Orphanet node that MONDO marks equivalent to a
    MONDO node already listed is shown once under the MONDO node (release MONDO cross-reference, mondo_body_system_13021.tsv);
  * diagram (panel d): top 8 items, top 5 genes, top 3 neighbours; bars (panel f): top 5 items, 3 genes, 2 neighbours;
  * evidence-type bar (panel e): share of the walk mass by evidence-type group, summed over all items of the pair.
Shares are the computed values of the trace and are never changed. This is an explanation of a pair, not a pair score.
"""
from __future__ import annotations

import json
import os
import re

K_DIAGRAM = dict(modules=8, genes=5, neighbours=3)
K_BARS = dict(modules=5, genes=3, neighbours=2)
TOP_N = None        # v4.13.2: every row of each evidence category is kept (None = no limit)
HEAD_N = dict(modules=6, genes=5, neighbours=3, links=5)   # v4.13.0: leading evidence strip
# evidence categories of the explorer: key, tab title, item groups, background (least specific evidence, shown last and muted)
CATEGORIES = [("pathway", "Pathways", ("Pathway",), False), ("mech", "Mechanism nodes", ("Mechanism node",), False),
              ("lit", "Literature mechanisms", ("Literature mechanism",), False), ("named", "Named gene sets", ("Named gene set",), False),
              ("go", "GO processes", ("GO process",), False), ("rare", "Shared rare genes", ("Shared rare gene",), False),
              ("gene", "Genes", None, False), ("nb", "Neighbour diseases", None, False),
              ("broad", "Broad similarity", None, True),
              ("pheno", "Phenotype, cell, tissue", ("Phenotype, cell or tissue",), True)]
GROUP_TAB = {g: k for k, _, gs, _ in CATEGORIES if gs for g in gs}
GROUP_TAB["Broad similarity"] = "broad"
BACKGROUND_GROUPS = ("Broad similarity", "Phenotype, cell or tissue")
_RE_REACT = re.compile(r"R-HSA-\d+")
_RE_GO = re.compile(r"GO:\d{7}")

GROUP = {"Reactome pathway": "Pathway", "Literature pathway": "Pathway", "Literature GO process": "GO process",
         "GO process (pathology)": "GO process", "Mechanism node (curated)": "Mechanism node",
         "Mechanism node (automated)": "Mechanism node", "Literature mechanism": "Literature mechanism",
         "Named gene set": "Named gene set", "HPO phenotype": "Phenotype, cell or tissue",
         "Cell type (pathology)": "Phenotype, cell or tissue", "Anatomy (pathology)": "Phenotype, cell or tissue",
         "Shared rare gene": "Shared rare gene", "Broad similarity": "Broad similarity",
         "Class-factor residual": "Class-factor residual", "Other": "Other", "Gene": "Gene",
         "Specific channel": "Specific channel", "Both channels": "Both channels"}
GCOL = {"Broad similarity": "#1b9e77", "Pathway": "#2b6cb0", "GO process": "#8fb8de", "Mechanism node": "#7b3294",
        "Literature mechanism": "#c2a5cf", "Named gene set": "#e08214", "Shared rare gene": "#35978f",
        "Phenotype, cell or tissue": "#b2182b", "Class-factor residual": "#bdbdbd", "Other": "#bdbdbd",
        "Gene": "#252525", "Neighbour disease": "#9a9a9a", "Specific channel": "#7b3294", "Both channels": "#8fb8de"}
GORDER = ["Broad similarity", "Specific channel", "Both channels", "Class-factor residual", "Pathway", "Mechanism node", "Literature mechanism", "Named gene set",
          "Shared rare gene", "GO process", "Phenotype, cell or tissue", "Other"]

_EQ: dict | None = None


def _eq() -> dict:
    global _EQ
    if _EQ is None:
        try:
            from . import release_data as rd           # Orphanet id -> its MONDO term (raw/mondo/mondo_body_system_13021.tsv)
            t = rd.mondo_body_system()
            _EQ = {d: m for d, m in zip(t["disease_id"], t["mondo_id"]) if m and not d.startswith("MONDO:")}
        except Exception:
            _EQ = {}
    return _EQ


def short(lbl) -> str:
    """Label shortening of the figure script (generic rules only)."""
    s = re.sub(r" \(literature pattern v?\d+\)", ", literature", str(lbl))
    for a, b in [(" (complement generic)", ""), (" (complement C5 MAC)", ""), (" (complement C3 proximal)", " proximal"),
                 (" (autoantibody)", ""),
                 ("complement-fixing autoantibody (IgG1/IgG3 to cell-surface antigen; C1q->C3->C5->MAC; tissue C3/C9neo deposition; CDC)",
                  "complement-fixing autoantibody"),
                 ("broad channel similarity (GO, HPA, HPO, Pfam)", "broad similarity (GO, HPA, HPO, Pfam)")]:
        s = s.replace(a, b)
    return s


def _item(r: dict) -> dict:
    t = r.get("type") or "Other"
    g = GROUP.get(t, "Other")
    lb = short(r.get("label"))
    if t == "Mechanism node (automated)":
        lb += ", automated node"
    return dict(rank=r.get("display_rank"), id=r.get("item"), label=r.get("label"), short=lb, type=t, group=g,
                color=GCOL.get(g, GCOL["Other"]), share=r.get("frac_of_M2"), infectious=bool(r.get("reactome_infectious")),
                n_diseases=r.get("n_diseases"), idf=r.get("idf"))


def _nb(r: dict) -> dict:
    return dict(rank=None, id=r.get("neighbour"), label=r.get("label"), short=short(r.get("label")), share=r.get("frac_of_M2"),
                infectious=bool(r.get("infectious")), idf=r.get("idf"), color=GCOL["Neighbour disease"])


def _link(item_id, typ):
    """(kind, id) of the atlas guide entry for an item, or None (named sets, curated mechanism nodes, phenotype terms have none)."""
    s = str(item_id or "")
    if typ == "Gene":
        return ("gene", s.replace("ENSEMBL:", "")) if s else None
    m = _RE_REACT.search(s)
    if m and (typ in ("Reactome pathway", "Literature pathway") or s.startswith("MECHNODE:AUTO:")):
        return ("pathway", m.group(0))
    m = _RE_GO.search(s)
    if m and typ in ("Literature GO process", "GO process (pathology)"):
        return ("process", m.group(0))
    return None


def _xrow(r: dict, rank: int, typ: str) -> dict:
    lk = _link(r.get("item"), typ)
    d = dict(rank=rank, id=r.get("item"), label=r.get("label"), short=short(r.get("label")), type=typ,
             share=r.get("frac_of_M2"), n_diseases=r.get("n_diseases"), idf=r.get("idf"),
             infectious=bool(r.get("reactome_infectious")))
    if typ == "Mechanism node (automated)":
        d["short"] += ", automated node"
    if lk:
        d["link"] = dict(kind=lk[0], id=lk[1])
    return d


def _by_share(rows: list) -> list:
    out = sorted(rows, key=lambda x: -(x.get("share") or 0.0))[:TOP_N]
    return [dict(x, rank=i) for i, x in enumerate(out, 1)]


def build(out: dict, M2: float) -> dict:
    """out = display_rules.rank_walk_trace(tr, rules=True, rank='specificity') (full lists)."""
    mods_all = out["modules"]
    items = [r for r in mods_all if r.get("item") not in ("BROAD", "SPECIFIC", "MIXED")]
    genes = list(out["genes"])
    nb = [r for r in out["neighbours"] if not r.get("hub")]
    eq = _eq()
    listed = {str(r.get("neighbour")) for r in nb}
    merged = [r for r in nb if eq.get(str(r.get("neighbour"))) in listed]
    nb = [r for r in nb if r not in merged]
    comp: dict = {}
    for r in mods_all:
        g = GROUP.get(r.get("type") or "Other", "Other")
        comp[g] = comp.get(g, 0.0) + float(r.get("frac_of_M2") or 0.0)
    if out.get("composition"):                 # the trace gives its own composition (Figure 4 shares, or the channel split)
        comp = {c["group"]: float(c["share"]) for c in out["composition"]}
    composition = [dict(group=g, share=comp[g], color=GCOL.get(g, GCOL["Other"])) for g in GORDER if comp.get(g, 0) > 0]

    def pick(k):
        mi = [_item(r) for r in items[:k["modules"]]]
        ge = [dict(rank=i + 1, id=r.get("item"), label=r.get("label"), short=r.get("label"), share=r.get("frac_of_M2"),
                   color=GCOL["Gene"]) for i, r in enumerate(genes[:k["genes"]])]
        ne = [_nb(r) for r in nb[:k["neighbours"]]]
        for lst in (mi, ne):
            for i, x in enumerate(lst, 1):
                x["rank"] = i
        return dict(modules=mi, genes=ge, neighbours=ne)


    # ---- explorer: ranked lists per evidence category (all rows, by specificity and by share) ----
    label_of = {str(r.get("item")): r.get("label") for r in mods_all}
    ordered = sorted(items, key=lambda r: (r.get("display_rank") is None, r.get("display_rank") or 0))
    cats = []
    for key, title, groups, bg in CATEGORIES:
        if key == "gene":
            rows = [_xrow(r, i, "Gene") for i, r in enumerate(genes, 1)]
            tot = None
        elif key == "nb":
            rows = []
            for i, r in enumerate(nb, 1):
                x = _nb(r); x["rank"] = i; x["type"] = "Neighbour disease"; x["n_diseases"] = None
                x["hub"] = False
                for side in ("a", "b"):
                    ids = [m for m in str(r.get("top_modules_" + side) or "").split(";") if m]
                    x["via_" + side] = [short(label_of[m]) for m in ids if m in label_of][:3]
                rows.append(x)
            tot = None
        elif key == "broad":
            # v4.13.1: the broad-channel part (GO, HPA, HPO, Pfam similarity of a disease-disease edge) is not tied to a named item; what the
            # trace does record is, per shared neighbour, which fraction of each of its two edges is broad-channel. Its mass is 0.5 * mass * (fa + fb).
            rows = []
            for r in out["neighbours"]:
                if r in merged:
                    continue
                fa, fb = float(r.get("broad_frac_a") or 0.0), float(r.get("broad_frac_b") or 0.0)
                sh = 0.5 * float(r.get("frac_of_M2") or 0.0) * (fa + fb)
                if sh > 0:
                    rows.append(dict(id=r.get("neighbour"), label=r.get("label"), short=short(r.get("label")), type="Neighbour disease", share=sh, n_diseases=None,
                                     idf=None, infectious=bool(r.get("infectious")), hub=bool(r.get("hub")), broad_a=fa, broad_b=fb))
            rows.sort(key=lambda x: -x["share"])
            rows = [dict(x, rank=i) for i, x in enumerate(rows, 1)]
            tot = comp.get("Broad similarity")
            if not rows:
                continue
        else:
            sel = [r for r in ordered if GROUP.get(r.get("type") or "Other", "Other") in groups]
            rows = [_xrow(r, i, r.get("type") or "Other") for i, r in enumerate(sel, 1)]
            tot = sum(float(r.get("frac_of_M2") or 0.0) for r in sel)
        if not rows:
            continue
        cats.append(dict(key=key, title=title, background=bg, n=len(rows), share=tot, rows=rows[:TOP_N], rows_share=_by_share(rows)))
    core = [c for c in cats if c["share"] is not None and not c["background"]]
    default_tab = max(core, key=lambda c: c["share"])["key"] if core else (cats[0]["key"] if cats else None)
    head_items = [x for c in cats if c["share"] is not None and not c["background"] for x in c["rows"]]
    head_items.sort(key=lambda x: -(x.get("share") or 0.0) * (x.get("idf") or 1.0))
    seen_h, head_u = set(), []
    for x in head_items:                      # the same name can occur as a pathway and as its mechanism node: list it once
        k = str(x["short"]).lower().replace(", automated node", "")
        if k not in seen_h:
            seen_h.add(k); head_u.append(x)
    def _col(x):
        return GCOL.get(GROUP.get(x.get("type") or "Other", "Other"), GCOL["Other"])
    headline = dict(
        modules=[dict(x, tab=GROUP_TAB.get(GROUP.get(x["type"], "Other")), color=_col(x), group=GROUP.get(x["type"], "Other")) for x in head_u[:HEAD_N["modules"]]],
        genes=[dict(x, tab="gene", color=GCOL["Gene"]) for x in next((c["rows"] for c in cats if c["key"] == "gene"), [])[:HEAD_N["genes"]]],
        neighbours=[dict(x, tab="nb", color=GCOL["Neighbour disease"]) for x in next((c["rows"] for c in cats if c["key"] == "nb"), [])[:HEAD_N["neighbours"]]])
    # v4.13.1: the diagram of 4.12.0 again, with only the top specific links (background evidence left out), coloured by evidence type
    links = [dict(x, rank=i) for i, x in enumerate(headline["modules"][:HEAD_N["links"]], 1)]
    for c in composition:
        c["background"] = c["group"] in BACKGROUND_GROUPS
        c["tab"] = GROUP_TAB.get(c["group"])

    return dict(
        categories=cats, default_tab=default_tab, headline=headline, links=links, top_n=TOP_N,
        diagram=pick(K_DIAGRAM), bars=pick(K_BARS), composition=composition,
        n_items=len(items), n_genes=len(genes), n_shared_neighbours=len(nb), n_hubs_dropped=int(out.get("n_hubs") or 0),
        n_merged=len(merged), broad_share=float(out.get("broad_frac") or 0.0), M2=M2,
        has_evidence=bool(items or genes or nb),
        criteria=[
            "Rows are ordered by share of the walk mass x IDF (items that touch few diseases come first); Reactome infection pathways and infectious-disease neighbours are listed last.",
            "Hub diseases (top 1% by number of neighbours) are left out of the neighbour list because almost every pair shares them.",
            "An Orphanet node that MONDO marks equivalent to a MONDO node already listed, with identical edges, is shown once.",
            "The diagram shows the top 8 items, 5 genes and 3 neighbours; the bars show 5 items, 3 genes and 2 neighbours.",
            "The evidence-type bar sums the share of every item of the pair, including broad channel similarity (GO, HPA, HPO, Pfam), which is background similarity and not listed as an item.",
            "Each tab lists every row of one evidence category, in specificity order (share of the walk mass x IDF, infection pathways last) or by share. Tabs overlap: a gene set, its pathways and its genes describe the same walk mass, so shares are not added across tabs.",
            "Broad similarity is the share of the walk that runs over broad-channel edges (GO, HPA, HPO, Pfam feature similarity between two diseases). It is not tied to a named pathway, gene or term, so it cannot be listed as items; its tab lists the shared neighbour diseases that carry it, with the broad fraction of each of the two edges.",
            "Phenotype, cell and tissue terms are the least specific evidence; they are kept in the last tab and in the evidence-type bar, and left out of the leading evidence.",
            "Source: for the four Figure 4 case pairs, the rows and shares shown in the manuscript figure; for every other pair, the walk mass over the released training graph, split by shared neighbour and edge channel, with shared genes, Reactome pathways, GO processes and HPO phenotypes listed as overlaps (no share of the walk mass).",
            "Display only: shares are the computed walk-mass values; this view does not change a pair score."],
        kind=out.get("kind"), note=out.get("note"),
        source="webapp/app/walk_trace.py (release data: training graph, annotation tables, Figure 4 displayed rows)")
