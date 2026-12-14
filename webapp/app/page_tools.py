"""Page awareness and page control for the DisAtlas assistant.

The browser sends a snapshot of the whole page with every chat message (``context["page"]``, built by
static/agent_bridge.js): release, selected disease, pair A/B, the neighbour table and its settings, the selected drug
and its status filter, the map (colour mode, zoom, tool, annotation layers, what is in view), highlights and which
panels are open. ``context_text`` turns it into a compact prefix on the user's prompt, so the assistant always knows
what the user is looking at; ``get_page_state`` returns the full snapshot plus the actions taken so far this turn.

Control tools append UI actions. chat.py streams each new action to the browser as an ``action`` event right after
the tool returns, so the page changes while the assistant is still working (the final event repeats them for clients
that missed the stream). Every action is something a user can also do by hand on the page.

Drug data comes from app/drugs.py (release data: first-trial records for every drug, approved / failed / ongoing status
for the SI mechanism-timeline classes, ChEMBL names). Rows on hub diseases get hub=true here.
"""
from __future__ import annotations

import json
import re
from types import SimpleNamespace

try:
    from . import evidence
    from . import annotations as ann
    from . import display_rules
except ImportError:                     # imported as a top-level module (tests)
    import evidence
    import annotations as ann
    import display_rules

_D = {"type": "string", "description": "disease id, e.g. MONDO:0005015"}
_IDS = {"type": "array", "items": {"type": "string"}, "maxItems": 500}
MAX_PAGE_CHARS = 12000
STATUSES = ["approved", "phase4", "phase3", "phase2", "phase1", "other"]


class ActionList(list):
    """Per-turn UI action list that also carries the page snapshot the browser sent."""

    def __init__(self, context: dict | None = None):
        super().__init__()
        ctx = context or {}
        page = ctx.get("page") if isinstance(ctx.get("page"), dict) else {}
        self.page = page
        self.context = ctx
        self.sent = 0

    def pending(self) -> list:
        out = list(self[self.sent:])
        self.sent = len(self)
        return out


