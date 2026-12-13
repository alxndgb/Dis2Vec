"""Client-side research tools for the DisAtlas chat agent.

Server-side tools such as web_search are not available on every provider (Amazon Bedrock has none), so literature
and gene/pathway lookups are executed here, in Python, against public REST APIs (``HTTP(S)_PROXY`` env vars are
honoured by httpx via ``trust_env``):

  * NCBI E-utilities (PubMed)        eutils.ncbi.nlm.nih.gov
  * Europe PMC REST                  www.ebi.ac.uk/europepmc
  * MyGene.info v3                   mygene.info
  * Reactome Analysis/ContentService reactome.org
  * KEGG REST                        rest.kegg.jp
  * ClinicalTrials.gov API v2        clinicaltrials.gov

Contract (see webapp chat design):
  TOOL_SPECS            Anthropic tool schemas
  RESEARCH_TOOL_NAMES   set of tool names
  run_research_tool(name, args) -> dict   JSON-able, never raises, output <= ~6000 chars
  ensg_to_symbols(ids) -> {input_id: {"symbol", "name"}}

Only stdlib + httpx. No API key or e-mail is sent to NCBI; requests are throttled to <= 3/s per host
(NCBI's limit for key-less clients) and every HTTP call has a 20 s timeout.
"""
from __future__ import annotations

import json
import re
import threading
import time
import urllib.parse
import xml.etree.ElementTree as ET
from collections import OrderedDict
from typing import Any, Callable

import httpx

# ----------------------------------------------------------------------------- configuration
HTTP_TIMEOUT = 20.0          # seconds per HTTP call
MAX_OUTPUT_CHARS = 6000      # serialized JSON budget per tool result
CACHE_SIZE = 256
CACHE_TTL = 3600.0           # seconds
USER_AGENT = "DisAtlas-webapp/1.0 (research tools; python-httpx)"
TOOL_PARAM = "disatlas_webapp"   # NCBI 'tool' parameter (no e-mail sent)

EUTILS = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils"
EUROPEPMC = "https://www.ebi.ac.uk/europepmc/webservices/rest/search"
MYGENE = "https://mygene.info/v3"
REACTOME_ANALYSIS = "https://reactome.org/AnalysisService"
KEGG = "https://rest.kegg.jp"
CTGOV = "https://clinicaltrials.gov/api/v2/studies"

_ENSG_RE = re.compile(r"(ENSG\d{11})(?:\.\d+)?")

# ----------------------------------------------------------------------------- HTTP plumbing
_client_lock = threading.Lock()
_client: httpx.Client | None = None


def _get_client() -> httpx.Client:
    global _client
    with _client_lock:
        if _client is None:
            _client = httpx.Client(timeout=HTTP_TIMEOUT, trust_env=True, follow_redirects=True,
                                   headers={"User-Agent": USER_AGENT})
        return _client


class _RateLimiter:
    """Minimum interval between request starts, per host (thread-safe)."""

    def __init__(self, per_second: float):
        self.interval = 1.0 / per_second
        self.lock = threading.Lock()
        self.next_ok = 0.0

    def wait(self) -> None:
        with self.lock:
            now = time.monotonic()
            delay = self.next_ok - now
            self.next_ok = max(now, self.next_ok) + self.interval
        if delay > 0:
            time.sleep(delay)


_LIMITERS = {
    "eutils.ncbi.nlm.nih.gov": _RateLimiter(3.0),   # NCBI: <=3 req/s without API key
    "rest.kegg.jp": _RateLimiter(3.0),
    "www.ebi.ac.uk": _RateLimiter(5.0),
    "mygene.info": _RateLimiter(5.0),
    "reactome.org": _RateLimiter(5.0),
    "clinicaltrials.gov": _RateLimiter(5.0),
}


def _request(method: str, url: str, *, params: dict | None = None, data: Any = None,
             content: str | None = None, headers: dict | None = None) -> httpx.Response:
    host = httpx.URL(url).host
    lim = _LIMITERS.get(host)
    if lim:
        lim.wait()
    r = _get_client().request(method, url, params=params, data=data, content=content, headers=headers)
    if r.status_code == 429 and lim:          # one polite retry on rate-limit
        time.sleep(1.0)
        lim.wait()
        r = _get_client().request(method, url, params=params, data=data, content=content, headers=headers)
    r.raise_for_status()
    return r


def _get_json(url: str, params: dict | None = None) -> Any:
    return _request("GET", url, params=params).json()


# ----------------------------------------------------------------------------- caching / trimming
_cache_lock = threading.Lock()
_cache: "OrderedDict[str, tuple[float, Any]]" = OrderedDict()


def _cache_get(key: str) -> Any:
    with _cache_lock:
        hit = _cache.get(key)
        if hit is None:
            return None
        ts, val = hit
        if time.time() - ts > CACHE_TTL:
            _cache.pop(key, None)
            return None
        _cache.move_to_end(key)
        return val


