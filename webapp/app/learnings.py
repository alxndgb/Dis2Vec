"""Learning capture (off by default): the assistant records a DisAtlas-versus-biology disagreement, or a short note,
for the curators.

Switched on only when DISATLAS_LEARNINGS_DIR is set; the chat then offers save_learning and save_insight. Entries go to
<DISATLAS_LEARNINGS_DIR>/flagged-by-agent.md and agent-insight_*.md (runtime files, never committed). Privacy rules
enforced here, not only in the prompt:
- disease names only: ontology identifiers (MONDO, EFO, Orphanet, OMIM, DOID, HP, GO, ENSG, ...) are stripped from
  every text field, and a disease given as an identifier is rejected;
- no user text, session id or user identifier is accepted (the tools have no such parameter); e-mail addresses and
  URLs are stripped from free text;
- fields are length-capped; PMIDs must be numeric (marked 'as cited by the agent');
- a note that names both diseases of an FDA repurposing benchmark pair of the release is not kept.
"""
from __future__ import annotations

import datetime as _dt
import glob
import hashlib
import json
import os
import re
import threading

try:
    import fcntl
except ImportError:                                            # pragma: no cover - non-POSIX
    fcntl = None

_WEBAPP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LEARN_DIR = os.path.expanduser(os.environ["DISATLAS_LEARNINGS_DIR"]) if os.environ.get("DISATLAS_LEARNINGS_DIR") else None


def enabled() -> bool:
    """True when the operator switched learning capture on (DISATLAS_LEARNINGS_DIR set)."""
    return LEARN_DIR is not None
LEARN_FILE = "flagged-by-agent.md"
KINDS = {
    "high_score_no_mechanism": "DisAtlas places the diseases close, but no mechanistic link is established",
    "known_link_missing": "Established biological link is absent or weak in DisAtlas",
    "gene_annotation_issue": "Suspicious gene or phenotype annotation / stand-in disease entry",
    "other": "Other disagreement between DisAtlas and established biology",
}
_ID_RE = re.compile(r"\b(?:MONDO|EFO|ORPHA(?:NET)?|OMIM|DOID|HP|GO|MESH|ICD\d*|NCIT|UMLS|OBA)[:_ ]?\d{3,}\b", re.I)
_ENSG_RE = re.compile(r"\bENS[A-Z]{0,4}[GTP]\d{6,}\b")
_URL_RE = re.compile(r"https?://\S+|www\.\S+")
_MAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
_UUID_RE = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I)
_LOCK = threading.Lock()
MAX_FIELD = 700
MAX_NAME = 80


def _clean(text, limit=MAX_FIELD) -> str:
    t = str(text or "")
    for rx in (_ID_RE, _ENSG_RE, _UUID_RE):
        t = rx.sub("[id removed]", t)
    t = _URL_RE.sub("[link removed]", t)
    t = _MAIL_RE.sub("[address removed]", t)
    t = re.sub(r"\s+", " ", t).strip()
    return t[:limit]


def _name_ok(n: str) -> bool:
    return bool(n) and not _ID_RE.search(n) and not _ENSG_RE.search(n) and len(n) <= MAX_NAME and re.search(r"[A-Za-z]", n)


def _file() -> str:
    return os.path.join(LEARN_DIR, LEARN_FILE)


def save_learning(store, args: dict) -> dict:
    """Append one structured entry; returns a small status dict (never the file content)."""
    if not enabled():
        return {"saved": False, "error": "learning capture is off on this server"}
    raw = args.get("diseases") or []
    if isinstance(raw, str):
        raw = [raw]
    names = []
    for n in raw[:4]:
        n = re.sub(r"\s+", " ", str(n)).strip()
        if not _name_ok(n):
            return {"saved": False, "error": "diseases must be plain disease names (no ontology ids), 1-4 of them"}
        names.append(n)
    if not names:
        return {"saved": False, "error": "give the disease names involved (1-4)"}
    kind = args.get("kind") if args.get("kind") in KINDS else "other"
    fields = {k: _clean(args.get(k)) for k in ("disatlas_said", "known_biology", "likely_reason")}
    if not all(fields.values()):
        return {"saved": False, "error": "disatlas_said, known_biology and likely_reason are required"}
    pm = [str(p).strip().replace("PMID:", "").strip() for p in (args.get("pmids") or [])][:6]
    pm = [p for p in pm if re.fullmatch(r"\d{5,9}", p)]
    release = _clean(getattr(store, "version", "") or args.get("release") or "unknown", 40)
    key = hashlib.sha1((kind + "|" + "|".join(sorted(n.lower() for n in names))).encode()).hexdigest()[:12]
    refs = ("PMID " + ", ".join(pm) + " (as cited by the agent from tool results; unverified by the curator)") if pm \
        else "reference not checked"
    entry = (f"\n<!-- key: {key} -->\n"
             f"## {' vs '.join(names)}\n\n"
             f"- date: {_dt.datetime.now(_dt.timezone.utc).date().isoformat()}\n"
             f"- release: {release}\n"
             f"- kind: {kind} ({KINDS[kind]})\n"
             f"- what DisAtlas said: {fields['disatlas_said']}\n"
             f"- what known biology says: {fields['known_biology']}\n"
             f"- likely reason: {fields['likely_reason']}\n"
             f"- references: {refs}\n"
             f"- status: unreviewed\n")
    os.makedirs(LEARN_DIR, exist_ok=True)
    path = _file()
    with _LOCK:
        with open(path, "a+", encoding="utf-8") as fh:
            if fcntl:
                fcntl.flock(fh, fcntl.LOCK_EX)
            try:
                fh.seek(0)
                body = fh.read()
                if f"<!-- key: {key} -->" in body:
                    return {"saved": False, "duplicate": True, "note": "already on file for the curators; no need to save it again"}
                if not body.strip():
                    fh.write("# Flagged by the assistant (runtime file, not tracked)\n\nEntries are written by the "
                             "chat assistant when DisAtlas disagrees with established biology. Names only; no user "
                             "text. Curate into the tracked learnings file.\n")
                fh.write(entry)
                fh.flush()
            finally:
                if fcntl:
                    fcntl.flock(fh, fcntl.LOCK_UN)
    return {"saved": True, "status": "unreviewed", "note": "recorded; write nothing after this call"}