SPECS = [
    dict(name="get_page_state",
         description="Read what the user currently sees on the DisAtlas page: release, selected query disease, pair "
                     "A/B and its score, neighbour table (settings and top rows), selected drug with its status "
                     "filter and annotated diseases, map colour mode / zoom / tool / annotation layers / diseases in "
                     "view, highlight, and open panels. Includes the actions you already took this turn.",
         input_schema={"type": "object", "properties": {
             "section": {"type": "string", "enum": ["all", "query", "neighbours", "drug", "map", "panels"],
                         "description": "limit the answer to one part of the page (default all)"}}}),
    dict(name="find_diseases",
         description="Find diseases on the map that relate to a concept, by any mix of: name terms (whole words in the "
                     "disease name, plural ok, e.g. 'complement', 'lupus'; end a term with * for a prefix match), gene symbols linked to the disease in the MechDist "
                     "inputs (e.g. C3, CFH, C5), GO ids reached through those genes, and HPO phenotype ids. Returns "
                     "matching diseases with the reason each matched; pass the ids to annotate_map to show them.",
         input_schema={"type": "object", "properties": {
             "name_terms": {"type": "array", "items": {"type": "string"}, "maxItems": 20,
                            "description": "whole-word (plural ok); 'term*' = prefix"},
             "genes": {"type": "array", "items": {"type": "string"}, "maxItems": 200},
             "go_ids": {"type": "array", "items": {"type": "string"}, "maxItems": 50},
             "hpo_ids": {"type": "array", "items": {"type": "string"}, "maxItems": 50},
             "min_genes": {"type": "integer", "description": "a gene match needs at least this many of the genes "
                                                              "(default 1)"},
             "limit": {"type": "integer", "description": "max diseases returned (default 150, max 500)"}}}),
    dict(name="annotate_map",
         description="Draw a named annotation layer on the map: the given diseases get a coloured ring and a legend "
                     "entry. Layers stack: a new label adds a layer next to the existing ones (e.g. 'complement genes' and 'name contains "
                     "complement' are shown at once), and re-using a label replaces only that layer. Call clear_annotations to remove everything you drew. Set zoom=true to zoom the map to them.",
         input_schema={"type": "object", "properties": {
             "label": {"type": "string"}, "ids": _IDS,
             "colour": {"type": "string", "description": "optional CSS colour; a distinct colour is picked otherwise"},
             "zoom": {"type": "boolean"}}, "required": ["label", "ids"]}),
    dict(name="clear_map_annotations",
         description="Remove annotation layers from the map: one by label, or all when label is omitted.",
         input_schema={"type": "object", "properties": {"label": {"type": "string"}}}),
    dict(name="clear_annotations",
         description="Remove everything you added to the page in this session: your annotation layers on the map, your highlight "
                     "and the diseases you added to the selection. Layers, highlights and selections the user made themselves "
                     "are left alone (the Esc key does the same; the map's 'Clear All' button clears everything at once, the user's own marks included).",
         input_schema={"type": "object", "properties": {}}),
    dict(name="clear_highlight", description="Clear the highlight bar / highlighted diseases.",
         input_schema={"type": "object", "properties": {}}),
    dict(name="select_diseases",
         description="Change the multi-disease selection shown as tags under the map (same as clicking points). "
                     "mode add (default) | replace | remove. notes: optional short note per disease id, shown on its "
                     "tag (annotation). top_k=true then shows the Top-K table for the selection: one disease -> its "
                     "neighbours; several -> all other diseases ranked by their MEAN score over the selected ones. "
                     "At most 200 diseases.",
         input_schema={"type": "object", "properties": {
             "ids": {"type": "array", "items": {"type": "string"}, "maxItems": 200},
             "mode": {"type": "string", "enum": ["add", "replace", "remove"]},
             "notes": {"type": "object", "additionalProperties": {"type": "string"},
                       "description": "disease id -> short note (<= 120 chars) shown on the tag"},
             "top_k": {"type": "boolean"}}, "required": ["ids"]}),
    dict(name="clear_selection", description="Clear all selected diseases (tags under the map) and the Top-K table.",
         input_schema={"type": "object", "properties": {}}),
    dict(name="clear_query_disease", description="Unselect the query disease (same as the '× unselect' button).",
         input_schema={"type": "object", "properties": {}}),
    dict(name="set_pair_disease", description="Set only pair A or only pair B in the pair panel.",
         input_schema={"type": "object", "properties": {"slot": {"type": "string", "enum": ["a", "b"]},
                                                        "disease_id": _D}, "required": ["slot", "disease_id"]}),
    dict(name="set_neighbour_options",
         description="Change the neighbour table controls: k (25/50/100/250), rank by (probability|cosine: both rank by the DisAtlas similarity score, the 5-seed mean cosine), "
                     "class filter (all|rare|common). The table and the map neighbour rings update.",
         input_schema={"type": "object", "properties": {
             "k": {"type": "integer", "enum": [25] + list(range(50, 501, 50))},
             "by": {"type": "string", "enum": ["probability", "cosine"]},
             "disease_class": {"type": "string", "enum": ["all", "rare", "common"]}}}),
    dict(name="search_drugs",
         description="Search the drug index (release data: first-trial records 1996-2021 for every drug; approved, failed or ongoing status only for the SI mechanism-timeline drug classes) by name or compound id. Returns "
                     "compound ids with counts of approved indications, diseases and trials.",
         input_schema={"type": "object", "properties": {"query": {"type": "string"},
                                                        "limit": {"type": "integer"}}, "required": ["query"]}),
    dict(name="get_drug_diseases",
         description="Diseases recorded for one drug (compound id from search_drugs) with development status "
                     "(approved, highest trial phase where the release records it, else 'Trial, phase n/a' with the first-trial year) on this release's map, plus counts off the map.",
         input_schema={"type": "object", "properties": {"compound_id": {"type": "string"},
                                                        "status": {"type": "array", "items": {"type": "string",
                                                                   "enum": STATUSES}},
                                                        "limit": {"type": "integer"}},
                       "required": ["compound_id"]}),
    dict(name="select_drug",
         description="Select a drug in the Query panel so the map draws its diseases with one symbol per status "
                     "(star approved, circle phase 4, triangle phase 3, square phase 2, diamond phase 1, x other). "
                     "Optionally show only some statuses and zoom to them.",
         input_schema={"type": "object", "properties": {
             "compound_id": {"type": "string"},
             "show_status": {"type": "array", "items": {"type": "string", "enum": STATUSES},
                             "description": "statuses to show (default all)"},
             "zoom": {"type": "boolean"}}, "required": ["compound_id"]}),
    dict(name="set_drug_status_filter",
         description="Show only these development statuses for the selected drug (the status chips).",
         input_schema={"type": "object", "properties": {"show_status": {"type": "array", "items": {
             "type": "string", "enum": STATUSES}}}, "required": ["show_status"]}),
    dict(name="clear_drug", description="Remove the selected drug from the map.",
         input_schema={"type": "object", "properties": {}}),
    dict(name="set_map_view",
         description="Control the map like the toolbar does: colour mode (class = rare/common, cancer, cluster), "
                     "zoom to a target (fit = whole map, query, neighbours, highlight, drug, a layer label, or a list "
                     "of ids), zoom in/out by a factor, pan/box-zoom tool, or save the map as PNG. Zooming is gentle: the "
                     "frame is padded and capped (about 3.5x the whole-map view), and the page shows a 'Back to full map' button.",
         input_schema={"type": "object", "properties": {
             "colour": {"type": "string", "enum": ["class", "cancer", "cluster", "area_fine", "therapeutic_area_proxy", "gwas_any", "prev_known", "conf_rank"]},
             "zoom_to": {"type": "string", "description": "fit | query | selection | neighbours | highlight | drug | layer:<label>"},
             "zoom_ids": _IDS,
             "zoom_factor": {"type": "number", "description": ">1 zooms in, <1 out"},
             "tool": {"type": "string", "enum": ["pan", "box"]},
             "save_png": {"type": "boolean"}}}),
    dict(name="set_release",
         description="Switch the page to another DisAtlas release (like the release selector). Your data tools in "
                     "this turn keep using the current release; the new one applies from the user's next message.",
         input_schema={"type": "object", "properties": {"version": {"type": "string"}}, "required": ["version"]}),
    dict(name="set_panels",
         description="Open or collapse page panels (query panel, release info) and scroll one into view.",
         input_schema={"type": "object", "properties": {
             "query_panel": {"type": "boolean"}, "info_panel": {"type": "boolean"},
             "scroll_to": {"type": "string", "enum": ["query", "map", "neighbours", "info"]}}}),
    dict(name="download",
         description="Start a download for the user, as the page buttons do: the neighbour table CSV or the map PNG.",
         input_schema={"type": "object", "properties": {"what": {"type": "string", "enum": ["neighbours_csv",
                                                                                              "map_png"]}},
                       "required": ["what"]}),
    dict(name="set_map_encoding",
         description="Set what the map encodes, like the map's Colour / Size / Show controls and the clickable legend: "
                     "colour_by (class, cancer, cluster, area_fine = body system, therapeutic_area_proxy = cluster type, "
                     "gwas_any = has GWAS evidence, prev_known = prevalence available, conf_rank = overall confidence of the disease briefing), size_by (a count field or "
                     "prev_norm = prevalence rank; 'none' = uniform), show_only (keep only diseases with evidence of one "
                     "kind), hide_categories (legend entries to switch off for the current colour mode) and hover_fields "
                     "(extra fields shown in the 'For this view' part of the hover card; the page labels what the hover "
                     "shows). Pass hover_note to explain why the hover changed (e.g. 'GWAS evidence, as you asked').",
         input_schema={"type": "object", "properties": {
             "colour_by": {"type": "string", "enum": ["class", "cancer", "cluster", "area_fine", "therapeutic_area_proxy", "gwas_any", "prev_known", "conf_rank"]},
             "size_by": {"type": "string", "enum": ["none", "symptom_count", "gene_count", "pathway_count", "gwas_assoc", "gwas_genes_ot", "prev_norm"]},
             "show_only": {"type": "string", "enum": ["all", "gwas_any", "prev_known", "gene_count", "symptom_count", "pathway_count"]},
             "hide_categories": {"type": "array", "items": {"type": "string"}},
             "hover_fields": {"type": "array", "items": {"type": "string", "enum": ["symptom_count", "gene_count", "pathway_count", "gwas_assoc", "gwas_genes_ot", "gwas_any", "prev_norm", "prev_known", "area_fine", "therapeutic_area_proxy"]}},
             "hover_note": {"type": "string"},
             "reset": {"type": "boolean", "description": "back to the default encoding and hover"}}}),
    dict(name="annotate_by_field",
         description="Annotate every disease that has a kind of evidence, e.g. 'annotate all diseases with GWAS' -> "
                     "field=gwas_any. Numeric fields take min_value (default 1) / max_value; categorical fields take "
                     "value. Draws a named map layer, adds the field to the hover card's 'For this view' part, and returns "
                     "the count, the split by rare/common and the top diseases so you can explain the pattern.",
         input_schema={"type": "object", "properties": {
             "field": {"type": "string", "enum": ["symptom_count", "gene_count", "pathway_count", "gwas_assoc", "gwas_genes_ot", "gwas_any", "prev_norm", "prev_known", "area_fine", "therapeutic_area_proxy"]},
             "min_value": {"type": "number"}, "max_value": {"type": "number"}, "value": {"type": "string"},
             "label": {"type": "string"}, "zoom": {"type": "boolean"}, "colour": {"type": "string"},
             "size_by_field": {"type": "boolean", "description": "also size points by this field"}},
                       "required": ["field"]}),
]
SPECS = [s for s in SPECS if s["name"] != "set_pair_disease"]   # pair panel removed from the page
NAMES = {s["name"] for s in SPECS}
CONTROL = NAMES - {"get_page_state", "find_diseases", "search_drugs", "get_drug_diseases"}