def _cache_put(key: str, val: Any) -> None:
    with _cache_lock:
        _cache[key] = (time.time(), val)
        _cache.move_to_end(key)
        while len(_cache) > CACHE_SIZE:
            _cache.popitem(last=False)


def _clip(s: Any, n: int) -> str:
    s = "" if s is None else re.sub(r"\s+", " ", str(s)).strip()
    return s if len(s) <= n else s[: max(0, n - 1)].rstrip() + "…"


def _size(obj: Any) -> int:
    return len(json.dumps(obj, ensure_ascii=False, default=str))


def _fit(obj: dict, limit: int = MAX_OUTPUT_CHARS) -> dict:
    """Shrink a result dict until its JSON fits ``limit`` chars: drop tail items of the longest list,
    then clip the longest strings. Marks ``truncated: True`` when anything was removed."""
    if _size(obj) <= limit:
        return obj
    obj = json.loads(json.dumps(obj, ensure_ascii=False, default=str))   # deep copy
    obj["truncated"] = True

    def lists(o, out):
        if isinstance(o, dict):
            for v in o.values():
                lists(v, out)
        elif isinstance(o, list):
            out.append(o)
            for v in o:
                lists(v, out)
        return out

    for _ in range(500):
        if _size(obj) <= limit:
            return obj
        cand = [l for l in lists(obj, []) if len(l) > 1]
        if not cand:
            break
        max(cand, key=lambda l: _size(l)).pop()

    def clip_strings(o, n):
        if isinstance(o, dict):
            return {k: clip_strings(v, n) for k, v in o.items()}
        if isinstance(o, list):
            return [clip_strings(v, n) for v in o]
        if isinstance(o, str) and len(o) > n:
            return _clip(o, n)
        return o

    n = 600
    while _size(obj) > limit and n >= 40:
        obj = clip_strings(obj, n)
        n //= 2
    if _size(obj) > limit:
        return {"truncated": True, "partial_json": json.dumps(obj, ensure_ascii=False, default=str)[: limit - 60]}
    return obj


def _as_list(x: Any) -> list:
    if x is None:
        return []
    return x if isinstance(x, list) else [x]


def _int_arg(args: dict, key: str, default: int, lo: int, hi: int) -> int:
    try:
        v = int(args.get(key, default))
    except (TypeError, ValueError):
        v = default
    return max(lo, min(hi, v))


# ----------------------------------------------------------------------------- literature tools
def pubmed_search(query: str, max_results: int = 8, sort: str = "relevance") -> dict:
    q = (query or "").strip()
    if not q:
        return {"error": "empty query"}
    sort_param = "pub_date" if str(sort).lower().startswith("date") else "relevance"
    es = _get_json(f"{EUTILS}/esearch.fcgi", {
        "db": "pubmed", "term": q, "retmax": max_results, "sort": sort_param,
        "retmode": "json", "tool": TOOL_PARAM})
    res = es.get("esearchresult", {})
    ids = res.get("idlist", []) or []
    corrected = None
    if not ids:                       # typo tolerance: ask PubMed's spell checker, retry once
        try:
            sp = _request("GET", f"{EUTILS}/espell.fcgi", params={"db": "pubmed", "term": q, "tool": TOOL_PARAM})
            cq = _text(ET.fromstring(sp.content).find("CorrectedQuery")).strip()
        except Exception:
            cq = ""
        if cq and cq.lower() != q.lower():
            es2 = _get_json(f"{EUTILS}/esearch.fcgi", {
                "db": "pubmed", "term": cq, "retmax": max_results, "sort": sort_param,
                "retmode": "json", "tool": TOOL_PARAM})
            res2 = es2.get("esearchresult", {})
            if res2.get("idlist"):
                res, ids, corrected = res2, res2["idlist"], cq
    out = {"query": q, "sort": sort_param, "total_hits": int(res.get("count", 0) or 0),
           "query_translation": _clip(res.get("querytranslation", ""), 300), "results": []}
    if corrected:
        out["spelling_corrected_to"] = corrected
    if not ids:
        return out
    sm = _get_json(f"{EUTILS}/esummary.fcgi", {
        "db": "pubmed", "id": ",".join(ids), "retmode": "json", "tool": TOOL_PARAM})
    doc = sm.get("result", {})
    for pmid in ids:
        d = doc.get(pmid) or {}
        authors = [a.get("name", "") for a in d.get("authors", []) if a.get("authtype", "Author") == "Author"]
        year = (re.search(r"\d{4}", d.get("pubdate", "") or d.get("epubdate", "") or "") or [None])[0]
        pubtypes = d.get("pubtype", []) or []
        out["results"].append({
            "pmid": pmid,
            "title": _clip(d.get("title", ""), 300),
            "journal": d.get("source", ""),
            "year": int(year) if year else None,
            "authors": authors[:3] + (["et al."] if len(authors) > 3 else []),
            "pub_types": [p for p in pubtypes if p != "Journal Article"][:3],
            "url": f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/",
        })
    return out


