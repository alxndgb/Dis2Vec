"""Clickable map links and follow-up suggestions for assistant replies (v4.5.0).

Link syntax (markdown links with a map: scheme; the browser turns them into buttons with a map icon):
  [asthma](map:disease/MONDO:0004979)                 select the disease on the map (adds to the selection)
  [show these 3](map:highlight/MONDO:1,MONDO:2,MONDO:3?label=IL-4 axis)   highlight a set and zoom to it
  [select both](map:select/MONDO:1,MONDO:2)           add several diseases to the selection (Top-K follows)
  [eculizumab](map:drug/<compound_id>)                show the drug's diseases on the map
  [IL4R](map:gene/<ENSG id or symbol>)                diseases linked to a gene (Biology card)
  [JAK-STAT signalling](map:pathway/<R-HSA id>)       diseases linked to a Reactome pathway
  [inflammatory response](map:process/<GO id>)        diseases linked to a GO biological process
  [C34 Primary immunodeficiency](map:cluster/34)      highlight the cluster and zoom to it
  [why they are close](map:pair/MONDO:1,MONDO:2)    v4.12.0 pair anchor: opens the Figure 4-style evidence view for two diseases
  [neuromuscular disease](map:group/MONDO:0019056)    v4.11.0 group anchor: highlight every atlas disease below a category
  [colour by body system](map:encode?colour_by=area_fine&size_by=drug_count)   map colour / size encoding
  [fit the map](map:view/fit)                         view: fit | selection | highlight | drug | query

process_reply() validates every map: link against the atlas (unknown ids -> plain text), auto-links first mentions
of entities that this turn's tools returned, and pulls the trailing <followups> block out of the prose.
"""
from __future__ import annotations

import re
from urllib.parse import parse_qsl, quote

VERBS = ("disease", "highlight", "select", "drug", "gene", "pathway", "process", "cluster", "encode", "view", "group", "pair")
VIEW_TARGETS = {"fit", "selection", "highlight", "drug", "query", "neighbours"}
ENCODE_KEYS = {"colour_by", "size_by", "show_only"}
MAX_IDS = 200
MAX_AUTO = 150                   # auto-links per reply; every mention is linked (v4.5.4; model links not capped)

_LINK_RE = re.compile(r"\[([^\]\n]+)\]\(\s*map:([a-z]+)(?:/([^)\s?]*))?(?:\?([^)\n]*))?\s*\)", re.I)
_FOLLOW_RE = re.compile(r"\n*\s*<followups>\s*(.*?)\s*(?:</followups>|\Z)\s*$", re.S | re.I)
_PROTECT_RE = re.compile(r"```.*?(?:```|\Z)|~~~.*?(?:~~~|\Z)|`[^`\n]+`|\[[^\]\n]*\]\([^)\n]*\)|https?://\S+|^#{1,6} [^\n]*",
                         re.S | re.M)


# ---- entity index from this turn's tool results ---------------------------------------------------------------------

def collect_entities(out, ents: dict) -> None:
    """Walk one tool result and remember (kind, id) for every label it returned. ents: {label_lower: (kind, id, label)}"""
    def add(kind, id_, label):
        if not (isinstance(label, str) and isinstance(id_, str)) or len(label) < 3 or len(label) > 120:
            return
        ents.setdefault(label.lower(), (kind, id_, label))

    def walk(x, depth=0):
        if depth > 8:
            return
        if isinstance(x, dict):
            lab = x.get("label") or x.get("name")
            if x.get("disease_id") and isinstance(x.get("label"), str):
                add("disease", str(x["disease_id"]), x["label"])
            elif x.get("compound_id") and isinstance(lab, str):
                add("drug", str(x["compound_id"]), lab)
            elif x.get("kind") in ("gene", "pathway", "process") and x.get("id"):
                add(x["kind"], str(x["id"]), x.get("label"))
            sym, ens = x.get("symbol"), x.get("ensembl") or x.get("gene_id")
            if isinstance(sym, str) and isinstance(ens, str) and "ENSG" in ens:
                add("gene", ens.replace("ENSEMBL:", ""), sym)
            for v in x.values():
                if isinstance(v, (dict, list)):
                    walk(v, depth + 1)
        elif isinstance(x, list):
            for v in x[:500]:
                walk(v, depth + 1)
    walk(out)