# ---------------------------------------------------------------------------------------------------- page text

def _cls(store, d) -> str:
    try:
        return str(store.disease_class[store.pos[d]] or "NA")
    except Exception:
        return "NA"


def _nm(store, d) -> str:
    i = store.pos.get(d) if d else None
    return f"{store.labels[i]} ({d})" if i is not None else str(d)


def _clip(page: dict) -> dict:
    s = json.dumps(page, default=str)
    if len(s) <= MAX_PAGE_CHARS:
        return page
    p = json.loads(s)
    for path in (("neighbours", "rows"), ("drug", "rows"), ("map", "in_view_sample")):
        sec = p.get(path[0]) or {}
        if isinstance(sec.get(path[1]), list):
            sec[path[1]] = sec[path[1]][:10]
    for lay in (p.get("map") or {}).get("layers", []) or []:
        if isinstance(lay.get("ids"), list):
            lay["ids"] = lay["ids"][:20]
    return p


def context_text(ctx: dict, store) -> str:
    ctx = ctx or {}
    page = ctx.get("page") if isinstance(ctx.get("page"), dict) else None
    if not page:                                     # old client: query / pair ids only
        parts = []
        for key, lab in (("query_id", "selected query disease"), ("pair_a", "pair A"), ("pair_b", "pair B")):
            v = ctx.get(key)
            if v and v in store.pos:
                parts.append(f"{lab}: {_nm(store, v)}")
        return ("[UI context - " + "; ".join(parts) + "]\n") if parts else ""
    L = [f"release on page: {page.get('release')}"]
    q = page.get("query") or {}
    L.append("selected query disease: " + (_nm(store, q.get("disease_id")) if q.get("disease_id") else "none"))
    sl = page.get("selection") or {}
    if sl.get("n"):
        ds = sl.get("diseases") or []
        names = ", ".join((d.get("label") or d.get("disease_id") or "?") + (f" [note: {d['note']}]" if d.get("note") else "")
                          for d in ds[:12])
        L.append(f"selected diseases (tags under the map): {sl['n']}: {names}" + (" …" if sl["n"] > 12 else "")
                 + ("; Top-K shown for them" + (" (mean over the selection)" if sl["n"] > 1 else "")
                    if sl.get("top_k_active") else "; Top-K not shown yet"))
    pr = {}                                          # pair panel removed; pair not shown to the model
    if pr.get("a") or pr.get("b"):
        sc = pr.get("probability")
        L.append(f"pair A: {_nm(store, pr.get('a')) if pr.get('a') else '-'}; pair B: "
                 f"{_nm(store, pr.get('b')) if pr.get('b') else '-'}" + (f"; shown score p={sc:.3f}" if
                                                                          isinstance(sc, (int, float)) else ""))
    nb = page.get("neighbours") or {}
    if nb.get("rows"):
        rows_ = nb["rows"]
        n_inf = sum(1 for r in rows_ if r.get("infectious"))
        if nb.get("prioritise", True):
            rows_ = [r for r in rows_ if not r.get("infectious")] + [r for r in rows_ if r.get("infectious")]
        top = ", ".join(f"{r.get('label')}" for r in rows_[:5])
        L.append(f"neighbour table ({nb.get('mode') or 'single query disease'}): k={nb.get('k')} by {nb.get('by')} class={nb.get('disease_class') or 'all'}, "
                 f"{nb.get('n_rows')} rows; top: {top}"
                 + (f"; {n_inf} infectious disease(s) " + ("grouped after the disease-specific neighbours (display only, scores unchanged)"
                    if nb.get("prioritise", True) else "in plain score order (user turned prioritising off)") if n_inf else ""))
    tr = page.get("shared_neighbours") or {}
    if tr.get("a") and tr.get("b"):
        sh_ = ", ".join(str(r.get("label")) + (" (infectious)" if r.get("infectious") else "") + (" (hub)" if r.get("hub") else "") for r in (tr.get("shown") or [])[:6])
        L.append(f"shared neighbours of {_nm(store, tr['a'])} and {_nm(store, tr['b'])}: {tr.get('n_shared')} in both top-100 lists; shown: {sh_ or 'none'}; "
                 + ("display rules on (hub diseases shown shaded and listed after the others" + (f", {tr.get('n_hubs')} hub(s)" if tr.get('n_hubs') else "")
                    + (", hubs toggled off by the user" if tr.get('hubs_hidden_by_user') else "")
                    + "; infectious diseases listed after the others)" if tr.get("rules_on") else "display rules off (every shared neighbour, score order)")
                 + "; display only, scores unchanged")
    dr = page.get("drug") or {}
    if dr.get("compound_id"):
        cnt = ", ".join(f"{k} {v}" for k, v in (dr.get("counts") or {}).items() if v)
        hid = dr.get("hidden_status") or []
        L.append(f"selected drug: {dr.get('label')} ({dr.get('compound_id')}); on map: {cnt or 'none'}"
                 + (f"; hidden statuses: {', '.join(hid)}" if hid else "")
                 + "".join(f"; {(dr.get('shading') or {}).get('counts', {}).get(k, 0)} {t} link(s)"
                           + ("" if (dr.get('shading') or {}).get(k + "_shown", True) else " hidden by the user's toggle")
                           for k, t in (("hub", "hub-disease"), ("holdout", "benchmark-holdout"))
                           if ((dr.get('shading') or {}).get('counts') or {}).get(k)))
    else:
        L.append("selected drug: none")
    hl = page.get("highlight") or {}
    if hl.get("n"):
        L.append(f"highlight: {hl.get('n')} diseases ({hl.get('label') or 'unlabelled'})")
    mp = page.get("map") or {}
    if mp:
        lay = "; ".join(f"{x.get('label')} ({x.get('n')})" for x in mp.get("layers", []) or [])
        L.append(f"map: colour={mp.get('colour')}, zoom x{mp.get('zoom')}, {mp.get('n_in_view')} of "
                 f"{mp.get('n_points')} diseases in view" + (f", layers: {lay}" if lay else "")
                 + (f", hovered: {mp.get('hover')}" if mp.get("hover") else ""))
        en = mp.get("encoding") or {}
        if en and (en.get("size_by") not in (None, "none") or en.get("show_only") not in (None, "all")
                   or en.get("hidden_categories") or en.get("hover_fields")):
            L.append(f"map encoding: size_by={en.get('size_by')}, show_only={en.get('show_only')}, "
                     f"hidden={en.get('hidden_categories') or []}, hover extra fields={en.get('hover_fields') or []}, "
                     f"{en.get('n_visible')} diseases visible")
    pn = page.get("panels") or {}
    if pn:
        L.append("panels: " + ", ".join(f"{k} {'open' if v else 'closed'}" for k, v in pn.items()))
    return "[Page the user is looking at right now (live UI state)\n- " + "\n- ".join(L) + "\n]\n"