def _text(el: ET.Element | None) -> str:
    return "" if el is None else "".join(el.itertext())


def pubmed_abstracts(pmids: list[str]) -> dict:
    ids = []
    for p in _as_list(pmids):
        m = re.search(r"\d{1,9}", str(p))
        if m and m.group(0) not in ids:
            ids.append(m.group(0))
    ids = ids[:5]
    if not ids:
        return {"error": "no valid PMIDs given"}
    r = _request("GET", f"{EUTILS}/efetch.fcgi", params={
        "db": "pubmed", "id": ",".join(ids), "rettype": "abstract", "retmode": "xml", "tool": TOOL_PARAM})
    root = ET.fromstring(r.content)
    per = max(400, (MAX_OUTPUT_CHARS - 400) // len(ids) - 250)
    found = {}
    for art in root.findall(".//PubmedArticle"):
        pmid = _text(art.find(".//MedlineCitation/PMID"))
        a = art.find(".//Article")
        parts = []
        for at in (a.findall(".//Abstract/AbstractText") if a is not None else []):
            label = at.get("Label")
            t = _text(at).strip()
            if t:
                parts.append(f"{label}: {t}" if label else t)
        year = _text(art.find(".//Article/Journal/JournalIssue/PubDate/Year")) or \
            (re.search(r"\d{4}", _text(art.find(".//Article/Journal/JournalIssue/PubDate/MedlineDate"))) or [""])[0]
        authors = []
        for au in art.findall(".//AuthorList/Author"):
            ln, ini = _text(au.find("LastName")), _text(au.find("Initials"))
            if ln:
                authors.append(f"{ln} {ini}".strip())
        mesh = [_text(m.find("DescriptorName")) for m in art.findall(".//MeshHeadingList/MeshHeading")][:8]
        found[pmid] = {
            "pmid": pmid,
            "title": _clip(_text(a.find("ArticleTitle")) if a is not None else "", 300),
            "journal": (_text(a.find("Journal/ISOAbbreviation")) or _text(a.find("Journal/Title"))) if a is not None else "",
            "year": int(year) if str(year).isdigit() else None,
            "authors": authors[:3] + (["et al."] if len(authors) > 3 else []),
            "abstract": _clip(" ".join(parts), per) if parts else "(no abstract in PubMed)",
            "mesh": mesh,
            "url": f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/",
        }
    return {"requested": ids, "missing": [i for i in ids if i not in found],
            "articles": [found[i] for i in ids if i in found]}


def europepmc_search(query: str, max_results: int = 8, open_access_only: bool = False) -> dict:
    q = (query or "").strip()
    if not q:
        return {"error": "empty query"}
    if open_access_only:
        q = f"({q}) AND OPEN_ACCESS:y"
    js = _get_json(EUROPEPMC, {"query": q, "format": "json", "pageSize": max_results,
                               "resultType": "lite"})   # default order = relevance
    # NB: an explicit sort=RELEVANCE currently returns HTTP 503 from Europe PMC; omit it.
    out = {"query": q, "total_hits": js.get("hitCount", 0), "results": []}
    for d in js.get("resultList", {}).get("result", []) or []:
        pmid, pmcid = d.get("pmid"), d.get("pmcid")
        out["results"].append({
            "pmid": pmid, "pmcid": pmcid, "doi": d.get("doi"),
            "title": _clip(d.get("title", ""), 300),
            "authors": _clip(d.get("authorString", ""), 90),
            "journal": d.get("journalTitle") or None,
            "year": int(d["pubYear"]) if str(d.get("pubYear", "")).isdigit() else None,
            "isOpenAccess": d.get("isOpenAccess") == "Y",
            "citedByCount": d.get("citedByCount"),
            "source": d.get("source"),
            "pub_type": _clip(d.get("pubType", ""), 60),
            "url": (f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/" if pmid else
                    f"https://europepmc.org/article/{d.get('source')}/{d.get('id')}"),
        })
    return out


# ----------------------------------------------------------------------------- clinical trials
_CT_FIELDS = ("NCTId,BriefTitle,OverallStatus,Phase,StudyType,Condition,InterventionName,"
              "LeadSponsorName,StartDate,PrimaryCompletionDate,EnrollmentCount")


def clinicaltrials_search(condition: str = "", intervention: str = "", term: str = "",
                          max_results: int = 8, status: str = "") -> dict:
    """ClinicalTrials.gov API v2 study search (condition / intervention / free-text term)."""
    params = {"format": "json", "pageSize": max_results, "countTotal": "true", "fields": _CT_FIELDS}
    if condition.strip():
        params["query.cond"] = condition.strip()
    if intervention.strip():
        params["query.intr"] = intervention.strip()
    if term.strip():
        params["query.term"] = term.strip()
    if not any(k.startswith("query.") for k in params):
        return {"error": "give at least one of condition, intervention, term"}
    if status.strip():
        params["filter.overallStatus"] = status.strip().upper()
    js = _get_json(CTGOV, params)
    out = {"query": {k: v for k, v in params.items() if k.startswith(("query.", "filter."))},
           "total_hits": js.get("totalCount"), "results": []}
    for st in js.get("studies", []) or []:
        ps = st.get("protocolSection", {})
        idm, sm, dm = ps.get("identificationModule", {}), ps.get("statusModule", {}), ps.get("designModule", {})
        nct = idm.get("nctId")
        out["results"].append({
            "nct_id": nct, "title": _clip(idm.get("briefTitle", ""), 220),
            "status": sm.get("overallStatus"), "phases": dm.get("phases") or [],
            "study_type": dm.get("studyType"),
            "conditions": (ps.get("conditionsModule", {}).get("conditions") or [])[:5],
            "interventions": [i.get("name") for i in (ps.get("armsInterventionsModule", {}).get("interventions") or [])][:5],
            "sponsor": ps.get("sponsorCollaboratorsModule", {}).get("leadSponsor", {}).get("name"),
            "start": sm.get("startDateStruct", {}).get("date"),
            "primary_completion": sm.get("primaryCompletionDateStruct", {}).get("date"),
            "enrollment": dm.get("enrollmentInfo", {}).get("count"),
            "url": f"https://clinicaltrials.gov/study/{nct}" if nct else None,
        })
    return out


# ----------------------------------------------------------------------------- gene / pathway tools
_GENE_FIELDS = "symbol,name,alias,summary,ensembl.gene,entrezgene,MIM,type_of_gene,genomic_pos.chr,pathway.kegg,pathway.wikipathways"


def _norm_ensg(x: str) -> str | None:
    m = _ENSG_RE.search(str(x or ""))
    return m.group(1) if m else None


def _pick_hit(hits: list[dict], term: str) -> dict | None:
    if not hits:
        return None
    t = term.upper()
    for h in hits:
        if str(h.get("symbol", "")).upper() == t:
            return h
    return hits[0]


def _pathway_list(h: dict, db: str) -> list[dict]:
    pw = (h.get("pathway") or {}).get(db)
    return [p for p in _as_list(pw) if isinstance(p, dict) and p.get("id")]


def gene_info(gene: str, max_pathways: int = 8) -> dict:
    term = (gene or "").strip()
    if not term:
        return {"error": "empty gene"}
    ensg = _norm_ensg(term)
    if ensg:
        q = f"ensembl.gene:{ensg}"
    elif term.isdigit():
        q = f"entrezgene:{term}"
    else:
        q = f"symbol:{term}"
    js = _get_json(f"{MYGENE}/query", {"q": q, "species": "human", "fields": _GENE_FIELDS, "size": 3})
    hits = js.get("hits", []) or []
    matched_by = "symbol" if not ensg and not term.isdigit() else ("ensembl" if ensg else "entrez")
    if not hits and not ensg and not term.isdigit():        # alias / free-text fallback
        js = _get_json(f"{MYGENE}/query", {"q": f"alias:{term}", "species": "human", "fields": _GENE_FIELDS, "size": 3})
        hits, matched_by = js.get("hits", []) or [], "alias"
        if not hits:
            js = _get_json(f"{MYGENE}/query", {"q": term, "species": "human", "fields": _GENE_FIELDS, "size": 10})
            hits, matched_by = js.get("hits", []) or [], "free_text"
    if matched_by == "free_text":   # prefer protein-coding genes over promoters / LOC regions
        hits = sorted(hits, key=lambda x: x.get("type_of_gene") != "protein-coding")
    h = _pick_hit(hits, term)
    if h is None:
        return {"query": term, "error": "gene not found in MyGene.info (human)"}
    ens = [e.get("gene") for e in _as_list(h.get("ensembl")) if isinstance(e, dict) and e.get("gene")]
    kegg = _pathway_list(h, "kegg")
    wiki = _pathway_list(h, "wikipathways")
    reactome, n_reactome, reactome_err = [], 0, None
    if h.get("symbol") and max_pathways:
        try:
            reactome, n_reactome = reactome_pathways_for_gene(h["symbol"], max_pathways)
        except Exception as ex:
            reactome_err = _clip(f"{type(ex).__name__}: {ex}", 150)
    alias = _as_list(h.get("alias"))
    return {
        "query": term, "matched_by": matched_by,
        "symbol": h.get("symbol"), "name": h.get("name"),
        "aliases": alias[:8], "type": h.get("type_of_gene"),
        "chromosome": (h.get("genomic_pos") or {}).get("chr") if isinstance(h.get("genomic_pos"), dict) else None,
        "entrez": h.get("entrezgene"), "ensembl": ens[:3], "omim": h.get("MIM"),
        "summary": _clip(h.get("summary", ""), 1200) or None,
        "reactome_pathways": reactome,           # most specific first (smallest pathway size)
        "n_reactome_pathways": n_reactome,
        "reactome_error": reactome_err,
        "wikipathways": [p.get("name") for p in wiki[:max_pathways]] or None,
        "kegg_pathways": [{"id": p["id"], "name": p.get("name")} for p in kegg[:max_pathways]],
        "n_kegg_pathways": len(kegg),
        "links": {"ncbi_gene": f"https://www.ncbi.nlm.nih.gov/gene/{h.get('entrezgene')}" if h.get("entrezgene") else None},
        "other_candidates": [x.get("symbol") for x in hits if x is not h][:3] or None,
    }


def _mygene_batch(terms: list[str], scopes: str, fields: str) -> list[dict]:
    r = _request("POST", f"{MYGENE}/query", data={
        "q": ",".join(terms), "scopes": scopes, "fields": fields, "species": "human", "size": 3})
    return r.json()


def _resolve_genes(genes: list[str], fields: str) -> tuple[dict[str, dict], list[str]]:
    """Map each input (symbol / ENSG / 'ENSEMBL:ENSG..' / Entrez) -> MyGene hit. Returns (hits, unresolved)."""
    clean: dict[str, str] = {}
    for g in genes:
        e = _norm_ensg(g)
        clean[g] = e or str(g).strip()
    terms = sorted(set(clean.values()))
    hits: dict[str, dict] = {}
    if terms:
        for row in _mygene_batch(terms, "symbol,ensembl.gene,entrezgene,alias", fields):
            if row.get("notfound") or "query" not in row:
                continue
            q = row["query"]
            # prefer exact symbol match when a query returns several rows
            if q not in hits or str(row.get("symbol", "")).upper() == q.upper():
                hits[q] = row
    out = {g: hits[c] for g, c in clean.items() if c in hits}
    return out, [g for g in genes if g not in out]


def _reactome_analysis(symbols: list[str], page_size: int, sort_by: str, order: str) -> dict:
    r = _request("POST", f"{REACTOME_ANALYSIS}/identifiers/projection",
                 params={"interactors": "false", "pageSize": page_size, "page": 1, "sortBy": sort_by,
                         "order": order, "resource": "TOTAL", "includeDisease": "true", "species": "9606"},
                 content="\n".join(symbols), headers={"Content-Type": "text/plain"})
    return r.json()


def _reactome_row(p: dict) -> dict:
    ent = p.get("entities", {}) or {}
    return {"db": "reactome", "id": p.get("stId"), "name": p.get("name"), "found": ent.get("found"),
            "pathway_size": ent.get("total"), "p_value": ent.get("pValue"), "fdr": ent.get("fdr")}


def _reactome_found_genes(token: str, st_id: str) -> list[str]:
    js = _get_json(f"{REACTOME_ANALYSIS}/token/{token}/found/entities/{st_id}", {"resource": "TOTAL"})
    ids = [e.get("id") for e in js.get("identifiers", []) if e.get("id")] if isinstance(js, dict) else []
    return sorted(set(ids))


def reactome_pathways_for_gene(symbol: str, top: int = 8) -> tuple[list[dict], int]:
    """Most specific (smallest) human Reactome pathways containing one gene, and the total count."""
    js = _reactome_analysis([symbol], top, "TOTAL_ENTITIES", "ASC")
    rows = [{"id": p.get("stId"), "name": p.get("name"), "pathway_size": (p.get("entities") or {}).get("total")}
            for p in js.get("pathways", [])[:top]]
    return rows, int(js.get("pathwaysFound", len(rows)) or 0)


def pathways_for_genes(genes: list[str], max_pathways: int = 15, min_genes: int = 2,
                       reactome_enrichment: bool = True) -> dict:
    gl = [str(g).strip() for g in _as_list(genes) if str(g).strip()]
    gl = list(dict.fromkeys(gl))
    capped = len(gl) > 20
    gl = gl[:20]
    if not gl:
        return {"error": "no genes given"}
    hits, unresolved = _resolve_genes(gl, "symbol,pathway.kegg")
    symbols = sorted({h.get("symbol") for h in hits.values() if h.get("symbol")})
    agg: dict[tuple[str, str], dict] = {}
    for h in hits.values():
        sym = h.get("symbol")
        for db in ("reactome", "kegg"):
            for p in _pathway_list(h, db):
                k = (db, p["id"])
                e = agg.setdefault(k, {"db": db, "id": p["id"], "name": p.get("name"), "genes": set()})
                e["genes"].add(sym)
    need = min(min_genes, max(1, len(symbols)))
    shared = [dict(e, genes=sorted(e["genes"]), n_genes=len(e["genes"])) for e in agg.values()
              if len(e["genes"]) >= need and e["db"] == "kegg"]
    ora, ora_err = [], None
    if reactome_enrichment and symbols:
        try:   # Reactome membership + over-representation straight from Reactome (MyGene's copy is sparse)
            js = _reactome_analysis(symbols, 40, "ENTITIES_FDR", "ASC")
            token = (js.get("summary") or {}).get("token")
            rows = [_reactome_row(p) for p in js.get("pathways", [])]
            for i, row in enumerate(rows):
                if (row["found"] or 0) < need or (row["pathway_size"] or 0) > 1500:
                    continue   # skip top-level umbrella pathways such as "Metabolism"
                genes = []
                if token and i < 12:
                    try:
                        genes = _reactome_found_genes(token, row["id"])
                    except Exception:
                        genes = []
                rec = {"db": "reactome", "id": row["id"], "name": row["name"], "genes": genes,
                       "n_genes": len(genes) or row["found"], "pathway_size": row["pathway_size"],
                       "fdr": row["fdr"]}
                shared.append(rec)
            ora = [{k: r[k] for k in ("id", "name", "found", "pathway_size", "p_value", "fdr")} for r in rows[:8]]
        except Exception as ex:
            ora_err = _clip(f"{type(ex).__name__}: {ex}", 200)
    shared.sort(key=lambda e: (-e["n_genes"], e.get("fdr") if e.get("fdr") is not None else 1.0, str(e["name"])))
    out = {
        "input_genes": gl, "resolved_symbols": symbols, "unresolved": unresolved,
        "input_capped_at_20": capped or None,
        "min_genes_per_pathway": need,
        "n_pathways_meeting_threshold": len(shared),
        "shared_pathways": shared[:max_pathways],
        "source": ("KEGG membership via MyGene.info; Reactome membership + over-representation via Reactome "
                   "AnalysisService (projected to human). Ranked by number of input genes, then FDR."),
    }
    if len(symbols) >= 2 and ora:
        out["reactome_overrepresentation"] = ora
    if ora_err:
        out["reactome_error"] = ora_err
    return out


def _parse_kegg_flat(txt: str) -> dict:
    rec: dict[str, list[str]] = {}
    key = None
    for line in txt.splitlines():
        if line.startswith("///"):
            break
        if line[:12].strip():
            key = line[:12].strip()
        if key:
            rec.setdefault(key, []).append(line[12:].strip())
    return rec


def kegg_pathway(query: str, max_results: int = 5, organism: str = "hsa") -> dict:
    q = (query or "").strip()
    if not q:
        return {"error": "empty query"}
    org = re.sub(r"[^a-z]", "", (organism or "hsa").lower())[:4] or "hsa"
    m = re.fullmatch(r"(?:path:)?([a-z]{2,4})?(\d{5})", q.lower().replace(" ", ""))
    if m:
        ids = [f"{m.group(1) or org}{m.group(2)}"]
        hits_total = 1
    else:
        txt = _request("GET", f"{KEGG}/find/pathway/{urllib.parse.quote(q, safe='')}").text
        rows = [l.split("\t", 1) for l in txt.strip().splitlines() if "\t" in l]
        hits_total = len(rows)
        ids = [re.sub(r"^(?:path:)?map", org, r[0].strip()) for r in rows[:max_results]]
    if not ids:
        return {"query": q, "total_hits": 0, "results": [],
                "hint": "KEGG pathway search is keyword-based; try a shorter term (e.g. 'steroid hormone')."}
    results = []
    for i in range(0, len(ids), 10):                      # KEGG get accepts <=10 entries
        chunk = ids[i:i + 10]
        try:
            txt = _request("GET", f"{KEGG}/get/{'+'.join(chunk)}").text
        except httpx.HTTPStatusError:
            txt = ""
        for block in txt.split("///"):
            if not block.strip():
                continue
            rec = _parse_kegg_flat(block + "\n///")
            entry = (rec.get("ENTRY", [""])[0].split() or [""])[0]
            genes = [g.split(";")[0].split()[-1] for g in rec.get("GENE", []) if g.strip()]
            results.append({
                "id": entry, "name": _clip(" ".join(rec.get("NAME", [])), 150),
                "class": _clip(" ".join(rec.get("CLASS", [])), 120) or None,
                "description": _clip(" ".join(rec.get("DESCRIPTION", [])), 450) or None,
                "n_genes": len(genes) or None, "example_genes": genes[:12] or None,
                "diseases": [_clip(d, 80) for d in rec.get("DISEASE", [])[:5]] or None,
                "url": f"https://www.kegg.jp/pathway/{entry}",
            })
    got = {r["id"] for r in results}
    for i in ids:                                         # organism-specific map missing -> say so
        if i not in got:
            results.append({"id": i, "error": "no KEGG entry for this organism-specific id"})
    return {"query": q, "organism": org, "total_hits": hits_total, "results": results}


# ----------------------------------------------------------------------------- ENSG -> symbol helpers
_sym_cache_lock = threading.Lock()
_sym_cache: dict[str, dict] = {}


def ensg_to_symbols(ids: list[str]) -> dict[str, dict]:
    """Map Ensembl gene ids (bare, versioned, or 'ENSEMBL:ENSG...') to {symbol, name}.

    Keys of the result are the ids exactly as given; unmapped ids are omitted. Never raises."""
    try:
        want: dict[str, str] = {}
        for i in _as_list(ids):
            e = _norm_ensg(i)
            if e:
                want[str(i)] = e
        with _sym_cache_lock:
            missing = sorted({e for e in want.values() if e not in _sym_cache})
        for k in range(0, len(missing), 1000):
            chunk = missing[k:k + 1000]
            rows = _mygene_batch(chunk, "ensembl.gene", "symbol,name")
            got: dict[str, dict] = {}
            for row in rows:
                q = row.get("query")
                if q and not row.get("notfound") and row.get("symbol") and q not in got:
                    got[q] = {"symbol": row["symbol"], "name": row.get("name")}
            with _sym_cache_lock:
                for e in chunk:
                    _sym_cache[e] = got.get(e, {})       # cache misses too
        with _sym_cache_lock:
            return {orig: dict(_sym_cache[e]) for orig, e in want.items() if _sym_cache.get(e)}
    except Exception:
        return {}


def symbolize_text(text: str) -> str:
    """Replace ENSG ids in free text with 'SYMBOL (ENSG…)'. Never raises."""
    try:
        ids = sorted(set(_ENSG_RE.findall(text or "")))
        if not ids:
            return text
        m = ensg_to_symbols(ids)
        pat = re.compile(r"(?:ENSEMBL:)?(ENSG\d{11})(?:\.\d+)?")
        return pat.sub(lambda mo: f"{m[mo.group(1)]['symbol']} ({mo.group(1)})" if mo.group(1) in m
                       else mo.group(0), text)
    except Exception:
        return text


# ----------------------------------------------------------------------------- tool specs + dispatch
TOOL_SPECS: list[dict] = [
    {
        "name": "pubmed_search",
        "description": (
            "Search PubMed (NCBI E-utilities) and return the top articles: pmid, title, journal, year, first "
            "3 authors. Use for literature checks of a disease, gene, mechanism or a DisAtlas neighbour claim. "
            "Supports PubMed syntax (e.g. 'CYP19A1[tiab] AND gynecomastia', 'aromatase excess syndrome'). "
            "Cite results as PMID:<id>. Follow with pubmed_abstracts to read what the papers actually say."),
        "input_schema": {"type": "object", "properties": {
            "query": {"type": "string", "description": "PubMed query string"},
            "max_results": {"type": "integer", "minimum": 1, "maximum": 10, "default": 8},
            "sort": {"type": "string", "enum": ["relevance", "date"], "default": "relevance"}},
            "required": ["query"]},
    },
    {
        "name": "pubmed_abstracts",
        "description": "Fetch titles + (truncated) abstracts + MeSH terms for up to 5 PMIDs from PubMed.",
        "input_schema": {"type": "object", "properties": {
            "pmids": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 5}},
            "required": ["pmids"]},
    },
    {
        "name": "europepmc_search",
        "description": (
            "Search Europe PMC (abstracts + open-access full text, preprints, PMC) — better recall than PubMed "
            "for mechanism terms that appear only in full text. Returns pmid, pmcid, doi, title, year, journal, "
            "isOpenAccess, citedByCount. Query syntax: plain words, quoted phrases, AND/OR, e.g. "
            "'\"aromatase excess\" AND CYP19A1'."),
        "input_schema": {"type": "object", "properties": {
            "query": {"type": "string"},
            "max_results": {"type": "integer", "minimum": 1, "maximum": 10, "default": 8},
            "open_access_only": {"type": "boolean", "default": False}},
            "required": ["query"]},
    },
    {
        "name": "gene_info",
        "description": (
            "Look up a human gene by symbol, alias, Entrez id or Ensembl id (ENSG…) in MyGene.info: official "
            "symbol, full name, NCBI summary, Ensembl/Entrez ids, OMIM, most specific Reactome pathways, KEGG and WikiPathways. Use it "
            "to translate ENSG ids into symbols and to explain what a shared gene does."),
        "input_schema": {"type": "object", "properties": {
            "gene": {"type": "string", "description": "e.g. 'CYP19A1' or 'ENSG00000137869'"},
            "max_pathways": {"type": "integer", "minimum": 0, "maximum": 20, "default": 8}},
            "required": ["gene"]},
    },
    {
        "name": "pathways_for_genes",
        "description": (
            "Given up to 20 genes (symbols or ENSG ids, e.g. the shared genes of two diseases), return Reactome "
            "and KEGG pathways that contain several of them, ranked by how many input genes each contains, plus "
            "a Reactome over-representation analysis (p-value, FDR) when >=2 genes resolve."),
        "input_schema": {"type": "object", "properties": {
            "genes": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 20},
            "max_pathways": {"type": "integer", "minimum": 1, "maximum": 30, "default": 15},
            "min_genes": {"type": "integer", "minimum": 1, "maximum": 20, "default": 2,
                          "description": "minimum input genes per reported pathway"}},
            "required": ["genes"]},
    },
    {
        "name": "kegg_pathway",
        "description": (
            "Search KEGG pathways by keyword (e.g. 'steroid hormone biosynthesis', 'ovarian steroidogenesis') or "
            "fetch one by id (hsa00140 / map00140): name, class, short description, gene count, example genes, "
            "linked diseases."),
        "input_schema": {"type": "object", "properties": {
            "query": {"type": "string"},
            "max_results": {"type": "integer", "minimum": 1, "maximum": 10, "default": 5},
            "organism": {"type": "string", "default": "hsa", "description": "KEGG organism code"}},
            "required": ["query"]},
    },
    {
        "name": "clinicaltrials_search",
        "description": (
            "Search ClinicalTrials.gov (API v2) by condition, intervention and/or free-text term. Returns NCT id, "
            "title, status, phase, conditions, interventions, sponsor, dates, enrollment and study URL."),
        "input_schema": {"type": "object", "properties": {
            "condition": {"type": "string", "description": "e.g. 'aromatase excess syndrome'"},
            "intervention": {"type": "string", "description": "e.g. 'anastrozole'"},
            "term": {"type": "string", "description": "free-text term (any field)"},
            "max_results": {"type": "integer", "minimum": 1, "maximum": 20, "default": 8},
            "status": {"type": "string", "description": "optional overall status filter, e.g. RECRUITING, COMPLETED"}},
            "required": []},
    },
]