# ---- validation ------------------------------------------------------------------------------------------------------

_LEX: dict = {}
_GENERIC = {"disease", "diseases", "syndrome", "disorder", "cancer", "tumor", "tumour", "neoplasm", "carcinoma",
            "infection", "inflammation", "pain", "lesion", "deficiency", "injury", "malformation", "rare disease",
            "genetic disease", "autoimmune disease", "inflammatory disease", "control", "placebo", "water", "oxygen"}
_GENE_STOP = {"FDA", "DNA", "RNA", "GWAS", "MAP", "SET", "CAT", "MET", "REST", "ACE", "AIM", "TOP", "CAD", "PC", "II",
              "III", "IV", "ALL", "AND", "NOT", "MS", "SLE", "AMD", "PNH", "HUS", "TMA", "IGA", "IGG", "IGE", "IGM",
              "COPD", "IBD", "RA", "CKD", "AKI", "HIV", "HCV", "HBV", "ICU", "ATP", "CNS", "GI", "UK", "US", "EU",
              "MAS", "TTP", "ITP", "AML", "CML", "CLL", "ALS", "SMA", "NMO", "MG", "OR", "HR", "CI", "SD", "NA"}


_BAD_NAME = re.compile(r"family|member|domain|containing|open reading frame|\(|like|subunit|chain|pseudogene|antisense"
                       r"|homolog|isoform|protein \d|uncharacterized|putative|novel|transcript|readthrough")
# phrase -> (verb, target, query). Genes given by symbol; disease sets as highlight ids. Validated at load.
_ALIASES = [
    ("factor H", "gene", "CFH", ""), ("factor I", "gene", "CFI", ""), ("factor B", "gene", "CFB", ""),
    ("factor D", "gene", "CFD", ""), ("properdin", "gene", "CFP", ""), ("C1 inhibitor", "gene", "SERPING1", ""),
    ("C1-inhibitor", "gene", "SERPING1", ""), ("C1-INH", "gene", "SERPING1", ""), ("C1q", "gene", "C1QA", ""),
    ("mannose-binding lectin", "gene", "MBL2", ""), ("MBL", "gene", "MBL2", ""), ("MASP-1", "gene", "MASP1", ""),
    ("MASP-2", "gene", "MASP2", ""), ("decay-accelerating factor", "gene", "CD55", ""), ("protectin", "gene", "CD59", ""),
    ("factor H-related", "gene", "CFHR1", ""), ("thrombomodulin", "gene", "THBD", ""), ("ADAMTS13", "gene", "ADAMTS13", ""),
    ("complement cascade", "process", "GO:0006956", ""), ("complement system", "process", "GO:0006956", ""),
    ("complement activation", "process", "GO:0006956", ""), ("complement pathway", "process", "GO:0006956", ""),
    ("alternative pathway", "process", "GO:0006957", ""), ("classical pathway", "process", "GO:0006958", ""),
    ("lectin pathway", "process", "GO:0001867", ""), ("terminal pathway", "pathway", "R-HSA-166665", ""),
    ("membrane attack complex", "pathway", "R-HSA-166665", ""),
    ("C5a receptor", "process", "name:complement component c5a signaling pathway|complement receptor mediated signaling pathway", ""), ("C5aR1", "process", "name:complement component c5a signaling pathway|complement receptor mediated signaling pathway", ""), ("C5AR1", "process", "name:complement component c5a signaling pathway|complement receptor mediated signaling pathway", ""),
    ("C8", "genes", "C8A,C8B,C8G", "label=C8 (C8A, C8B, C8G) diseases"),
    ("C4", "genes", "C4A,C4B", "label=C4 (C4A, C4B) diseases"), ("C1r", "gene", "C1R", ""), ("C1s", "gene", "C1S", ""),
    ("C4b", "genes", "C4A,C4B", "label=C4 (C4A, C4B) diseases"), ("C5a", "gene", "C5", ""), ("C3a", "gene", "C3", ""), ("C3b", "gene", "C3", ""), ("C5b", "gene", "C5", ""), ("C3a receptor", "process", "name:complement component c3a signaling pathway|complement receptor mediated signaling pathway", ""), ("C3AR1", "process", "name:complement component c3a signaling pathway|complement receptor mediated signaling pathway", ""),
]