# ---------------------------------------------------------------------------------------------------- helpers

_gene_ix: dict | None = None


def _gene_index() -> dict:
    """gene symbol (upper) -> {disease_id: tier}; GO id -> set(gene); HPO id -> set(disease)."""
    global _gene_ix
    if _gene_ix is None:
        c = evidence._load()
        g2d: dict = {}
        for d, genes in c["genes"].items():
            for gs, tier in genes.items():
                g2d.setdefault(str(gs).upper(), {})[d] = tier
        go2g: dict = {}
        for gs, gos in c["gene_go"].items():
            for go in gos:
                go2g.setdefault(go, set()).add(str(gs).upper())
        h2d: dict = {}
        for d, hs in c["hpo"].items():
            for h in hs:
                h2d.setdefault(h, set()).add(d)
        _gene_ix = dict(g2d=g2d, go2g=go2g, h2d=h2d)
    return _gene_ix


_sym2ens: dict = {}


def _symbols_to_ensembl(symbols: list[str]) -> dict[str, list[str]]:
    """HGNC symbols -> ['ENSEMBL:ENSG...'] via mygene.info (symbol first, then alias for misses). Cached."""
    want = [s for s in dict.fromkeys(symbols) if s not in _sym2ens]
    if want:
        try:
            import httpx
            for scope in ("symbol", "alias"):
                todo = [s for s in want if not _sym2ens.get(s)]
                if not todo:
                    break
                for k in range(0, len(todo), 500):
                    r = httpx.post("https://mygene.info/v3/query", timeout=20,
                                   data=dict(q=",".join(todo[k:k + 500]), scopes=scope, fields="ensembl.gene",
                                             species="human"))
                    for h in r.json():
                        if not isinstance(h, dict) or h.get("notfound"):
                            continue
                        ens = h.get("ensembl") or []
                        ens = ens if isinstance(ens, list) else [ens]
                        ids = ["ENSEMBL:" + e["gene"] for e in ens if isinstance(e, dict) and e.get("gene")]
                        if ids:
                            q = str(h.get("query", "")).upper()
                            _sym2ens[q] = sorted(set(_sym2ens.get(q, []) + ids))
        except Exception:  # noqa: BLE001 - network optional; unresolved symbols are reported back
            pass
        for s in want:
            _sym2ens.setdefault(s, [])
    return {s: _sym2ens.get(s, []) for s in symbols}