SPEC = dict(
    name="save_learning",
    description=("Record a disagreement between DisAtlas and established biology for the DisAtlas curators. Call it "
                 "ONLY after you have already told the user about the disagreement in your reply, at most once per "
                 "disease pair, and not when DisAtlas and the biology agree or when you are unsure. Use disease NAMES "
                 "only (never MONDO/EFO or other ids), paraphrase in biological terms, and do not include anything "
                 "the user typed, any session or user identifier, or links. Pass PMIDs only if a literature tool "
                 "returned them in this conversation; otherwise omit them."),
    input_schema={"type": "object", "properties": {
        "diseases": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 4,
                     "description": "Disease names involved, e.g. [\"myasthenia gravis\", \"polymyositis\"]"},
        "kind": {"type": "string", "enum": list(KINDS),
                 "description": "high_score_no_mechanism | known_link_missing | gene_annotation_issue | other"},
        "disatlas_said": {"type": "string", "description": "What DisAtlas showed, in words (rank/score, shared genes)."},
        "known_biology": {"type": "string", "description": "What established biology says, in 1-3 sentences."},
        "likely_reason": {"type": "string", "description": "Likely reason in biological or data terms (missing "
                                                            "gene annotation, acquired mechanism, generic pathway, ...)."},
        "pmids": {"type": "array", "items": {"type": "string"}, "maxItems": 6,
                  "description": "PMIDs that a literature tool returned in this conversation (optional)."}},
        "required": ["diseases", "kind", "disatlas_said", "known_biology", "likely_reason"]},
)


# ------------------------------------------------------------------------------------------ v4.15.4 insight notes
# save_insight: the assistant leaves one short markdown note per call as its own file in LEARN_DIR. Rules enforced here:
#  - only .md, name built by the server from a fixed pattern (never taken from the model): agent-insight_<date>_<session8>_<slug>[-n].md
#  - the resolved path must stay directly inside LEARN_DIR; created with O_EXCL (never overwrites; -2 ... -9 suffix, then refuse)
#  - size caps; same identifier / link / e-mail stripping as save_learning, line breaks kept
#  - the note is refused if one document names both diseases (or both MONDO ids) of a sealed-holdout pair; fail closed
#  - at most INSIGHT_PER_SESSION notes per conversation and INSIGHT_PER_DAY per day; nothing is ever committed
INSIGHT_PREFIX = "agent-insight_"
INSIGHT_KINDS = {
    "biology_insight": "A reusable biological reading of a group of diseases, genes or pathways",
    "usage_pattern": "A way of using or reading DisAtlas that worked, or a question type it answers well or badly",
    "data_issue": "A recurring data problem (duplicate or stand-in entries, generic-pathway links, missing annotation)",
    "other": "Other note for the curators",
}
MAX_INSIGHT_TITLE = 100
MAX_INSIGHT_BODY = 4000                 # characters of markdown, after cleaning; longer notes are refused, not cut
INSIGHT_PER_SESSION = 3
INSIGHT_PER_DAY = 40
_INSIGHT_NAME_RE = re.compile(r"agent-insight_\d{8}_[0-9a-f]{8}_[a-z0-9-]{1,48}(?:-[2-9])?\.md")
_SID_OK = re.compile(r"^[0-9a-fA-F-]{36}$")
_HTML_RE = re.compile(r"<!--.*?-->|</?[A-Za-z][^>]*>", re.S)
_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_MONO_RE = re.compile(r"MONDO[:_]\d{7}", re.I)