_RANGE_RE = re.compile(r"\[([A-Z]+)(\d{1,2})\]\(map:gene/(ENSG\d+)\)(\s*(?:to|through|-|\u2013|\u2014)\s*)"
                       r"\[([A-Z]+)(\d{1,2})\]\(map:gene/(ENSG\d+)\)")


def link_ranges(text: str, R: "Resolver") -> tuple[str, int]:
    """'[C5](gene) to [C9](gene)' -> add a link that highlights the diseases of every gene in the range (C5, C6, C7, C8A/B/G, C9)."""
    try:
        _by, genes = R.lexicon()
        gd = (R.guide() or {}).get("gene_dis") or {}
    except Exception:                                        # noqa: BLE001
        return text, 0
    n = 0

    def sub(m):
        nonlocal n
        p1, a, p2, b = m.group(1), int(m.group(2)), m.group(5), int(m.group(6))
        if p1 != p2 or not (0 < b - a <= 9):
            return m.group(0)
        syms = [s for k in range(a, b + 1) for s in ([f"{p1}{k}"] + [f"{p1}{k}{x}" for x in "ABG"]) if s in genes]
        ids = []
        for s in syms:
            for d in gd.get(genes[s], {}):
                if d not in ids and R.disease(d):
                    ids.append(d)
        if len(syms) < 3 or not ids:
            return m.group(0)
        n += 1
        lab = f"{p1}{a}\u2013{p1}{b} diseases"
        return m.group(0) + f" ([all {len(syms)} genes](map:highlight/{','.join(ids[:MAX_IDS])}?label={quote(lab)}))"
    return _RANGE_RE.sub(sub, text), n


def _first_word(low: str) -> str:
    m = re.match(r"[a-z0-9]+", low)
    return m.group(0) if m else ""