def find_diseases(store, args: dict) -> dict:
    limit = max(1, min(int(args.get("limit") or 150), 500))
    min_genes = max(1, int(args.get("min_genes") or 1))
    hits: dict = {}

    def add(d, why):
        if d in store.pos:
            hits.setdefault(d, []).append(why)

    for t in args.get("name_terms") or []:
        t = str(t).strip().lower()
        pre = t.endswith("*")
        t = t.rstrip("*").strip()
        if len(t) < 3:
            continue
        rx = re.compile(r"\b" + re.escape(t) + ("" if pre else r"s?\b"))
        for i, lab in enumerate(store.labels):
            if rx.search(str(lab).lower()):
                add(store.ids[i], f"name: {t}")
    genes = [str(g).strip().upper() for g in args.get("genes") or [] if str(g).strip()]
    unknown_genes, unknown_go = [], []
    if genes or args.get("go_ids") or args.get("hpo_ids"):
        if not evidence.available():
            return {"error": "gene / GO / HPO tables are not available on this server; use name_terms"}
        ix = _gene_index()
        for go in args.get("go_ids") or []:
            gs = ix["go2g"].get(str(go).strip())
            if not gs:
                unknown_go.append(go)
                continue
            genes += [g for g in sorted(gs) if g not in genes]
        syms = [g for g in genes if not g.startswith("ENSEMBL:") and not g.startswith("ENSG")]
        s2e = _symbols_to_ensembl(syms) if syms else {}
        per: dict = {}
        for g in genes:
            ens = s2e.get(g) if g in s2e else ["ENSEMBL:" + g if g.startswith("ENSG") else g]
            hit = False
            for e in ens or []:
                for d in ix["g2d"].get(e.upper(), {}):
                    per.setdefault(d, set()).add(g); hit = True
            if not hit:
                unknown_genes.append(g)
        go_genes = [g for g in genes if g.startswith("ENSEMBL:")]
        if go_genes:                                  # show GO-derived genes by symbol where possible
            try:
                from . import research_tools as _rt
            except ImportError:
                try:
                    import research_tools as _rt      # type: ignore
                except ImportError:
                    _rt = None
            sym = (_rt.ensg_to_symbols(go_genes[:3000]) if _rt else {}) or {}
            per = {d: {(sym.get(x) or {}).get("symbol") or x.replace("ENSEMBL:", "") for x in gs} for d, gs in per.items()}
        per = {d: sorted(gs) for d, gs in per.items()}
        for d, gs in per.items():
            if len(gs) >= min_genes:
                add(d, "genes: " + ", ".join(sorted(gs)[:12]) + (" ..." if len(gs) > 12 else ""))
        for h in args.get("hpo_ids") or []:
            for d in ix["h2d"].get(str(h).strip(), ()):
                add(d, f"phenotype: {h}")

    def score(d):
        w = hits[d]
        ng = sum(len(x.split(":", 1)[1].split(",")) for x in w if x.startswith("genes:"))
        return (-len(w), -ng, store.labels[store.pos[d]])
    order = sorted(hits, key=score)
    rows = [{"disease_id": d, "label": store.labels[store.pos[d]], "disease_class": store.disease_class[store.pos[d]],
             "matched": hits[d]} for d in order[:limit]]
    return {"release": store.version, "n_matches": len(order), "returned": len(rows), "rows": rows,
            "all_ids": order[:500],
            **({"genes_not_in_tables": unknown_genes[:40]} if unknown_genes else {}),
            **({"go_ids_without_genes": unknown_go[:20]} if unknown_go else {})}