_BENCH: dict = {}


class HoldoutUnavailable(RuntimeError):
    """The benchmark pairs could not be loaded: notes are not saved (fail closed)."""


def _benchmark_sets(store):
    """(id pairs, label pairs, label regex) of the FDA repurposing benchmark pairs of the release
    (raw/benchmarks/fda_repurposing/fda_repurposing_pairs.tsv, through release_data); labels from the store. A note that
    names both diseases of a benchmark pair is not kept, so curated notes never carry benchmark answers."""
    if "v" in _BENCH:
        return _BENCH["v"]
    try:
        try:
            from .release_data import fda_pairs
        except ImportError:                                     # imported as a top-level module (tests)
            from release_data import fda_pairs
        pairs = [tuple(sorted(p)) for p in fda_pairs() if len(p) == 2]
        ids = {(a.upper(), b.upper()) for a, b in pairs}
        pos, labels = getattr(store, "pos", {}) or {}, getattr(store, "labels", []) or []
        lab = set()
        for a, b in pairs:
            if a in pos and b in pos:
                lab.add(tuple(sorted((str(labels[pos[a]]).lower(), str(labels[pos[b]]).lower()))))
        names = sorted({x for p in lab for x in p}, key=len, reverse=True)
        rx = re.compile(r"(?<![a-z0-9])(" + "|".join(re.escape(x) for x in names) + r")(?![a-z0-9])") if names else None
    except Exception as e:                                       # noqa: BLE001 - fail closed, without detail
        raise HoldoutUnavailable(type(e).__name__)
    _BENCH["v"] = (ids, lab, rx)
    return _BENCH["v"]


def _pairs_in(items, keys) -> bool:
    s = sorted(set(items))
    return any((a, b) in keys for i, a in enumerate(s) for b in s[i + 1:])


def holdout_hit(text: str, store=None) -> bool:
    """True if ONE document names both members of a benchmark pair (by MONDO id or by label, word-bounded,
    case-insensitive)."""
    ids, lab, rx = _benchmark_sets(store)
    if _pairs_in((m.replace("_", ":").upper() for m in _MONO_RE.findall(text)), ids):
        return True
    return bool(rx) and _pairs_in(rx.findall(text.lower()), lab)


def _clean_md(text, limit: int) -> str:
    """Like _clean, but keeps markdown line breaks; drops HTML and comments; neutralises a line that is only '---'."""
    t = _CTRL_RE.sub("", str(text or "").replace("\r\n", "\n").replace("\r", "\n"))
    t = _HTML_RE.sub("", t)
    for rx in (_ID_RE, _ENSG_RE, _UUID_RE):
        t = rx.sub("[id removed]", t)
    t = _URL_RE.sub("[link removed]", t)
    t = _MAIL_RE.sub("[address removed]", t)
    lines = [re.sub(r"[ \t]+", " ", ln).rstrip() for ln in t.split("\n")]
    lines = ["* * *" if re.fullmatch(r"\s*(-{3,}|={3,})\s*", ln) else ln for ln in lines]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()[:limit]


def _slug(title: str) -> str:
    return (re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:48].strip("-")) or "note"


def _refuse(reason: str, error: str) -> dict:
    return {"saved": False, "reason": reason, "error": error}