class Resolver:
    """Checks ids against the atlas; lazily loads the drug and gene indexes (both already cached by the app)."""

    def __init__(self, store, drug_ids=None, guide=None, clusters=None):
        self.store = store
        self._drug_ids, self._guide, self._clusters = drug_ids, guide, clusters

    def drug_ids(self):
        if self._drug_ids is None:
            try:
                from . import drugs
                self._drug_ids = set(drugs._load()["summ"]["compound_id"].astype(str))
            except Exception:                                    # noqa: BLE001
                self._drug_ids = set()
        return self._drug_ids

    def guide(self):
        if self._guide is None:
            try:
                from . import atlas_guide
                self._guide = atlas_guide._load() if atlas_guide.available() else {}
            except Exception:                                    # noqa: BLE001
                self._guide = {}
        return self._guide

    def gene(self, g: str) -> str | None:
        I = self.guide()
        if not I:
            return None
        g = g.replace("ENSEMBL:", "").strip()
        if g in I.get("linked", ()):
            return g
        if "_sym" not in I:
            I["_sym"] = {inf["symbol"].upper(): e for e, inf in I["ens_info"].items() if e in I["linked"]}
        return I["_sym"].get(g.upper())

    def term(self, kind: str, t: str) -> str | None:
        R = (self.guide() or {}).get("reactome" if kind == "pathway" else "go") or {}
        return t if t in (R.get("terms") or {}) else None

    def disease(self, d: str) -> bool:
        return d in self.store.pos

    # -- v4.5.2: atlas-wide name lexicon so names are linked even when this turn's tools did not return them
    def lexicon(self):
        """({first_word: [(label_lower, kind, id, label)]}, {gene_symbol: ensembl}) built once per store."""
        key = id(self.store)
        hit = _LEX.get(key)
        if hit is not None:
            return hit
        by_first, genes = {}, {}

        def add(kind, id_, label, min_len=4):
            if not isinstance(label, str):
                return
            label = label.strip()
            low = label.lower()
            if len(label) < min_len or len(label) > 90 or low in _GENERIC or "[" in label or "(" in label:
                return
            w = _first_word(low)
            if w:
                by_first.setdefault(w, []).append((low, kind, id_, label))
        try:
            for d, k in self.store.pos.items():
                add("disease", d, str(self.store.labels[k]), 5)
        except Exception:                                    # noqa: BLE001
            pass
        try:
            from . import drugs
            sm = drugs._load()["summ"]
            for cid, lab in zip(sm["compound_id"].astype(str), sm["label"]):
                if isinstance(lab, str) and not lab.upper().startswith("CHEMBL"):
                    add("drug", cid, lab, 4)
        except Exception:                                    # noqa: BLE001
            pass
        I = self.guide() or {}
        for kind, src in (("pathway", "reactome"), ("process", "go")):
            names = (I.get(src) or {}).get("names") or {}
            for t, nm in names.items():
                if isinstance(nm, str) and len(nm) >= 10 and " " in nm.strip() and t in ((I.get(src) or {}).get("terms") or {}):
                    add(kind, t, nm, 10)
        # v4.5.4: protein names of linked genes ("complement factor H" -> also "factor H"), unique names only
        nm_count, nm_gene = {}, {}
        for e, inf in (I.get("ens_info") or {}).items():
            if e not in I.get("linked", ()) or not isinstance(inf, dict):
                continue
            nm = (inf.get("name") or "").strip().lower()
            if not (2 <= len(nm.split()) <= 6) or _BAD_NAME.search(nm):
                continue
            forms = {nm}
            if nm.startswith("complement factor "):
                forms.add(nm[len("complement "):])
            for f in forms:
                nm_count[f] = nm_count.get(f, 0) + 1
                nm_gene[f] = (e, inf.get("symbol") or f)
        for f, k in nm_count.items():
            if k == 1:
                e, _s = nm_gene[f]
                add("url", f"map:gene/{e}", f, 7)
        # curated names that are not atlas labels (each validated; dropped if the target is missing)
        for phrase, verb, target, q in _ALIASES:
            if verb == "gene":
                e = self.gene(target)
                url = f"map:gene/{e}" if e else None
            elif verb == "genes":                                # a protein made of several genes -> highlight their diseases
                gd, ids = I.get("gene_dis") or {}, []
                for sym in target.split(","):
                    for d in gd.get(self.gene(sym) or "", {}):
                        if d not in ids and self.disease(d):
                            ids.append(d)
                url = _clean_link("highlight", ",".join(ids), q, self) if ids else None
            else:
                if target.startswith("name:"):                   # resolve a GO / Reactome term by its name
                    src = (I.get("go" if verb == "process" else "reactome") or {}).get("names") or {}
                    inv = {str(n).lower(): t for t, n in src.items()}
                    target = next((inv[n] for n in target[5:].split("|") if n in inv and self.term(verb, inv[n])), "")
                url = _clean_link(verb, target, q, self) if target else None
            if url:
                add("url", url, phrase, 2)
                for L in by_first.values():                       # curated alias wins over a same-named label
                    L.sort(key=lambda c: (c[0] != phrase.lower() or c[1] != "url"))
        for e, inf in (I.get("ens_info") or {}).items():
            s = inf.get("symbol") if isinstance(inf, dict) else None
            if (isinstance(s, str) and e in I.get("linked", ()) and s not in _GENE_STOP
                    and re.fullmatch(r"[A-Z][A-Z0-9-]{1,14}", s) and (len(s) >= 3 or re.search(r"\d", s))):
                genes.setdefault(s, e)
        # dedupe a label used by several kinds: disease > drug > pathway > process (dict order of insertion)
        for w, L in by_first.items():
            seen, keep = set(), []
            for c in sorted(L, key=lambda c: -len(c[0])):
                if c[0] not in seen:
                    seen.add(c[0]); keep.append(c)
            by_first[w] = keep
        _LEX[key] = (by_first, genes)
        return _LEX[key]

    def cluster(self, c: str) -> bool:
        if not c.isdigit():
            return False
        return self._clusters is None or int(c) in self._clusters


def _group_info(store, d: str):
    """Group description for a disease id (None for an ordinary disease or when the group data is unavailable)."""
    try:
        from . import groups
        return groups.info(store, d)
    except Exception:                                      # noqa: BLE001 - display only; never break a reply
        return None


_DIS_URL = re.compile(r"map:disease/([^)\s?]+)")