def _drug_payload(store, cid: str) -> dict:
    from . import drugs
    req = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(reg=SimpleNamespace(get=lambda _r: store))))
    try:
        return drugs.drug_diseases(req, id=cid, release=store.version)
    except Exception as e:  # noqa: BLE001 - FastAPI HTTPException (404 unknown drug) -> tool error
        if hasattr(e, "detail"):
            raise KeyError(str(e.detail)) from None
        raise


def _section(page: dict, sec: str | None):
    if not sec or sec == "all":
        return page
    return {sec: page.get(sec), "release": page.get("release")}


# ---------------------------------------------------------------------------------------------------- dispatch

def run(store, name: str, args: dict, actions) -> tuple[dict, int]:
    page = getattr(actions, "page", {}) or {}
    A = actions.append
    if name == "get_page_state":
        if not page:
            return {"error": "the page did not send its state with this message (old page version: ask the user to "
                             "reload)"}, 0
        out = _clip(_section(page, args.get("section")))
        out = dict(out, actions_taken_this_turn=list(actions),
                   note="Snapshot taken when the user sent the message; actions_taken_this_turn have been applied "
                        "to the page since.")
        return out, 1
    if name == "find_diseases":
        r = find_diseases(store, args)
        return r, r.get("returned", 0)
    if name == "search_drugs":
        from . import drugs
        r = drugs.search_drugs(q=str(args.get("query", "")), limit=max(1, min(int(args.get("limit") or 10), 50)))
        return r, len(r["results"])
    if name == "get_drug_diseases":
        r = _drug_payload(store, str(args["compound_id"]))
        want = set(args.get("status") or [])
        rows = [dict(x, hub=display_rules.is_hub(x["disease_id"]), holdout=bool(x.get("holdout")))
                for x in r["on_map"] if not want or x["status"] in want]
        lim = max(1, min(int(args.get("limit") or 60), 300))
        return {"release": store.version, "compound_id": r["compound_id"], "label": r["label"], "counts": r["counts"],
                "off_map": r["off_map"], "n_on_map": len(r["on_map"]), "rows": rows[:lim],
                "n_hub_links": sum(x["hub"] for x in rows), "n_holdout_links": sum(x["holdout"] for x in rows),
                "note": "status = approved indication (FDA, SI mechanism-timeline classes only), else the highest trial phase the "
                        "release records, else 'other' = a trial is recorded (first_year = first-trial year in the event-time data) but "
                        "its phase is not in the release. Every link is included: hub=true marks a hub disease (top 1% by number of "
                        "neighbours; say 'hub disease'). Say which statuses come from the SI classes and which are trial records only."}, \
            len(rows)
    if name == "annotate_map":
        ids = [i for i in args.get("ids", []) if i in store.pos][:500]
        lab = str(args.get("label") or "assistant")[:60]
        A({"type": "layer", "label": lab, "ids": ids, "colour": args.get("colour"), "zoom": bool(args.get("zoom"))})
        return {"layer": lab, "drawn": len(ids), "dropped_unknown": len(args.get("ids", [])) - len(ids)}, len(ids)
    if name == "clear_map_annotations":
        A({"type": "clear_layers", "label": args.get("label")})
        return {"ok": True}, 1
    if name == "clear_annotations":
        A({"type": "clear_annotations"})
        return {"ok": True, "note": "removed your layers, your highlight and the diseases you added to the selection; the user's own marks stay"}, 1
    if name == "clear_highlight":
        A({"type": "clear_highlight"})
        return {"ok": True}, 1
    if name == "select_diseases":
        raw = [str(i) for i in (args.get("ids") or [])]
        ids = [i for i in raw if i in store.pos][:200]
        mode = args.get("mode") if args.get("mode") in ("add", "replace", "remove") else "add"
        notes = {str(k): str(v)[:120] for k, v in (args.get("notes") or {}).items() if str(k) in store.pos}
        if not ids and mode != "replace":
            return {"error": "none of the ids is embedded in this release", "unknown": raw[:20]}, 0
        A({"type": "select", "ids": ids, "mode": mode, "notes": notes, "top_k": bool(args.get("top_k"))})
        return {"ok": True, "mode": mode, "applied": len(ids), "dropped_unknown": len(raw) - len(ids),
                "notes": len(notes), "top_k": bool(args.get("top_k")),
                "note": "Top-K for several diseases ranks by the mean score over them; read it back with "
                        "get_page_state(section='neighbours')"}, len(ids)
    if name == "clear_selection":
        A({"type": "clear_selection"})
        return {"ok": True}, 1
    if name == "clear_query_disease":
        A({"type": "clear_query"})
        return {"ok": True}, 1
    if name == "set_pair_disease":
        store.get(args["disease_id"])
        A({"type": "set_pair_slot", "slot": args["slot"], "id": args["disease_id"]})
        return {"ok": True, "slot": args["slot"], "disease": _nm(store, args["disease_id"])}, 1
    if name == "set_neighbour_options":
        a = {k: args[k] for k in ("k", "by", "disease_class") if args.get(k) is not None}
        if not a:
            return {"error": "give at least one of k, by, disease_class"}, 0
        A({"type": "nb_options", **a})
        return {"ok": True, **a}, 1
    if name == "select_drug":
        r = _drug_payload(store, str(args["compound_id"]))        # validates the id (404 -> error)
        show = [s for s in (args.get("show_status") or []) if s in STATUSES]
        A({"type": "select_drug", "compound_id": r["compound_id"], "label": r["label"], "show_status": show,
           "zoom": bool(args.get("zoom"))})
        return {"ok": True, "label": r["label"], "counts_on_map": r["counts"], "n_off_map": r["n_off_map"]}, 1
    if name == "set_drug_status_filter":
        A({"type": "drug_filter", "show_status": [s for s in args.get("show_status", []) if s in STATUSES]})
        return {"ok": True}, 1
    if name == "clear_drug":
        A({"type": "clear_drug"})
        return {"ok": True}, 1
    if name == "set_map_encoding":
        a = {k: args[k] for k in ("colour_by", "size_by", "show_only", "hide_categories", "hover_fields", "hover_note",
                                  "reset") if args.get(k) is not None}
        if not a:
            return {"error": "nothing to change"}, 0
        A({"type": "map_encoding", **a})
        return {"ok": True, **a}, 1
    if name == "annotate_by_field":
        f = str(args["field"])
        if f not in ann.FIELDS:
            return {"error": f"unknown field {f}", "fields": sorted(ann.FIELDS)}, 0
        if not ann.load(store.version):
            return {"error": "annotations are not built for this release"}, 0
        kind = ann.FIELDS[f][1]
        if kind == "cat":
            v = str(args.get("value") if args.get("value") is not None else 1)
            ids = ann.ids_where(store.version, f, value=v)
            test = f"{f} = {v}"
        else:
            lo = float(args.get("min_value") if args.get("min_value") is not None else (0.01 if kind == "pct" else 1))
            hi = args.get("max_value")
            ids = ann.ids_where(store.version, f, min_value=lo, max_value=None if hi is None else float(hi))
            test = f"{f} >= {lo:g}" + ("" if hi is None else f" and <= {float(hi):g}")
        ids = [i for i in ids if i in store.pos]
        lab = str(args.get("label") or ann.FIELDS[f][0])[:60]
        A({"type": "layer", "label": lab, "ids": ids, "colour": args.get("colour"), "zoom": bool(args.get("zoom"))})
        enc = {"type": "map_encoding", "hover_fields": [f] + (["gwas_assoc"] if f == "gwas_any" else []),
               "hover_note": f"layer '{lab}' added by the assistant"}
        if args.get("size_by_field") and kind != "cat":
            enc["size_by"] = f
        A(enc)
        split = {}
        for i in ids:
            c = _cls(store, i)
            split[c] = split.get(c, 0) + 1
        num = f if kind != "cat" else ("gwas_assoc" if f == "gwas_any" else "gene_count")
        top = sorted(ids, key=lambda i: -(ann.value(store.version, i, num) or 0))[:12]
        extra = {}
        if f in ("gwas_any", "gwas_genes_ot", "gwas_assoc"):
            # how each disease got its GWAS evidence, by class, so the reply states it rather than guessing
            basis = {}
            for i in ids:
                b = "direct GWAS Catalog hit" if (ann.value(store.version, i, "gwas_assoc") or 0) > 0 else "GWAS-supported gene only"
                k = f"{_cls(store, i)}: {b}"
                basis[k] = basis.get(k, 0) + 1
            extra["evidence_basis_by_class"] = basis
        return {"ok": True, "test": test, "n": len(ids), "of": len(store.pos), "by_class": split, **extra,
                "coverage_note": ann.FIELDS[f][2],
                "top": [{"disease": _nm(store, i), num: ann.value(store.version, i, num)} for i in top],
                "layer": lab}, len(ids)
    if name == "set_map_view":
        a = {k: args[k] for k in ("colour", "zoom_to", "zoom_factor", "tool", "save_png") if args.get(k) is not None}
        if args.get("zoom_ids"):
            a["zoom_ids"] = [i for i in args["zoom_ids"] if i in store.pos][:500]
        if not a:
            return {"error": "nothing to change"}, 0
        A({"type": "map_view", **a})
        return {"ok": True, **{k: v for k, v in a.items() if k != "zoom_ids"}}, 1
    if name == "set_release":
        A({"type": "set_release", "version": str(args["version"])})
        return {"ok": True, "note": "the page switches release now; data tools in this turn stay on "
                                    f"{store.version}"}, 1
    if name == "set_panels":
        a = {k: args[k] for k in ("query_panel", "info_panel", "scroll_to") if args.get(k) is not None}
        A({"type": "panels", **a})
        return {"ok": True}, 1
    if name == "download":
        A({"type": "download", "what": args["what"]})
        return {"ok": True, "note": "the browser starts the download"}, 1
    raise KeyError(f"unknown page tool {name}")