RESEARCH_TOOL_NAMES: set[str] = {t["name"] for t in TOOL_SPECS}


def _dispatch(name: str, args: dict) -> dict:
    if name == "pubmed_search":
        return pubmed_search(str(args.get("query", "")), _int_arg(args, "max_results", 8, 1, 10),
                             str(args.get("sort", "relevance")))
    if name == "pubmed_abstracts":
        return pubmed_abstracts(args.get("pmids") or args.get("pmid") or [])
    if name == "europepmc_search":
        return europepmc_search(str(args.get("query", "")), _int_arg(args, "max_results", 8, 1, 10),
                                bool(args.get("open_access_only", False)))
    if name == "gene_info":
        return gene_info(str(args.get("gene") or args.get("symbol_or_ensembl") or args.get("symbol") or ""),
                         _int_arg(args, "max_pathways", 8, 0, 20))
    if name == "pathways_for_genes":
        return pathways_for_genes(args.get("genes") or [], _int_arg(args, "max_pathways", 15, 1, 30),
                                  _int_arg(args, "min_genes", 2, 1, 20))
    if name == "kegg_pathway":
        return kegg_pathway(str(args.get("query", "")), _int_arg(args, "max_results", 5, 1, 10),
                            str(args.get("organism", "hsa")))
    if name == "clinicaltrials_search":
        return clinicaltrials_search(str(args.get("condition", "")), str(args.get("intervention", "")),
                                     str(args.get("term", "")), _int_arg(args, "max_results", 8, 1, 20),
                                     str(args.get("status", "")))
    return {"error": f"unknown research tool '{name}'", "available": sorted(RESEARCH_TOOL_NAMES)}


def run_research_tool(name: str, args: dict) -> dict:
    """Run one research tool. Returns a JSON-able dict (<= ~MAX_OUTPUT_CHARS); never raises."""
    try:
        args = dict(args or {})
        key = name + "|" + json.dumps(args, sort_keys=True, default=str)
        hit = _cache_get(key)
        if hit is not None:
            return hit
        out = _fit(_dispatch(name, args))
        if "error" not in out:
            _cache_put(key, out)
        return out
    except httpx.TimeoutException:
        return {"error": f"{name}: upstream timed out after {HTTP_TIMEOUT:.0f} s; try again or a narrower query"}
    except httpx.HTTPStatusError as ex:
        return {"error": f"{name}: upstream HTTP {ex.response.status_code}",
                "detail": _clip(ex.response.text, 200)}
    except httpx.HTTPError as ex:
        return {"error": f"{name}: network error ({type(ex).__name__})", "detail": _clip(str(ex), 200)}
    except Exception as ex:  # parsing etc.
        return {"error": f"{name}: {type(ex).__name__}: {_clip(str(ex), 200)}"}


__all__ = ["TOOL_SPECS", "RESEARCH_TOOL_NAMES", "run_research_tool", "ensg_to_symbols", "symbolize_text"]