def upgrade_group_links(text: str, store) -> str:
    """v4.11.0: a disease link to a broad category (no point on the map; selecting it only shows its own few gene links)
    becomes a group link, so the click shows every disease below it instead."""
    def sub(m):
        g = _group_info(store, m.group(1))
        return f"map:group/{m.group(1)}" if g and g.get("broad") else m.group(0)
    return _DIS_URL.sub(sub, text or "")


def _clean_link(verb: str, path: str, query: str, R: Resolver) -> str | None:
    """Return the canonical map: URL for a valid link, else None."""
    verb = verb.lower()
    if verb not in VERBS:
        return None
    path = (path or "").strip()
    if verb == "disease":
        return f"map:disease/{path}" if R.disease(path) else None
    if verb == "group":                                   # v4.11.0: a category that stands for the diseases below it
        if _group_info(R.store, path):
            return f"map:group/{path}"
        return f"map:disease/{path}" if R.disease(path) else None
    if verb in ("highlight", "select"):
        ids = [i for i in dict.fromkeys(x.strip() for x in path.split(",")) if i and R.disease(i)][:MAX_IDS]
        if not ids:
            return None
        lab = dict(parse_qsl(query or "")).get("label", "")[:60]
        return f"map:{verb}/{','.join(ids)}" + (f"?label={quote(lab)}" if lab and verb == "highlight" else "")
    if verb == "pair":                                    # v4.12.0: why two diseases are close (Figure 4 d/e/f style view)
        ids = [i for i in dict.fromkeys(x.strip() for x in path.split(",")) if i and R.disease(i)]
        return f"map:pair/{ids[0]},{ids[1]}" if len(ids) == 2 else None
    if verb == "drug":
        return f"map:drug/{path}" if path in R.drug_ids() else None
    if verb == "gene":
        e = R.gene(path)
        return f"map:gene/{e}" if e else None
    if verb in ("pathway", "process"):
        t = R.term(verb, path)
        return f"map:{verb}/{t}" if t else None
    if verb == "cluster":
        return f"map:cluster/{path}" if R.cluster(path) else None
    if verb == "encode":
        kv = {k: v for k, v in parse_qsl(query or "") if k in ENCODE_KEYS and re.fullmatch(r"[a-z_]{2,40}", v)}
        return ("map:encode?" + "&".join(f"{k}={v}" for k, v in kv.items())) if kv else None
    if verb == "view":
        return f"map:view/{path}" if path in VIEW_TARGETS else None
    return None


def validate_links(text: str, R: Resolver) -> tuple[str, int, int]:
    """Canonicalise valid map: links, unwrap invalid ones to their text. Returns (text, n_kept, n_dropped)."""
    kept = dropped = 0

    def sub(m):
        nonlocal kept, dropped
        url = _clean_link(m.group(2), m.group(3) or "", m.group(4) or "", R)
        if url is None:
            dropped += 1
            return m.group(1)
        kept += 1
        return f"[{m.group(1)}]({url})"
    return _LINK_RE.sub(sub, text), kept, dropped


# ---- auto-linking ----------------------------------------------------------------------------------------------------

def _linked_targets(text: str) -> set:
    return {(m.group(2).lower(), (m.group(3) or "")) for m in _LINK_RE.finditer(text)}