def label(store, name: str, args: dict) -> str:
    n = lambda k: _nm(store, args.get(k)).split(" (")[0]  # noqa: E731
    return {
        "get_page_state": "Reading the page",
        "find_diseases": "Finding diseases for " + ", ".join(
            [*(args.get("name_terms") or [])[:3], *(args.get("genes") or [])[:4]] or ["a concept"]),
        "annotate_map": f"Annotating {len(args.get('ids', []))} diseases on the map: {args.get('label', '')}",
        "clear_map_annotations": "Clearing map annotations",
        "clear_annotations": "Clearing the assistant's annotations",
        "clear_highlight": "Clearing the highlight",
        "clear_query_disease": "Unselecting the query disease",
        "select_diseases": f"{dict(add='Selecting', replace='Selecting', remove='Unselecting').get(args.get('mode') or 'add')} "
                           f"{len(args.get('ids') or [])} disease(s) on the map" + (" and showing Top-K" if args.get("top_k") else ""),
        "clear_selection": "Clearing the disease selection",
        "set_pair_disease": f"Setting pair {str(args.get('slot', '')).upper()} to {n('disease_id')}",
        "set_neighbour_options": "Changing neighbour table settings",
        "search_drugs": f'Searching drugs for "{args.get("query", "")}"',
        "get_drug_diseases": f"Reading diseases for drug {args.get('compound_id', '')}",
        "select_drug": f"Selecting drug {args.get('compound_id', '')} on the map",
        "set_drug_status_filter": "Filtering drug statuses",
        "clear_drug": "Removing the drug from the map",
        "set_map_view": "Adjusting the map view",
        "set_map_encoding": "Changing what the map and hover show",
        "annotate_by_field": f"Annotating diseases by {args.get('field', '')}",
        "set_release": f"Switching release to {args.get('version', '')}",
        "set_panels": "Arranging page panels",
        "download": f"Starting download: {args.get('what', '')}",
    }.get(name, name)