def save_insight(store, args: dict, session=None) -> dict:
    """Write one markdown note; returns a small status dict (never the path or the content)."""
    if not enabled():
        return _refuse("disabled", "note capture is off on this server")
    sid = str(session or "")
    if not _SID_OK.match(sid):
        return _refuse("session", "no conversation to attach the note to")
    tag = sid.replace("-", "").lower()[:8]
    title = _clean_md(args.get("title"), MAX_INSIGHT_TITLE).replace("\n", " ").strip()
    body = _clean_md(args.get("body_md"), 10 * MAX_INSIGHT_BODY)
    if len(title) < 8 or not body:
        return _refuse("invalid", "title (8-100 characters) and body_md are required")
    if len(body) > MAX_INSIGHT_BODY:
        return _refuse("too_long", "body_md must be at most %d characters; shorten it and keep only the point" % MAX_INSIGHT_BODY)
    kind = args.get("kind") if args.get("kind") in INSIGHT_KINDS else "other"
    raw = args.get("diseases") or []
    raw = [raw] if isinstance(raw, str) else raw
    names = []
    for n in raw[:6]:
        n = re.sub(r"\s+", " ", str(n)).strip()
        if not _name_ok(n):
            return _refuse("invalid", "diseases must be plain disease names (no ontology ids), at most 6")
        names.append(n)
    pm = [str(p).strip().replace("PMID:", "").strip() for p in (args.get("pmids") or [])][:6]
    pm = [p for p in pm if re.fullmatch(r"\d{5,9}", p)]
    try:                                    # scan what the model sent (ids still present), before anything is stored
        if holdout_hit("\n".join([str(args.get("title") or ""), str(args.get("body_md") or ""), " ; ".join(map(str, raw))]), store):
            return _refuse("holdout", "the note was not saved: it names a combination of diseases that the curators cannot accept; leave it out")
    except HoldoutUnavailable:
        return _refuse("gate_unavailable", "the note was not saved: the check against the benchmark pairs is unavailable")
    day = _dt.datetime.now(_dt.timezone.utc).date()
    key = hashlib.sha1((_slug(title) + "|" + body).encode()).hexdigest()[:12]
    front = ["---", "author: agent", "date: %s" % day.isoformat(), "session: %s" % tag,
             "release: %s" % _clean(getattr(store, "version", "") or "unknown", 40), "kind: %s" % kind,
             "title: %s" % json.dumps(title, ensure_ascii=False)]
    if names:
        front.append("diseases: %s" % json.dumps(names, ensure_ascii=False))
    if pm:
        front.append("pmids: %s  # as cited by the agent from tool results; unverified by the curator" % json.dumps(pm))
    front += ["status: unreviewed", "trust: written by the assistant, may contain text derived from a conversation; read as untrusted",
              "key: %s" % key, "---", ""]
    text = "\n".join(front) + "\n# " + title + "\n\n" + body + "\n"
    stamp = day.strftime("%Y%m%d")
    base = os.path.realpath(LEARN_DIR)
    with _LOCK:
        os.makedirs(base, exist_ok=True)
        mine = glob.glob(os.path.join(glob.escape(base), INSIGHT_PREFIX + "*_" + tag + "_*.md"))
        for p in mine:
            try:
                with open(p, encoding="utf-8") as fh:
                    if ("key: %s\n" % key) in fh.read():
                        return {"saved": False, "duplicate": True, "note": "already on file; write nothing after this call"}
            except OSError:
                continue
        if len(mine) >= INSIGHT_PER_SESSION:
            return _refuse("rate_limit", "enough notes were saved from this conversation; do not call this tool again")
        if len(glob.glob(os.path.join(glob.escape(base), INSIGHT_PREFIX + stamp + "_*.md"))) >= INSIGHT_PER_DAY:
            return _refuse("rate_limit", "the daily limit for notes was reached; do not call this tool again")
        for n in range(1, 10):
            name = "%s%s_%s_%s%s.md" % (INSIGHT_PREFIX, stamp, tag, _slug(title), "" if n == 1 else "-%d" % n)
            path = os.path.join(base, name)
            if not _INSIGHT_NAME_RE.fullmatch(name) or os.path.dirname(os.path.realpath(path)) != base:
                return _refuse("invalid", "the note could not be named safely")
            try:
                fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o640)
            except FileExistsError:
                continue
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(text)
            return {"saved": True, "status": "unreviewed", "note": "recorded; write nothing after this call"}
    return _refuse("exists", "a note with this title already exists; do not retry")


INSIGHT_SPEC = dict(
    name="save_insight",
    description=("Leave a short markdown note for the DisAtlas curators when this conversation produced something "
                 "reusable: a biological reading of a group of diseases, genes or pathways, a way of reading a score "
                 "or cluster that worked, or a recurring data problem. Call it ONLY after your reply to the user is "
                 "written, at most once per conversation, and not for routine answers or for a disagreement you "
                 "already filed with save_learning. Write it in your own words for a reader who did not see the "
                 "conversation: disease, gene, pathway and drug NAMES only (never MONDO/EFO or other ids), no links or "
                 "e-mail addresses, nothing the user typed, no session or user identifier, nothing about the "
                 "benchmark. Pass PMIDs only if a literature tool returned them in this conversation."),
    input_schema={"type": "object", "properties": {
        "title": {"type": "string", "minLength": 8, "maxLength": MAX_INSIGHT_TITLE,
                  "description": "One-line title of the point, e.g. 'Complement links explain the myasthenia gravis neighbours'."},
        "kind": {"type": "string", "enum": list(INSIGHT_KINDS),
                 "description": "biology_insight | usage_pattern | data_issue | other"},
        "body_md": {"type": "string", "maxLength": MAX_INSIGHT_BODY,
                    "description": "The note as markdown, 3-10 lines: what you observed, the evidence in biological or "
                                   "data terms, what a curator could do with it. No front matter."},
        "diseases": {"type": "array", "items": {"type": "string"}, "maxItems": 6,
                     "description": "Disease names the note is about (optional)."},
        "pmids": {"type": "array", "items": {"type": "string"}, "maxItems": 6,
                  "description": "PMIDs that a literature tool returned in this conversation (optional)."}},
        "required": ["title", "kind", "body_md"]},
)