def autolink(text: str, ents: dict, R: Resolver, max_links: int = MAX_AUTO) -> tuple[str, int]:
    """Link the first plain mention of each entity this turn's tools returned (and that is not linked already)."""
    if not text:
        return text, 0
    ents = dict(ents or {})
    try:
        by_first, genes = R.lexicon()
    except Exception:                                        # noqa: BLE001
        by_first, genes = {}, {}
    plain = _PROTECT_RE.sub(" ", text)
    low_txt = plain.lower()
    for w in set(re.findall(r"[a-z0-9]+", low_txt)):         # only names whose first word occurs, then a substring check
        for low, kind, id_, label in by_first.get(w, ()):
            if low not in ents and low in low_txt:
                ents[low] = (kind, id_, label)
    for s in set(re.findall(r"(?:(?<=anti-)|(?<=/)|(?<![\w-]))[A-Z][A-Z0-9]{1,14}(?=-[a-z]{3,}\b|/)|(?:(?<=anti-)|(?<=/)|(?<![\w-]))[A-Z][A-Z0-9-]{1,14}(?![\w-])", plain)):
        if s in genes and s.lower() not in ents:
            ents[s.lower()] = ("gene", genes[s], s)
        elif s in genes and ents.get(s.lower(), ("",))[0] == "url" and ents[s.lower()][2] != s:
            ents[s.lower() + "#sym"] = ("gene", genes[s], s)       # "C1R" as well as the alias "C1r"
    if not ents:
        return text, 0
    done = _linked_targets(text)
    cands = []
    for low, (kind, id_, label) in ents.items():
        if kind != "url" and (kind, id_) in done and False:
            continue
        if len(label) < 4 and kind not in ("gene", "url"):
            continue
        if kind == "gene" and (len(label) < 2 or not re.search(r"[A-Z]", label) or (len(label) < 3 and not re.search(r"\d", label))):
            continue
        url = id_ if kind == "url" else _clean_link(kind, id_, "", R)
        if url:
            cands.append((label, url, kind))
    if not cands:
        return text, 0
    cands.sort(key=lambda c: -len(c[0]))                         # longest names first: "asthma, severe" before "asthma"
    parts, last = [], 0
    for m in _PROTECT_RE.finditer(text):                         # split into editable / protected spans
        parts.append((True, text[last:m.start()]))
        parts.append((False, m.group(0)))
        last = m.end()
    parts.append((True, text[last:]))
    n = 0
    for label, url, kind in cands:
        if n >= max_links:
            break
        symbolish = kind == "url" and bool(re.fullmatch(r"[A-Z0-9][A-Za-z0-9-]{0,7}", label)) and re.search(r"[A-Z]", label)
        flags = 0 if (kind == "gene" or symbolish) else re.I     # symbols are case-sensitive (e.g. CAT vs cat)
        guard = r"(?<!cluster )(?<!Cluster )(?<!clusters )" if (kind == "gene" or symbolish) and re.fullmatch(r"C\d{1,2}", label) else ""
        if kind == "gene" or symbolish:                        # v4.5.4: "anti-C5", "C3-driven" also link the symbol
            pat = re.compile(guard + r"(?:(?<=anti-)|(?<=^/)|(?<=[A-Z][A-Za-z0-9]/)|(?<=[A-Z][A-Za-z0-9]{2}/)|(?<![\w\-/:\[]))" + re.escape(label)
                             + r"(?:(?=-[a-z]{3,}\b)|(?=/[A-Z][A-Za-z0-9]{1,6}\b)|(?=/$)|(?![\w\-/\]]))", flags)   # "C1r/C1s"
        else:
            pat = re.compile(guard + r"(?<![\w\-/:\[])" + re.escape(label) + r"(?![\w\-/\]])", flags)   # "cluster C5" is a map cluster
        new = []                                                  # v4.5.4: link every mention, not just the first
        for editable, seg in parts:
            if not editable or n >= max_links:
                new.append((editable, seg))
                continue
            last = 0
            for m in pat.finditer(seg):
                if n >= max_links:
                    break
                new.append((True, seg[last:m.start()]))
                new.append((False, f"[{m.group(0)}]({url})"))
                last = m.end()
                n += 1
            new.append((True, seg[last:]))
        parts = new
    return "".join(s for _, s in parts), n


# ---- raw ids -> named links -----------------------------------------------------------------------------------------

_ID = r"(?:MONDO|ORPHANET|Orphanet|OMIM|DOID|EFO|MESH|NCIT|UMLS|ICD10CM|GARD)[:_][A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*"
_ID_RE = re.compile(r"(?<![\w/\[:])(" + _ID + r")(?![\w])")
_RUN_RE = re.compile(r"(?<![\w/\[:])" + _ID + r"(?:\s*(?:,|;|\band\b|&)\s*" + _ID + r")+(?![\w])")
_PAREN_RE = re.compile(r"\s*\(\s*(" + _ID + r")\s*\)")
RUN_SHOW = 6


def _canon(i: str) -> str:
    return i.replace("Orphanet", "ORPHANET").replace("_", ":", 1)