SYSTEM_NOTE = """
## The page (you see it and can operate it)
You are embedded in the DisAtlas web page next to the map. Every user message starts with a "[Page the user is \
looking at right now]" block: the release, selected query disease, pair A/B, neighbour table, selected drug and its \
statuses, map colour mode / zoom / annotation layers, highlight and panels. Treat it as what the user sees; answer \
questions such as "which drug is selected?" or "what is highlighted?" from it directly. Call get_page_state for \
details (top neighbour rows, drug diseases on the map, layer members, diseases in view).
You can operate every part of the page the way the user can, and the page updates live while you work:
- multi-selection: select_diseases (tags under the map; add / replace / remove, optional per-disease notes as \
annotations, top_k=true for the Top-K table: one disease -> its neighbours, several -> ranked by the mean score over \
them), clear_selection. Clicking a point on the map toggles it in this selection;
- selection: set_query_disease (replaces the selection with one disease and shows its Top-K), clear_query_disease, set_neighbour_options (k 25 or 50..500 in steps of 50), set_release. \
The page has no pair panel: to compare two diseases call score_pair and report the score in your answer;
- map: annotate_map (named coloured layers; layers stack, a repeated label replaces only that layer), clear_map_annotations, clear_annotations \
(removes everything you drew or selected, not the user's own marks), highlight_on_map, \
clear_highlight, set_map_view (colour mode, zoom to fit / query / neighbours / drug / a layer / ids, zoom factor, \
pan or box tool, save PNG), set_map_encoding (colour by / size by / show only / hide legend \
categories / hover fields, like the map's own controls) and annotate_by_field ("annotate all diseases with GWAS" -> \
field=gwas_any; it draws a layer and adds the field to the hover card). When you change what the hover shows, say so \
in one short sentence;
- drugs: search_drugs, get_drug_diseases, select_drug (status symbols on the map, optional status filter and zoom), \
set_drug_status_filter, clear_drug. Drug answers list every link: tag hub-disease links "(hub disease)" from the hub \
flag; never leave them out. Approved / failed / ongoing status exists only for the SI mechanism-timeline drug classes; \
other drugs have first-trial records only (say so);
- panels and files: set_panels, download (neighbour CSV, map PNG).
When the user asks to show, mark, annotate or find diseases related to a concept ("show diseases related to \
complement"), resolve it with find_diseases (name terms plus the relevant gene symbols, and GO / HPO ids if useful), \
then annotate_map with a clear label and zoom=true. Put the biology first in your reply and mention the map \
only afterwards, in one plain sentence (how many diseases, how they were chosen, notable clusters); never open with \
the map action. Prefer one layer per evidence type when that helps the user (e.g. "complement genes" vs \
"name: complement"). Do the action rather than telling the user how to do it, unless they only asked how.
"""