def name_ids(text: str, store, max_show: int = RUN_SHOW) -> tuple[str, int]:
    """Never show a bare disease id: 'MONDO:0004979' -> [asthma](map:disease/MONDO:0004979); 'asthma (MONDO:..)' ->
    one link; a long run of ids -> the first names + one 'highlight all' link. Unknown ids are left untouched."""
    pos, labels = getattr(store, "pos", {}), getattr(store, "labels", None)

    def lab(i):
        k = pos.get(i)
        if k is None:
            for alt in (i.replace("ORPHANET:", "Orphanet:"), i.replace(":", "_", 1)):
                k = pos.get(alt)
                if k is not None:
                    break
        if k is None or labels is None:
            return None
        s = str(labels[k]).strip()
        return s.replace("[", "(").replace("]", ")") or None
    n = 0
    off: dict = {}

    def offname(i):                                    # ids not on this map: still show a name (MONDO / OLS names)
        if i not in off:
            try:
                from . import disease_names
                (nm,), (src,) = disease_names.fill([i], [None])
                off[i] = nm.replace("[", "(").replace("]", ")") if src != "none" and nm and nm != i else None
            except Exception:
                off[i] = None
        return off[i]

    def paren(seg):
        nonlocal n
        out, last = [], 0
        for m in _PAREN_RE.finditer(seg):
            i = _canon(m.group(1)); L = lab(i)
            if not L:
                O = offname(i)
                if O and not seg[last:m.start()].lower().endswith(O.lower()):
                    out.append(seg[last:m.start()] + f" ({O}, not on this map)"); last = m.end()
                elif O:
                    out.append(seg[last:m.start()]); last = m.end()
                continue
            before = seg[last:m.start()]
            if before.lower().endswith(L.lower()):                    # "asthma (MONDO:..)" -> [asthma](map:...)
                out.append(before[:len(before) - len(L)] + f"[{before[len(before) - len(L):]}](map:disease/{i})")
            else:                                                      # "the index case (MONDO:..)" -> keep the name
                out.append(before + f" ([{L}](map:disease/{i}))")
            last = m.end(); n += 1
        out.append(seg[last:])
        return "".join(out)

    def runs(seg):
        nonlocal n
        def sub(m):
            nonlocal n
            ids = [_canon(x) for x in re.findall(_ID, m.group(0))]
            known = [(i, lab(i)) for i in ids if lab(i)]
            if len(known) < 2:
                return m.group(0)
            unknown = [i for i in ids if not lab(i)]
            shown = known if len(known) <= max_show + 1 else known[:max_show]
            parts = [f"[{L}](map:disease/{i})" for i, L in shown]
            rest = len(known) - len(shown)
            all_ids = ",".join(i for i, _ in known[:MAX_IDS])
            tail = (f" and {rest} more ([highlight all {len(known)}](map:highlight/{all_ids}))" if rest
                    else f" ([highlight these {len(known)}](map:highlight/{all_ids}))" if len(known) >= 3 else "")
            n += len(known)
            return ", ".join(parts) + tail + ("" if not unknown else f" (+{len(unknown)} not on this map)")
        return _RUN_RE.sub(sub, seg)

    def single(seg):
        nonlocal n
        def sub(m):
            nonlocal n
            i = _canon(m.group(1)); L = lab(i)
            if not L:
                O = offname(i)
                return f"{O} (not on this map)" if O else m.group(0)
            n += 1
            return f"[{L}](map:disease/{i})"
        return _ID_RE.sub(sub, seg)

    for step in (paren, runs, single):                                 # each pass re-protects the links it made
        parts, last = [], 0
        for m in _PROTECT_RE.finditer(text):
            parts.append(step(text[last:m.start()])); parts.append(m.group(0)); last = m.end()
        parts.append(step(text[last:]))
        text = "".join(parts)
    return text, n


# ---- follow-ups ------------------------------------------------------------------------------------------------------

def split_followups(text: str) -> tuple[str, list[str]]:
    """Remove the trailing <followups> block; return (prose, [at most 3 suggestions]) (the prompt asks for exactly 3)."""
    m = _FOLLOW_RE.search(text or "")
    if not m:
        return text, []
    items = []
    for line in m.group(1).splitlines():
        s = re.sub(r"^\s*(?:[-*+•]|\d{1,2}[.)])\s*", "", line).strip()
        if 4 <= len(s) <= 220:
            items.append(s)
    return text[:m.start()].rstrip(), items[:3]


def process_reply(text: str, store, ents: dict | None, R: Resolver | None = None) -> dict:
    R = R or Resolver(store)
    prose, follow = split_followups(text or "")
    prose, kept, dropped = validate_links(prose, R)
    prose, named = name_ids(prose, store)
    prose, auto = autolink(prose, ents or {}, R)
    prose = upgrade_group_links(prose, store)             # before link_ranges: it records character positions
    prose, ranges = link_ranges(prose, R)
    fol = []
    for f in follow:
        f2, _, _ = validate_links(f, R)
        fol.append(upgrade_group_links(f2, store))
    return {"reply": prose, "followups": fol, "link_stats": {"model_links": kept, "dropped": dropped, "named_ids": named, "auto_links": auto, "ranges": ranges}}


SYSTEM_NOTE = """
## Clickable map links in your reply
Write names as links the user can click to act on the map, using markdown links with a map: target. A click runs the \
same page action your tools would, so links let the user explore at their own pace.
- [asthma](map:disease/MONDO:0004979) selects a disease; [eculizumab](map:drug/<compound_id>) shows a drug's \
diseases; [IL4R](map:gene/<ENSG id or symbol>), [pathway name](map:pathway/<R-HSA id>), \
[process name](map:process/<GO id>) show diseases linked to that biology; [C34 Primary immunodeficiency](map:cluster/34) \
highlights a cluster; [these 3 diseases](map:highlight/<id>,<id>,<id>?label=<short label>) highlights a set; \
[select both](map:select/<id>,<id>) adds diseases to the selection; [colour by body system](map:encode?colour_by=area_fine) \
or ?size_by=drug_count changes the encoding; [fit the map](map:view/fit) resets the view.
- Link each disease, drug, gene, pathway or cluster you name, using only ids you saw in tool \
results or the page block; never guess an id (an unknown id is shown as plain text). Keep links inside your sentences.
- When you would offer an action ("want me to highlight X, Y and Z?"), make the offer itself a link that does it, \
e.g. "you can [highlight the three IL-4 diseases](map:highlight/<id>,<id>,<id>?label=IL-4 axis)", instead of asking.
- Link every kind of entity, not only diseases: drugs (map:drug/CHEMBL...), genes (map:gene/SYMBOL, e.g. C5, IL4R), \
Reactome pathways and GO processes (map:pathway/R-HSA-..., map:process/GO:...), clusters (map:cluster/N). Link \
every mention, including inside bold text, list items, parentheses and lists such as "C2, C3, C5 to C9, factor H"; \
dense links are wanted. Link protein names to their gene (factor H -> map:gene/CFH, C5a receptor -> map:gene/C5AR1) \
and give a named disease group a highlight link over its member diseases.
- Group anchors: a disease result flagged group=true (with n_group_members) is a category such as "neuromuscular disease", \
not a single disease. Link it as [neuromuscular disease](map:group/<id>): the click highlights every atlas disease below it \
(the server finds them; never list them). The first time you name one in an answer, say in a few plain words that it is a \
group of N diseases and that its own neighbours come from the category's few gene links, not from its members. Name \
specific member diseases with ordinary disease links.
- Pair anchors: when you explain why two diseases are close in the atlas (shared pathways, genes, neighbour diseases), offer \
[why Crohn disease and ulcerative colitis are close](map:pair/<id>,<id>): the click opens a figure of the evidence the \
atlas walk shares between the two. Use it once per pair, with two disease ids from tool results; never guess an id.
- Never show raw identifiers (MONDO:..., ORPHANET:..., ENSG..., CHEMBL..., R-HSA-...) in your prose or lists: always \
write the name and put the id only inside the link target. For a set of diseases, name a few and give ONE highlight \
link for the whole set ("[highlight all 31 complement-deficiency diseases](map:highlight/<id>,...)"), never a list of ids \
and never a section of ids "to annotate". Put an id in plain text only when the user explicitly asks for ids.
- Do not link inside code blocks or headings, and do not stack several links in a row as a menu.
## Follow-up suggestions
End every answer with exactly 3 short follow-up moves the user might take next, specific to this conversation and \
different in kind (for example: the next mechanism to check, a related disease or drug, a comparison, a map view); \
make them interesting, not generic. Put them last, in this exact block, \
one per line; a suggestion may contain one map link:
<followups>
- question one
- question two
</followups>
"""
