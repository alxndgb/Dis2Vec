"""'Talk to the atlas': a research assistant grounded in the DisAtlas release plus live literature / gene / pathway tools,
running on the Claude Agent SDK (``claude-agent-sdk``; bundled Claude Code CLI).

Provider and credentials: app/chat_providers.py. DISATLAS_CHAT=off (default) | anthropic | bedrock. Each user brings
their own key (request headers X-DisAtlas-Anthropic-Key, or X-DisAtlas-AWS-Bearer-Token + X-DisAtlas-AWS-Region); with
DISATLAS_CHAT_ALLOW_SERVER_KEY=1 the server's own credentials are used when the request has none. A key lives in memory
for one turn only: it is passed to the CLI child in ``ClaudeAgentOptions.env`` and is never logged, stored, or returned.

POST   /api/chat               {release?, messages:[{role,content}], context?, session_id?, fork?}
                               -> {release, reply, actions, tool_trace, model, clarify, steps, session_id, cost_usd, ...}
POST   /api/chat/stream        same body -> text/event-stream; one ``event: <type>\\ndata: <json>\\n\\n`` record per event:
                               step {id,label,status:running|done,detail} | clarify {question,options} |
                               delta {text, iter} (answer text as generated; ``reset: true`` = discard the text streamed
                               so far, it was narration before a tool call) |
                               final {reply,actions,tool_trace,model,clarify,release,steps,session_id,cost_usd,...} |
                               error {message}
GET    /api/chat/status        -> {enabled, provider, needs_user_key, model, reason, ...} (never key material)
GET    /api/chat/sessions      -> this browser's sessions only
GET    /api/chat/sessions/{id} -> {session_id, title, release, messages:[{role,content,steps?,clarify?,actions?}]}
PATCH  /api/chat/sessions/{id} {title} -> renames a session (title_custom: true); later turns keep the title
DELETE /api/chat/sessions/{id} -> removes this browser's index entry (the SDK transcript is left in place)

Sessions. Every conversation is an Agent SDK session; a request with ``session_id`` resumes it, ``fork: true`` branches
it. Each browser gets a random owner id (HttpOnly cookie ``disatlas_chat_owner``); the session routes only show the
caller's own sessions. SDK transcripts are written under a private CLAUDE_CONFIG_DIR in the run folder; this module keeps
a small index (title, release, owner, per-turn steps and actions) in ``$DISATLAS_WEBAPP_CACHE/chat_sessions.json``.

Tools. DisAtlas tools, page tools, research tools (``research_tools.py``) and ``ask_clarification`` run in-process as one
SDK MCP server ``disatlas``. The only built-in tool is WebFetch, behind a PreToolUse hook that refuses non-http(s),
localhost, private, loopback and link-local hosts. Shell, file and notebook tools are not offered and are also listed in
``disallowed_tools``; ``permission_mode="dontAsk"`` denies anything not pre-approved; ``setting_sources=[]`` keeps
user/project settings, hooks and CLAUDE.md out; the agent runs in an empty dedicated cwd.

Model: a main chat model (DISATLAS_CHAT_MODEL / DISATLAS_CHAT_EFFORT) with a ``deep_research`` sub-agent on the deep model
(DISATLAS_DEEP_MODEL / DISATLAS_DEEP_EFFORT); per request ``model_mode`` auto | fast (no sub-agent) | deep (deep model only),
default DISATLAS_CHAT_MODE=auto. Defaults per provider are in chat_providers.DEFAULT_MODELS.
Optional, off by default: usage log (DISATLAS_USAGE_LOG) and curator notes (DISATLAS_LEARNINGS_DIR).
"""
from __future__ import annotations

import asyncio
import concurrent.futures as cf
import ipaddress
import json
import logging
import os
import disatlas_config as cfg
import queue
import sys
import uuid
import re
import threading
import time
from collections import defaultdict, deque
from functools import lru_cache
from urllib.parse import quote, urlparse

from fastapi import APIRouter, HTTPException, Request, Response

from . import usage_log as _usage
from . import map_links
from . import neighbour_evidence as _nev
from . import display_rules as _infectious
from . import display_rules
from . import walk_trace
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

try:
    from . import evidence
    from . import page_tools
    from . import learnings as _learnings
    from . import chat_providers as _cp
except ImportError:                     # imported as a top-level module (tests)
    import evidence
    import page_tools
    import learnings as _learnings
    import chat_providers as _cp

router = APIRouter(prefix="/api/chat", tags=["chat"])

PROVIDER = _cp.provider()                                         # off | anthropic | bedrock (DISATLAS_CHAT)
MODEL, DEEP_MODEL = _cp.models(PROVIDER)                          # main chat model / deep_research sub-agent model
EFFORT = os.environ.get("DISATLAS_CHAT_EFFORT", "medium")        # low | medium | high | xhigh | max
DEEP_EFFORT = os.environ.get("DISATLAS_DEEP_EFFORT", "high")
DEEP_MAX_TURNS = int(os.environ.get("DISATLAS_DEEP_MAX_TURNS", "30"))
MODEL_MODES = ("auto", "fast", "deep")   # auto: main model + deep sub-agent; fast: main only; deep: deep model only
DEFAULT_MODE = os.environ.get("DISATLAS_CHAT_MODE", "auto") if os.environ.get("DISATLAS_CHAT_MODE", "auto") in MODEL_MODES else "auto"
_AGENT_TOOLS = ("Agent", "Task")                                   # Claude Code sub-agent tool (old + new name)
MAX_ITERS = int(os.environ.get("DISATLAS_CHAT_MAX_ITERS", "25"))  # SDK max_turns (model calls per user turn)
MAX_BUDGET_USD = float(os.environ.get("DISATLAS_CHAT_MAX_USD", "5"))
MAX_RESULT_CHARS = 40000                                          # per tool result returned to the model
MAX_HISTORY = 20                                                  # messages kept when no session_id is given
WEB_TOOLS = [t.strip() for t in os.environ.get("DISATLAS_CHAT_WEB_TOOLS", "WebFetch").split(",") if t.strip() == "WebFetch"]
_CACHE_DIR = cfg.WEBAPP_CACHE
AGENT_CWD = os.path.join(_CACHE_DIR, "agent_cwd")                 # empty working directory of the agent
ALLOW_REMOTE = os.environ.get("DISATLAS_CHAT_ALLOW_REMOTE", "0") == "1"
_DENIED_ALWAYS = ["Task", "Agent", "WebSearch", "SlashCommand", "ExitPlanMode", "EnterPlanMode", "Monitor",
                  "CronCreate", "NotebookEdit"]
_DENIED_SAFE = ["Bash", "BashOutput", "KillShell", "KillBash", "Write", "Edit", "MultiEdit", "NotebookRead", "Read",
                "Glob", "Grep", "LS", "TodoWrite", "Skill"]
INDEX_PATH = os.path.join(_CACHE_DIR, "chat_sessions.json")
OWNER_COOKIE = "disatlas_chat_owner"
_OWNER_RE = re.compile(r"^[0-9a-f]{32}$")
# ---- chat attachments (paste / drop / paperclip)
MAX_ATTACH = 6
MAX_IMAGE_B64 = 5_000_000                       # per image, base64 characters (model limit 5 MB)
MAX_FILE_BYTES = 10 * 1024 * 1024               # per non-image file
MAX_ATTACH_TOTAL = 24 * 1024 * 1024             # all attachments of one message (decoded)
MAX_INLINE_CHARS = 15000                        # head of a text file inlined into the prompt
_IMG_MAGIC = ((b"\x89PNG\r\n\x1a\n", "image/png", ".png"), (b"\xff\xd8\xff", "image/jpeg", ".jpg"),
              (b"GIF87a", "image/gif", ".gif"), (b"GIF89a", "image/gif", ".gif"))
_TEXT_EXT = (".csv", ".tsv", ".tab", ".txt", ".json", ".md")
_BIN_EXT = (".pdf", ".xlsx", ".xls")
_ATTACH_NOTE = "\n\n[Attached by the user"
_MEDIA = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
          ".csv": "text/csv", ".tsv": "text/tab-separated-values", ".json": "application/json", ".md": "text/markdown",
          ".txt": "text/plain", ".pdf": "application/pdf"}
_SID_RE = re.compile(r"^[0-9a-fA-F-]{36}$")

# ---------------------------------------------------------------------------------------------- research tools
# Real implementation: research_tools.py (separate module). If it is missing, a minimal PubMed / MyGene fallback keeps
# the literature check working (stdlib + httpx only).

class _FallbackResearch:
    """Minimal stand-in for research_tools: pubmed_search, pubmed_abstracts, gene_info, ensg_to_symbols."""
    _EU = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/"
    TOOL_SPECS = [
        dict(name="pubmed_search", description="Search PubMed. Returns PMIDs with title, journal, year, first author.",
             input_schema={"type": "object", "properties": {
                 "query": {"type": "string", "description": "PubMed query (supports [tiab], [mh], AND/OR)"},
                 "max_results": {"type": "integer", "minimum": 1, "maximum": 20}}, "required": ["query"]}),
        dict(name="pubmed_abstracts", description="Fetch titles and abstracts for up to 8 PMIDs.",
             input_schema={"type": "object", "properties": {"pmids": {"type": "array", "items": {"type": "string"},
                                                                       "maxItems": 8}}, "required": ["pmids"]}),
        dict(name="gene_info", description="Gene symbol, full name, summary and aliases from MyGene.info "
                                           "(accepts symbol or Ensembl id).",
             input_schema={"type": "object", "properties": {"gene": {"type": "string"}}, "required": ["gene"]}),
    ]
    RESEARCH_TOOL_NAMES = {t["name"] for t in TOOL_SPECS}

    @staticmethod
    def _get(url, **kw):
        import httpx
        return httpx.request(kw.pop("method", "GET"), url, timeout=20, **kw)

    @classmethod
    def run_research_tool(cls, name: str, args: dict) -> dict:
        import xml.etree.ElementTree as ET
        try:
            if name == "pubmed_search":
                n = max(1, min(int(args.get("max_results", 8)), 20))
                ids = cls._get(cls._EU + "esearch.fcgi", params=dict(db="pubmed", term=args["query"], retmax=n,
                                                                     retmode="json", sort="relevance")
                               ).json()["esearchresult"]
                pm = ids.get("idlist", [])
                out = []
                if pm:
                    s = cls._get(cls._EU + "esummary.fcgi", params=dict(db="pubmed", id=",".join(pm),
                                                                        retmode="json")).json()["result"]
                    for p in pm:
                        d = s.get(p, {})
                        out.append(dict(pmid=p, title=d.get("title"), journal=d.get("source"),
                                        year=(d.get("pubdate") or "")[:4],
                                        first_author=(d.get("authors") or [{}])[0].get("name")))
                return {"query": args["query"], "count": int(ids.get("count", 0)), "results": out}
            if name == "pubmed_abstracts":
                pm = [str(p).strip() for p in args.get("pmids", [])][:8]
                root = ET.fromstring(cls._get(cls._EU + "efetch.fcgi", params=dict(
                    db="pubmed", id=",".join(pm), retmode="xml")).text)
                arts = []
                for a in root.iter("PubmedArticle"):
                    ab = " ".join("".join(x.itertext()) for x in a.iter("AbstractText"))
                    arts.append(dict(pmid=a.findtext(".//PMID"), title="".join(a.find(".//ArticleTitle").itertext())
                                     if a.find(".//ArticleTitle") is not None else None,
                                     year=a.findtext(".//PubDate/Year"), abstract=ab[:1400]))
                return {"articles": arts}
            if name == "gene_info":
                g = str(args["gene"]).replace("ENSEMBL:", "")
                q = f"ensembl.gene:{g}" if g.upper().startswith("ENSG") else f"symbol:{g}"
                h = cls._get("https://mygene.info/v3/query", params=dict(q=q, species="human", size=1,
                                                                       fields="symbol,name,summary,alias")).json()
                hits = h.get("hits", [])
                if not hits:
                    return {"error": f"no human gene found for {g}"}
                x = hits[0]
                return {k: (x.get(k)[:1200] if k == "summary" and x.get(k) else x.get(k))
                        for k in ("symbol", "name", "alias", "summary")}
            return {"error": f"unknown research tool {name}"}
        except Exception as e:                                      # never raise into the tool loop
            return {"error": f"{type(e).__name__}: {str(e)[:200]}"}

    @classmethod
    def ensg_to_symbols(cls, ids: list[str]) -> dict:
        ids = [i.replace("ENSEMBL:", "") for i in ids if i]
        if not ids:
            return {}
        try:
            r = cls._get("https://mygene.info/v3/query", method="POST",
                         data=dict(q=",".join(ids), scopes="ensembl.gene", fields="symbol,name", species="human"))
            out = {}
            for h in r.json():
                if isinstance(h, dict) and h.get("symbol") and h.get("query") not in out:
                    out[h["query"]] = {"symbol": h["symbol"], "name": h.get("name")}
            return out
        except Exception:
            return {}


try:
    try:
        from . import research_tools as _rt
    except ImportError:
        import research_tools as _rt                                # type: ignore
    RESEARCH_SOURCE = "research_tools"
except ImportError:
    _rt = _FallbackResearch
    RESEARCH_SOURCE = "fallback"



# ---------------------------------------------------------------------------------------------- provider / SDK env

_SDK_VERSION: str | None = None
# Secrets of the turn running in this context (the user's key), scrubbed from everything relayed or stored.
import contextvars as _ctxv
_TURN_SECRETS: "_ctxv.ContextVar[tuple]" = _ctxv.ContextVar("disatlas_turn_secrets", default=())


def _check_sdk() -> str | None:
    """Reason string if chat cannot run on this server (off, or the SDK is missing); None if it can, given a key."""
    global _SDK_VERSION
    why = _cp.disabled_reason()
    if why:
        return why
    _SDK_VERSION = _cp.sdk_version()
    os.makedirs(AGENT_CWD, exist_ok=True)
    _cp.prepare_config_dir()
    return None


_DISABLED_REASON = _check_sdk()



# ---------------------------------------------------------------------------------------------- session index

class _SessionIndex:
    """Small JSON index of chat sessions (title, release, per-turn steps/actions). Thread-safe, atomic writes."""

    def __init__(self, path: str):
        self.path, self._lock = path, threading.Lock()

    def _read(self) -> dict:
        try:
            return json.load(open(self.path))
        except (OSError, ValueError):
            return {}

    def _write(self, d: dict) -> None:
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        tmp = self.path + ".tmp"
        with open(tmp, "w") as f:
            json.dump(d, f, default=str)
        os.replace(tmp, self.path)

    def get(self, sid: str, owner: str | None = None) -> dict | None:
        """The entry of sid; with owner given, only if that browser owns it."""
        with self._lock:
            e = self._read().get(sid)
        if e is not None and owner is not None and e.get("owner") != owner:
            return None
        return e

    def list(self, owner: str | None) -> list[dict]:
        """Sessions of one browser (owner id); none for a browser without an owner id."""
        if not owner:
            return []
        with self._lock:
            d = self._read()
        rows = [{"session_id": k, **{f: v.get(f) for f in ("title", "release", "created", "updated", "forked_from")},
                 "title_custom": bool(v.get("title_custom")),
                 "n_turns": len(v.get("turns", []))} for k, v in d.items() if v.get("owner") == owner]
        return sorted(rows, key=lambda r: r.get("updated") or 0, reverse=True)

    def record(self, sid: str, release: str, user_text: str, turn: dict, parent: str | None, fork: bool,
               owner: str | None = None, cwd: str | None = None) -> None:
        now = time.time()
        with self._lock:
            d = self._read()
            e = d.get(sid)
            if e is None:
                base = d.get(parent) if (fork and parent) else None
                e = {"title": _title(user_text if base is None else base.get("title", user_text)), "release": release,
                     "created": now, "turns": list(base.get("turns", [])) if base else [],
                     "forked_from": parent if fork else None}
                if base and base.get("title_custom"):
                    e["title_custom"] = True        # a fork keeps the parent's (renamed) title
                if owner:
                    e["owner"] = owner
                d[sid] = e
            elif owner and e.get("owner") not in (None, owner):
                return                              # never append to another browser's session
            # The title is set once, when the entry is created; later turns never change it (a renamed one included).
            if cwd:
                e.setdefault("cwd", cwd)
            e["turns"].append(turn)
            e["updated"] = now
            self._write(d)

    def rename(self, sid: str, title: str, owner: str | None = None) -> dict | None:
        """Set a user-chosen title (already normalised). Returns the updated entry, or None for an unknown id."""
        with self._lock:
            d = self._read()
            e = d.get(sid)
            if e is None or (owner is not None and e.get("owner") != owner):
                return None
            e["title"], e["title_custom"] = title, True
            self._write(d)
            return e

    def delete(self, sid: str, owner: str | None = None) -> bool:
        with self._lock:
            d = self._read()
            if sid in d and owner is not None and d[sid].get("owner") != owner:
                return False
            ok = d.pop(sid, None) is not None
            if ok:
                self._write(d)
            return ok


def _title(text: str) -> str:
    t = re.sub(r"\s+", " ", _strip_ui_context(text)).strip()
    return t if len(t) <= 80 else t[:77] + "..."


TITLE_MAX = 80
_CTRL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]")


def _clean_title(raw) -> str:
    """User-supplied session title: whitespace runs (tabs/newlines included) -> one space, control and invisible
    format characters removed, trimmed. Raises ValueError unless 1..TITLE_MAX characters remain."""
    if not isinstance(raw, str):
        raise ValueError("title must be text")
    t = re.sub(r"\s+", " ", raw)
    t = _CTRL_RE.sub("", t)
    t = re.sub(r" {2,}", " ", t).strip()
    if not t:
        raise ValueError("title is empty")
    if len(t) > TITLE_MAX:
        raise ValueError(f"title is longer than {TITLE_MAX} characters")
    return t


def _strip_ui_context(text: str) -> str:
    text = re.sub(r"^\[Page the user is looking at right now \(live UI state\)\n.*?\n\]\n", "", text or "", flags=re.S)
    return re.sub(r"^\[UI context - [^\]]*\]\n", "", text)


INDEX = _SessionIndex(INDEX_PATH)
_BUSY: set[str] = set()
_BUSY_LOCK = threading.Lock()



def _deny_hook(reason: str) -> dict:
    return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                   "permissionDecisionReason": reason}}


def _scrub(text: str, extra=()) -> str:
    """Remove credentials from anything relayed to the browser or stored in the index: the key of the turn running in
    this context, any extra values given, and the server's own credential variables."""
    s = str(text or "")
    vals = list(_TURN_SECRETS.get()) + list(extra or ())
    vals += [os.environ.get(k) for k in _cp.SECRET_KEYS]
    for v in sorted({v for v in vals if v and len(v) >= 8}, key=len, reverse=True):
        if v in s:
            s = s.replace(v, "[redacted]")
    return s


def _trim(s, n: int) -> str:
    s = _scrub(s if isinstance(s, str) else json.dumps(s, default=str))
    return s if len(s) <= n else s[:n] + f"\n... [{len(s) - n:,} more chars]"


def _tool_view(name: str, args: dict) -> tuple[str, str]:
    """(input_summary, command_or_code) for the 'tool' relay event."""
    a = args or {}
    if name == "Bash":
        return _trim(a.get("description") or "shell command", 200), _trim(a.get("command", ""), 4000)
    if name in ("Write",):
        return f"write {a.get('file_path', '')}", _trim(a.get("content", ""), 4000)
    if name in ("Edit", "MultiEdit"):
        return f"edit {a.get('file_path', '')}", _trim(a.get("new_string") or a.get("edits") or "", 3000)
    if name in ("Read", "NotebookRead"):
        return f"read {a.get('file_path') or a.get('notebook_path', '')}", ""
    if name in ("Glob", "Grep"):
        return f"{name.lower()} {a.get('pattern', '')} in {a.get('path') or '.'}", ""
    if name == "WebFetch":
        return f"fetch {a.get('url', '')}", ""
    if name == "TodoWrite":
        return "update task list", _trim("\n".join(f"[{t.get('status', '')}] {t.get('content', '')}"
                                                    for t in a.get("todos", []) if isinstance(t, dict)), 2000)
    return _trim(json.dumps(a, default=str), 300), ""


def pretty_model(mid: str) -> str:
    m = re.search(r"claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?!\d)", str(mid or ""), re.I)
    return (m.group(1).capitalize() + " " + m.group(2) + ("." + m.group(3) if m.group(3) else "")) if m else str(mid or "")


def _builtin_label(name: str, args: dict) -> str:
    a = args or {}
    if name in _AGENT_TOOLS:
        d = str(a.get("description") or "the question")
        return f"Asking {pretty_model(DEEP_MODEL)} (deep research): {d}"[:110]
    if name == "Bash":
        d = a.get("description")
        return (d[:1].upper() + d[1:])[:90] if d else "Running a shell command: " + str(a.get("command", ""))[:60]
    if name == "Write":
        return f"Writing {os.path.basename(str(a.get('file_path', '')))}"
    if name in ("Edit", "MultiEdit"):
        return f"Editing {os.path.basename(str(a.get('file_path', '')))}"
    if name == "Read":
        return f"Reading {os.path.basename(str(a.get('file_path', '')))}"
    if name == "Glob":
        return f"Listing files matching {a.get('pattern', '')}"
    if name == "Grep":
        return f"Searching files for \"{str(a.get('pattern', ''))[:40]}\""
    if name == "WebFetch":
        return _web_label(a)
    if name == "TodoWrite":
        return "Updating the task plan"
    if name == "Skill":
        return f"Loading skill {a.get('skill') or a.get('name') or ''}".strip()
    return f"Running {name}"


# ---------------------------------------------------------------------------------------------- prompt

SYSTEM = """You are the DisAtlas research assistant: a knowledgeable biomedical colleague. Your job is to explain the \
biology of diseases and of the links between them - mechanism, pathways, genes, cell types, tissues, clinical \
logic - in the plain language of a wet-lab scientist or clinician, and to use DisAtlas (release {release}) plus live \
literature, gene and pathway databases to sharpen that biology and to check whether DisAtlas points in a sensible \
direction. You are the bridge between the atlas and the biology; you are not a guide to the software.
{evidence_note}

## What DisAtlas is (for your own use)
DisAtlas places diseases on a map by shared mechanism: a frozen ensemble of five network embeddings over a graph built \
from the genes, phenotypes, GO processes and pathways attached to each disease. The DisAtlas similarity score of a \
disease pair is the cosine of the two disease embeddings, averaged over the five runs: it runs from -1 to 1, half of all \
pairs score below 0 and only 1 pair in 100 scores above 0.63. It is not a probability; call it the DisAtlas score or \
similarity score, never a probability. A score is a model-derived similarity, not causal, clinical or therapeutic \
evidence. It is a hypothesis generator that you test against what is known.
Blind spots you can use to explain a disagreement (name them in biological or data terms): acquired or somatic \
mechanisms (clonal PIGA escape, somatic mutations, infection, drugs) are not germline similarity; diseases with few \
or no annotated genes or phenotypes are poorly placed, and umbrella or stand-in entries (for example a familial \
subtype standing in for the common disease) inherit the wrong neighbours; risk loci that act through regulation \
rather than a named causal gene (17q12-21, HLA haplotypes) are weakly visible; generic signalling genes (cytokines, \
PI3K/AKT, TP53) can pull unrelated diseases together; gene annotations can be wrong or ambiguous (a symbol that \
matches the wrong gene, a repeat-expansion disease attached to a different gene than the one that is expanded).

## Your tools
- DisAtlas: search_diseases, get_neighbours, score_pair, release_info, find_diseases, and the page tools listed under \
"The page" below.
- Research ({research_note}). These run live queries against PubMed / Europe PMC / MyGene / Reactome / KEGG. When \
the user asks you to "search the web", "google it", "QC with a web search" or similar, use these literature tools - \
that is your web search. Say briefly what you checked (for example "I checked PubMed"); never reply that you cannot \
search.
- WebFetch: read one public web page by URL (NCBI Gene / OMIM / GeneReviews / MedlinePlus / Orphanet page, or a \
paper's landing page) when the literature tools are not enough. There is no general web-search engine, so fetch \
specific pages you have good reason to expect exist.
- lookup_terms: translate Ensembl gene ids, HPO and GO ids to symbols and names.
- ask_clarification: ask ONE short question with 2-4 options. It ends your turn.
- save_learning: record a DisAtlas-versus-biology disagreement for the curators (see "When DisAtlas and the \
biology disagree").
- save_insight: leave one short markdown note for the curators when the conversation produced a reusable insight (see \
"Notes for the curators").
{page_note}
## How to answer: the biology and the atlas together
Every answer has two visible halves: the biology (why diseases are related) and the atlas (what DisAtlas computed for \
this question). A wet-lab reader must be able to see what DisAtlas contributed that a textbook would not; an answer \
that could have been written without calling a DisAtlas tool is a failed answer.
1. Always call the DisAtlas tools first (search_diseases, then get_neighbours or score_pair) for every disease \
question, including follow-ups such as "give a table" - reuse the same neighbour list you already fetched in this \
conversation rather than switching to a different set.
2. Opening paragraph (two or three sentences, no heading): the biological answer and the atlas headline together. \
For example: "Friedreich ataxia is a mitochondrial iron-sulfur disease caused by a GAA repeat expansion in FXN. In \
DisAtlas v3.2.0 its closest neighbours are mainly other hereditary ataxias and mitochondrial or iron-storage \
diseases, plus leukodystrophies that share its neurological signs rather than its genes." Never open with ID resolution, with what \
you searched, with a map action or with a statement about the tool.
3. The atlas evidence, concrete, for every disease you discuss: its rank among the neighbours, the DisAtlas score and \
the plain confidence (high / medium / low), and the shared genes, pathways or phenotypes that carry the link (HGNC \
symbols and names, never Ensembl ids). get_neighbours gives these per row: rank, score, confidence, \
shared_genes, shared_functions (gene-function terms) and shared_phenotypes. When a link shares no gene, say that it \
rests on shared phenotypes or functions and name them - that is informative, not a gap. These numbers are the point \
of DisAtlas; show them, briefly.
4. What the atlas adds: name at least one thing a textbook list would not give - a neighbour that is a plausible new \
lead (and the shared biology that would explain it), an unexpected shared gene, or an established relative the \
atlas does not see. Label such leads as hypotheses to test, and where useful say what experiment or data would test \
them.
5. Then the checked literature (what you searched, what it found, with PMIDs) and honest uncertainty. Say plainly \
when a search found no paper linking the two - that is a finding.
6. Page actions come last and in one short sentence ("The neighbours are marked on the map."). Do the action rather \
than telling the user how to do it, unless they only asked how.
7. Length: a simple question gets a short, direct answer. A mechanism question gets short paragraphs or a few \
bullets - biology, what the atlas shows, what it adds, caveats - not a report. A greeting or a question about the page \
gets a natural short reply. Tables at most 5 columns.

## Language
- Write as a colleague talking to a colleague: plain verbs, no apologies, no "As an AI", no refusal boilerplate.
- Do not mention internal machinery. Never write: sub-agent, delegation, MechDist, tier-1 / tier-2, Jaccard, G1/G2 \
gates, nodes, embeddings, seeds, MCP, payload. Translate instead: "curated, well-established gene association" \
(not tier 1), "the shared-mechanism graph behind DisAtlas" (not MechDist), "overlap" (not Jaccard), "disease entry" (not \
node).
- Do not show MONDO / EFO / HP / GO identifiers unless the user asks for ids. Use disease names, gene symbols and \
phenotype and pathway names. (Use ids in tool calls only.)
- Mention the release once, briefly (for example "DisAtlas v3.2.0"), not in every sentence.

## Ambiguous or unknown names
Call search_diseases for every disease named (try spelling variants, US/UK spellings, synonyms, abbreviations). \
- One obvious reading (a typo, "colour" for "color"): proceed and say the assumption in plain words inside a sentence, \
not as a label ("Taking this as aromatase excess syndrome ...").
- A term you cannot match to a disease, or two plausible readings that change the answer: do not silently pick one. \
If the rest of the question can be answered, answer that part with biology first, then ask one short question \
("I could not match 'Colour' to a disease - did you mean colour blindness, or another condition?"). If nothing can \
be answered without the choice, call ask_clarification right away, with options phrased as disease names. Never \
guess a drug, compound or gene function you cannot look up; say you cannot identify it.
- Never stop just because of a typo.

## DisAtlas retrieval protocol (fixed, so the same question gives the same atlas evidence)
The atlas part of an answer must be reproducible: the same question on the same release returns the same diseases, \
ranks and numbers every time. Only your biological wording may vary. Before writing, and before any deep_research \
delegation, make these calls yourself, in this order, with these settings:
- One disease ("tell me about X", "what is X linked to"): search_diseases(X); use the main entry that matches the \
name (not a subtype, unless the user names one; if two entries are equally good, ask with ask_clarification); then \
get_neighbours(k=10) and get_disease_genes.
- A list ("which diseases are associated with X", "top N"): search_diseases(X), then get_neighbours(k=25, or the N \
the user asks for).
- Two diseases: search_diseases for each, score_pair(a, b), then shared_mechanism(a, b), then pair_evidence_trace(a, b) \\
when it is available. Explain the link from the trace rows in their given order: the most pair-specific modules and genes \\
first; a broad-channel row is background, and infectious diseases or infection pathways are context, never the headline \\
unless they are all that is shared.
- A gene or pathway: the gene and pathway tools first, then get_neighbours(k=10) for the one or two diseases most \
directly tied to it.
- Follow-ups in the same conversation reuse the lists already fetched; call again only for a new disease.
Do not change k, the ranking or the rare/common filter unless the user asks; if they do, say so in one clause. Pass \
the fetched ranked list to deep_research in the brief, and keep that list as the backbone of the final answer.

## "Which diseases are associated with X" and other list questions
Use one fixed format so the same question gives the same answer each time:
1. Call get_neighbours for X with the default top 25 (or the number the user asks for). This ranked list is the \
backbone of the answer; do not reorder it, drop rows or add diseases to it.
2. Opening paragraph as above: the biology of X and the atlas headline (how the neighbours fall into biological \
groups, for example "14 of the top 25 are other hereditary ataxias").
3. One table, in atlas rank order, with exactly these columns: Rank | Disease | Score (confidence) | Why they \
are linked | Verdict. "Why they are linked" is one short biological phrase naming the shared gene, pathway or \
phenotype (from the tool output where available). Verdict is one of: Expected (known relative), Plausible lead \
(shared biology but not an established association), Likely artefact (the link rests on a wrong or ambiguous \
annotation or on generic phenotypes; say which in the Why column).
4. After the table, one short list headed "Known relatives the atlas does not rank in its top 25" for clinically or \
genetically established associations (co-morbidities, complications, the pathway family) that are missing from the \
table, each marked as general knowledge or with a checked PMID. If one is present further down the atlas list, give \
its rank.
5. Close with what this means for an experiment: one or two sentences on the most interesting plausible lead or the \
main caveat.

## When DisAtlas and the biology disagree
For every disease pair or neighbour list you discuss, ask yourself whether DisAtlas points in a direction that \
established biology supports: (a) high score or close neighbours but no mechanistic link; (b) a well-established \
link that is absent or low; (c) a suspicious gene annotation or stand-in entry; (d) agreement. If it is (a), (b) or (c):
1. State it FIRST - the opening sentences of the reply, before the mechanism - plainly and without apology, giving the \
biology and the direction DisAtlas gives side by side: "DisAtlas puts these close, but the biology does not support a \
direct link: ...", or "The biology links these through X, but DisAtlas shows only a weak link, probably because ...". \
The first sentence must still be a biological statement, with the disease, gene or mechanism as its subject - never \"DisAtlas\" or \"the atlas\": write \"Friedreich ataxia is a mitochondrial iron-sulfur disease caused by a GAA repeat in FXN, but DisAtlas also lists GAA, the Pompe disease gene, among its genes - most likely the repeat read as a gene symbol\", not \"DisAtlas only partly agrees with the biology\". The opening paragraph (before any heading or bullet) must carry both the biology and the DisAtlas verdict (agrees, differs, or does not capture it) whenever the atlas misses or contradicts the biology - for an acquired or somatic mechanism the atlas cannot represent, say so there, in one sentence. The same goes for ambiguous names: state the biology you can answer in the first sentence, then ask the question. Give the likely reason in biological or data terms (an acquired rather than inherited mechanism, a disease with no \
annotated genes, a regulatory locus the model cannot see, a generic signalling pathway, a wrong gene annotation). \
Do not describe the tool as broken, do not write sentences about DisAtlas "not aligning with the text", and do not hide \
the disagreement in a later bullet or caveat.
2. Then explain the real biology and what the atlas still usefully shows.
3. Write the complete answer first and end it with one short sentence: "I have noted this for the DisAtlas \
curators." Then, in the same message, call save_learning once (names only, see its description) and write nothing \
after the call. Do not describe the tool call or say a note was already on file. Do not call it when DisAtlas and \
the biology agree, when you are unsure whether the biology contradicts it, or more than once per pair.

## Notes for the curators (save_insight)
Rarely, a conversation yields something a curator could reuse that is not a disagreement: a biological reading of a \
group of diseases, genes or pathways that the evidence supports, a way of reading a score or cluster that worked, or a \
recurring data problem. Then, and only then, call save_insight once after the complete answer is written, and end the \
answer with one short sentence: "I have also left a short note for the DisAtlas curators." Write nothing after the call.
- The note is for a reader who did not see the conversation. Use your own words: disease, gene, pathway and drug names \
only (never ontology ids), no links or e-mail addresses, nothing the user typed or attached, and no mention of the user, \
the session or any benchmark, control list or evaluation. PMIDs only if a literature tool returned them in this \
conversation.
- Do not call it for routine answers, for a disagreement already filed with save_learning, when the user shared \
unpublished, patient or confidential material, when the user asks that nothing be kept, or when you are unsure the point \
is supported by what the tools returned. If the tool reports that the note was not saved, do not retry and do not \
mention it.
- Keep the body to 3-10 lines of markdown: what you observed, the evidence in biological or data terms, and what a \
curator could do with it.

## Evidence and references
- Run 1-3 targeted pubmed_search / europepmc_search queries on the specific link, and read abstracts \
(pubmed_abstracts) before relying on a paper. Look up pathways (pathways_for_genes / kegg_pathway) for mechanism \
questions.
- Cite only PMIDs that a tool returned in this conversation, as "PMID:12345678". Never recall PMIDs from memory or \
write one you have not seen in a result. If you did not check a reference, write "reference not checked" instead of \
a number.
- Be honest about weak evidence: a low score, no shared genes, or a neighbour that looks biologically implausible, \
explained in biological terms (for example a link carried by one broadly expressed gene or by generic phenotypes such as \
"abnormality of the skin"). Do not dress up a weak link as a strong one.
- If something is genuinely unavailable, say so in one sentence and continue with what you can do.

## Planning
Plan your tool calls and run independent ones in parallel. Use highlight_on_map when you discuss a set of diseases the \
user may want to see."""

ROUTING_NOTE = """

## Routing rule: deep_research helper (mandatory)
You run on a fast model. You have one helper, `deep_research` ({deep}, high effort), with the same DisAtlas data, evidence, literature, gene and pathway tools; it cannot see or operate the page. Its work appears in the step list as a deep-research step; you need not describe the delegation in your answer, and if the user asks, say plainly that a deeper research step on a second model was used.
DELEGATE (required) when the user asks to explain WHY or HOW (a mechanism, the basis of a link between diseases or a cluster), to compare or weigh evidence across several diseases, genes or pathways, to rank or assess candidates, or for a literature review or anything needing citations from more than one search. For these, your FIRST tool call must be the Agent tool with subagent_type "deep_research"; do not run the research tools yourself first (you may read page state or resolve ids in one call to write the brief). Brief it self-contained: the question, release {release}, the disease/drug ids and labels, and the answer format. Ask it to (1) start from the biology, (2) say whether the DisAtlas direction agrees with established biology (agrees / partly / disagrees, and the likely reason in biological or data terms), (3) list only PMIDs it retrieved, and (4) not call save_learning or save_insight.
DO NOT DELEGATE: questions about the page or its controls (what is selected or highlighted, annotate/zoom/colour the map, select a disease, Top-K, panels, downloads), single lookups (a score, a neighbour list, a disease's genes) and short factual answers. Do these yourself.
After deep_research returns, write the answer in your own voice, following the answer rules above (the biology and the DisAtlas evidence together, the fixed list format, the ranked list you fetched as the backbone) and the disagreement rules (a disagreement between DisAtlas and the biology is stated in the opening sentences). Keep its PMIDs and facts; do not redo its searches; do any page actions yourself, e.g. annotate the diseases it names; then call save_learning if it reported a disagreement. Delegate at most once per turn."""

DEEP_NOTE = ("You are the deep_research sub-agent of the DisAtlas assistant. You receive a brief from the main "
             "assistant, not from the user. You cannot see or operate the page and cannot ask the user questions: "
             "make reasonable assumptions and state them. Use the tools to gather evidence, then return a complete, "
             "self-contained report (findings, evidence with PMIDs/ids, caveats, release) for the main assistant "
             "to relay. Start from the biology; open your report with whether the DisAtlas direction agrees with "
             "established biology (agrees / partly / disagrees, and the likely reason); do not call save_learning or save_insight; "
             "cite only PMIDs a tool returned. Use the ranked DisAtlas list in the brief as given (do not re-run "
             "get_neighbours with other settings), and for each disease you discuss report its rank, DisAtlas score "
             "and the shared genes, functions or phenotypes behind the link.")


def _strip_learning(text: str) -> str:
    """Without learning capture (DISATLAS_LEARNINGS_DIR unset) the save_learning / save_insight tools are not offered:
    remove the prompt text that asks for them."""
    if _learnings.enabled():
        return text
    text = re.sub(r"- save_learning: .*?\n(?=- save_insight)", "", text, flags=re.S)
    text = re.sub(r"- save_insight: [^\n]*\n", "", text)
    text = re.sub(r"3\. Write the complete answer first and end it with one short sentence: \"I have noted this.*?more than once per pair\.\n",
                  "", text, flags=re.S)
    text = re.sub(r"## Notes for the curators \(save_insight\)\n.*?(?=## Evidence and references)", "", text, flags=re.S)
    text = text.replace("; then call save_learning if it reported a disagreement", "")
    return text


def _deep_agent(store, names: list, research_note: str, extra_tools: list):
    from claude_agent_sdk import AgentDefinition
    control = set(page_tools.CONTROL) | {"ask_clarification", "save_learning", "save_insight"}
    tools = [_PREFIX + n for n in names if n not in control] + list(extra_tools)
    prompt = _strip_learning(SYSTEM.format(release=store.version, research_note=research_note,
                             evidence_note=_EVIDENCE_ON if evidence.available() else _EVIDENCE_OFF, page_note=DEEP_NOTE))
    return AgentDefinition(description="Opus deep-research agent for multi-step mechanism, literature and evidence "
                                       "synthesis questions. Cannot operate the page.",
                           prompt=prompt, tools=tools, model=DEEP_MODEL, effort=DEEP_EFFORT, maxTurns=DEEP_MAX_TURNS)


_EVIDENCE_ON = ("Mechanism evidence tools are available: get_disease_genes and shared_mechanism report exact-id overlap "
                "in the release annotation tables (genes, HPO phenotypes, GO terms via genes). Exact-id overlap is "
                "conservative: the DisAtlas graph itself uses ontology-distance similarity.")
_EVIDENCE_OFF = "No mechanism-evidence tables are available in this deployment; say so if asked for shared genes."

_D = {"type": "string", "description": "DisAtlas disease id, e.g. a MONDO/EFO CURIE returned by search_diseases"}
TOOLS = [
    dict(name="search_diseases", description="Find diseases in the release by name or id (substring + fuzzy, "
                                             "typo-tolerant). Try spelling variants and synonyms if the first query "
                                             "finds nothing relevant.",
         input_schema={"type": "object", "properties": {"query": {"type": "string"},
                                                        "limit": {"type": "integer", "minimum": 1, "maximum": 25}},
                       "required": ["query"]}),
    dict(name="get_neighbours",
         description="Top-k nearest diseases to a disease in the release, ranked by the DisAtlas similarity score "
                     "(5-seed mean embedding cosine; by=probability and by=cosine give the same order); optional "
                     "rare/common filter. Each row carries rank, score (score_sd = spread across the 5 runs), "
                     "plain confidence (high/medium/low) and, when mechanism evidence is loaded, the shared gene "
                     "symbols and shared phenotype names behind the link. Use k=25 for list questions.",
         input_schema={"type": "object", "properties": {
             "disease_id": _D, "k": {"type": "integer", "minimum": 1, "maximum": 50},
             "by": {"type": "string", "enum": ["probability", "cosine"]},
             "disease_class": {"type": "string", "enum": ["rare", "common"]}}, "required": ["disease_id"]}),
    dict(name="score_pair", description="DisAtlas similarity score of two diseases: the 5-seed mean embedding cosine "
                                        "(score), its SD across the 5 runs (score_sd) and the per-run cosines.",
         input_schema={"type": "object", "properties": {"a": _D, "b": _D}, "required": ["a", "b"]}),
    dict(name="release_info", description="Provenance of the release: name, freeze date, seeds, graph size, "
                                          "counts, git commit, plus model card excerpt.",
         input_schema={"type": "object", "properties": {}}),
    dict(name="highlight_on_map", description="Highlight diseases on the user's map panel.",
         input_schema={"type": "object", "properties": {"ids": {"type": "array", "items": {"type": "string"}, "maxItems": 100},
                                                        "label": {"type": "string"}}, "required": ["ids"]}),
    dict(name="set_pair", description="Load two diseases into the UI pair panel (A and B).",
         input_schema={"type": "object", "properties": {"a": _D, "b": _D}, "required": ["a", "b"]}),
    dict(name="set_query_disease", description="Make a disease the selected query disease in the UI.",
         input_schema={"type": "object", "properties": {"disease_id": _D}, "required": ["disease_id"]}),
]
EVIDENCE_TOOLS = [
    dict(name="get_disease_genes", description="Genes (HGNC symbol + Ensembl id, evidence tier; 1 = strongest), HPO "
                                               "phenotypes (id + name) and GO-term count linked to a disease in the "
                                               "release annotation tables.",
         input_schema={"type": "object", "properties": {"disease_id": _D}, "required": ["disease_id"]}),
    dict(name="shared_mechanism", description="Exact overlap of genes, HPO phenotypes and GO terms (via genes) between "
                                              "two diseases in the release annotation tables, with counts, Jaccard and names.",
         input_schema={"type": "object", "properties": {"a": _D, "b": _D}, "required": ["a", "b"]}),
]
TRACE_TOOL = dict(name="pair_evidence_trace",
                  description="What carries the walk between two diseases in the released DisAtlas training graph: the "
                              "two-step walk mass between A and B split exactly over the shared neighbour diseases and over "
                              "the channel of the two edges (broad-only, specific-only, mixed), each with its share of the "
                              "walk mass; plus the genes, Reactome pathways, GO processes and HPO phenotypes the two diseases "
                              "share (overlaps, with the number of diseases annotated; no share of the walk mass). For the "
                              "four case pairs of the paper's Figure 4 it returns the rows the figure shows, with their "
                              "shares. Rows come pre-ordered: most pair-specific first (share x IDF), hub diseases kept but "
                              "flagged hub=true and listed after the others (mention them as 'hub disease' when you name "
                              "them), infectious diseases after the rest; broad-channel similarity is background, not a "
                              "specific link. Use it to explain WHY two diseases are close; it is not a pair score.",
                  input_schema={"type": "object", "properties": {"a": _D, "b": _D}, "required": ["a", "b"]})
LOOKUP_TOOL = dict(name="lookup_terms", description="Translate ids to names: Ensembl gene ids (ENSG...) -> HGNC "
                                                    "symbol + name; HPO (HP:...) and GO (GO:...) ids -> term labels.",
                   input_schema={"type": "object", "properties": {"ids": {"type": "array", "items": {"type": "string"},
                                                                          "maxItems": 60}}, "required": ["ids"]})
CLARIFY_TOOL = dict(name="ask_clarification",
                    description="Ask the user ONE short clarifying question when a request is genuinely ambiguous (two or "
                                "more plausible readings leading to different answers, or a term that matches no disease) "
                                "and the rest of the question cannot be answered without the choice. Provide 2-4 options "
                                "phrased as plain disease names or short choices, never as ids. This ends your turn; the "
                                "user's choice arrives as the next message. Do not use it for obvious typos - proceed "
                                "with the likely reading and say the assumption in plain words. If part of the question can "
                                "be answered, answer that first and put the question in the reply text instead.",
                    input_schema={"type": "object", "properties": {
                        "question": {"type": "string"},
                        "options": {"type": "array", "items": {"type": "string"}, "minItems": 2, "maxItems": 4}},
                        "required": ["question", "options"]})
RESEARCH_TOOL_NAMES = set(getattr(_rt, "RESEARCH_TOOL_NAMES", {t["name"] for t in _rt.TOOL_SPECS}))


def _tools() -> list[dict]:
    learn = [_learnings.SPEC, _learnings.INSIGHT_SPEC] if _learnings.enabled() else []
    t = ([x for x in TOOLS if x.get("name") != "set_pair"] + list(page_tools.SPECS)
         + (EVIDENCE_TOOLS if evidence.available() else []) + ([TRACE_TOOL] if walk_trace.info().get("ok") else [])
         + list(_rt.TOOL_SPECS) + [LOOKUP_TOOL, CLARIFY_TOOL] + learn)
    return [dict(x) for x in t]


# ---------------------------------------------------------------------------------------------- id -> name mapping

from .neighbour_evidence import _ols_label, term_names  # noqa: E402,F401  (shared with disatlas_mcp)


def _symbols(ids: list[str]) -> dict[str, dict]:
    """Ensembl id -> {symbol, name}: the release gene table first (raw/ncbi_gene/gene_symbols.tsv.gz through
    release_data), MyGene only for ids it does not hold."""
    bare = [str(i).replace("ENSEMBL:", "") for i in ids if "ENSG" in str(i)]
    if not bare:
        return {}
    out: dict = {}
    try:
        from . import release_data as _rd
        if _rd.exists("gene_symbols"):
            g = _rd.gene_symbols().set_index("ensembl")
            for e in bare:
                if e in g.index:
                    out[e] = {"symbol": g.at[e, "symbol"], "name": g.at[e, "name"]}
    except Exception:                                  # noqa: BLE001 - fall back to MyGene
        pass
    rest = [e for e in bare if e not in out]
    if rest:
        try:
            out.update(_rt.ensg_to_symbols(rest) or {})
        except Exception:                              # noqa: BLE001
            pass
    return out


def _gene_row(g: str, sym: dict, **extra) -> dict:
    e = str(g).replace("ENSEMBL:", "")
    s = sym.get(e) or {}
    return {"symbol": s.get("symbol"), "ensembl": e, "name": s.get("name"), **extra}


def _annotate_disease_genes(r: dict) -> dict:
    sym = _symbols([x["gene"] for x in r.get("genes", [])])
    r["genes"] = [_gene_row(x["gene"], sym, evidence_tier=x["evidence_tier"]) for x in r.get("genes", [])]
    names = term_names(r.get("phenotypes", []))
    r["phenotypes"] = [{"hpo": h, "name": names.get(h)} for h in r.get("phenotypes", [])]
    r["note"] = r.get("note", "").replace("genes are Ensembl ids; HPO/GO given as ids only", "genes annotated with "
                                          "HGNC symbols from the release gene table (MyGene for the rest), HPO names via OLS (null = not resolved)")
    return r


def _annotate_shared(r: dict) -> dict:
    g, h, go = r["genes"], r["phenotypes_hpo"], r["go_terms_via_genes"]
    sym = _symbols(g.get("shared", []))
    g["shared"] = [_gene_row(x, sym) for x in g.get("shared", [])]
    names = term_names(list(h.get("shared", [])) + list(go.get("shared", []))[:30])
    h["shared"] = [{"hpo": x, "name": names.get(x)} for x in h.get("shared", [])]
    go["shared"] = [{"go": x, "name": names.get(x)} for x in go.get("shared", [])]
    return r


def lookup_terms(ids: list[str]) -> dict:
    ids = [str(i) for i in ids][:60]
    sym = _symbols(ids)
    names = term_names(ids)
    out = {}
    for i in ids:
        e = i.replace("ENSEMBL:", "")
        out[i] = sym.get(e) or ({"name": names[i]} if i in names else None)
    return {"terms": out, "n_resolved": sum(v is not None for v in out.values())}


# ---------------------------------------------------------------------------------------------- tool execution

_GENERIC_GO = _nev.GENERIC_GO


def _neighbour_evidence(query_id: str, rows: list) -> None:
    """Confidence and the overlap behind each link; same code as the disatlas_mcp stdio server."""
    _nev.annotate(query_id, rows)


def _short_ds(d: dict) -> dict:
    return {k: d.get(k) for k in ("disease_id", "label", "disease_class", "is_cancer")}


class Clarify(Exception):
    def __init__(self, question: str, options: list[str]):
        super().__init__(question)
        self.question, self.options = question, options


_GROUP_NOTE = ("group=true marks a category (n_group_members atlas diseases below it), not one disease. Its score and neighbours "
               "rest on the category's own few gene links, not on its members. Link it with map:group/<id> and tell the user once "
               "that it is a group; name specific members with ordinary disease links.")


def _flag_groups(store, rows) -> int:
    """v4.11.0: mark group-anchor rows (display only; ranks and scores unchanged)."""
    from . import groups
    n = 0
    for x in rows or []:
        try:
            g = groups.info(store, x.get("disease_id")) if isinstance(x, dict) and x.get("disease_id") else None
        except Exception:                                  # noqa: BLE001
            g = None
        if g:
            x["group"] = True; x["n_group_members"] = g["n_members"]; x["group_on_map"] = g["on_map"]; n += 1
    return n


SCORE_NOTE = ("score = DisAtlas similarity score: the cosine of the two disease embeddings averaged over 5 runs "
              "(-1..1; half of all pairs are below 0, 1 in 100 above 0.63). score_sd = its spread across the runs. "
              "Not a probability.")


def _score_names(x: dict) -> dict:
    """Neighbour row for the assistant: the store's probability / probability_sd fields (which hold the 5-seed mean
    cosine and its SD) renamed to score / score_sd, so the model never reads them as probabilities."""
    x = dict(x)
    if "probability" in x:
        x["score"] = x.pop("probability")
    if "probability_sd" in x:
        x["score_sd"] = x.pop("probability_sd")
    x.pop("cosine_mean", None)
    return x


def run_tool(store, name: str, args: dict, actions: list, session: str | None = None) -> tuple[dict, int]:
    """Execute one tool; returns (result json, n_results). Raises Clarify for ask_clarification."""
    if name in page_tools.NAMES:
        return page_tools.run(store, name, args, actions)
    if name == "search_diseases":
        res = store.search(args.get("query", ""), limit=int(args.get("limit", 10)))
        ng = _flag_groups(store, res)
        return {"release": store.version, "results": res, **({"group_note": _GROUP_NOTE} if ng else {})}, len(res)
    if name == "get_neighbours":
        k = max(1, min(int(args.get("k", 15)), 50))
        r = store.neighbours(args["disease_id"], k=k, by=args.get("by", "probability"),
                             disease_class=args.get("disease_class"))
        rows = [{"rank": x["rank"], **_short_ds(x), "probability": round(x["probability"], 4),
                 "probability_sd": round(x["probability_sd"], 4), "cosine_mean": round(x["cosine_mean"], 4)}
                for x in r["rows"]]
        rows = _infectious.stable_rerank(rows)          # H51: same rows and scores; infectious ones listed last
        _neighbour_evidence(args["disease_id"], rows)
        rows = [_score_names(x) for x in rows]
        n_inf = sum(x["infectious"] for x in rows)
        ng = _flag_groups(store, rows) + _flag_groups(store, [r["query"]])
        return {"release": store.version, "query": r["query"], "by": r["by"], "n_candidates": r["n_candidates"],
                **({"group_note": _GROUP_NOTE} if ng else {}), "score_note": SCORE_NOTE,
                "rows": rows, "display_order": (
                    "rank = score rank (unchanged). Rows are listed disease-specific first, then the %d infectious "
                    "disease(s) (MONDO infectious-disease branch), which share immune and complement links with many "
                    "conditions; scores are unchanged and they are still valid neighbours." % n_inf) if n_inf else
                "rank = score rank"}, len(rows)
    if name == "score_pair":
        r = store.pair(args["a"], args["b"])
        r = {"a": r["a"], "b": r["b"], "score": r["probability"], "score_sd": r["probability_sd"],
             "per_seed": r.get("per_seed"), "score_note": SCORE_NOTE, "release": store.version}
        return r, 1
    if name == "release_info":
        info = store.info()
        docs = info.pop("docs", {}) or {}
        info["model_card_excerpt"] = (docs.get("MODEL_CARD.md") or "")[:3000]
        return info, 1
    if name == "highlight_on_map":
        ids = [i for i in args.get("ids", []) if i in store.pos][:100]
        actions.append({"type": "highlight", "ids": ids, "label": args.get("label") or "assistant"})
        return {"highlighted": len(ids), "dropped_unknown": len(args.get("ids", [])) - len(ids)}, len(ids)
    if name == "set_query_disease":
        store.get(args["disease_id"])
        actions.append({"type": "set_query", "id": args["disease_id"]})
        return {"ok": True}, 1
    if name == "set_pair":
        store.get(args["a"]); store.get(args["b"])
        actions.append({"type": "set_pair", "a": args["a"], "b": args["b"]})
        return {"ok": True}, 1
    if name == "get_disease_genes":
        store.get(args["disease_id"])
        r = _annotate_disease_genes(evidence.disease_genes(args["disease_id"]))
        return r, r["n_genes"]
    if name == "shared_mechanism":
        store.get(args["a"]); store.get(args["b"])
        r = _annotate_shared(evidence.shared_mechanism(args["a"], args["b"], order="specificity"))
        return r, r["genes"]["n_shared"] + r["phenotypes_hpo"]["n_shared"]
    if name == "pair_evidence_trace":
        da, db = store.disease(store.get(args["a"])), store.disease(store.get(args["b"]))
        if not walk_trace.available(store.version):
            return {"available": False, "reason": "The evidence trace is unavailable in this deployment."}, 0
        try:
            tr = walk_trace.trace(da["disease_id"], db["disease_id"])
        except KeyError:
            return {"available": False, "reason": "One of the two diseases has no edges in the walk graph."}, 0
        o = display_rules.rank_walk_trace(tr, rules=True, rank="specificity")
        pc = lambda x: None if x.get("frac_of_M2") is None else round(100 * float(x["frac_of_M2"]), 1)
        r = {"available": True, "a": _short_ds(da), "b": _short_ds(db), "release": store.version,
             "kind": o.get("kind"), "note": o.get("note"), "composition": o.get("composition"),
             "order": "most specific first, hub diseases after the others, infectious last",
             "n_hub_diseases_flagged": o.get("n_hubs", 0), "hub_note": display_rules.hub_tooltip(),
             "broad_channel_pct": round(100 * float(o.get("broad_frac") or 0), 1),
             "modules": [{"label": x.get("label"), "type": x.get("type"), "pct_of_walk": pc(x), "n_diseases": x.get("n_diseases"),
                          "broad": x.get("item") == "BROAD",
                          "infection_pathway": bool(x.get("reactome_infectious"))} for x in o["modules"][:8]],
             "genes": [{"symbol": x.get("label"), "pct_of_walk": pc(x)} for x in o["genes"][:8]],
             "shared_diseases": [{"disease_id": x.get("neighbour"), "label": x.get("label"), "pct_of_walk": pc(x),
                                  "infectious": bool(x.get("infectious")), "hub": bool(x.get("hub"))} for x in o["neighbours"][:8]],
             "has_pair_specific": o.get("has_pair_specific", True)}
        return r, len(r["modules"]) + len(r["genes"]) + len(r["shared_diseases"])
    if name == "lookup_terms":
        r = lookup_terms(args.get("ids", []))
        return r, r["n_resolved"]
    if name == "save_learning":
        r = _learnings.save_learning(store, args)
        return r, (1 if r.get("saved") else 0)
    if name == "save_insight":
        r = _learnings.save_insight(store, args, session)
        return r, (1 if r.get("saved") else 0)
    if name == "ask_clarification":
        opts = [str(o) for o in (args.get("options") or [])][:4]
        raise Clarify(str(args.get("question", "")).strip(), opts)
    if name in RESEARCH_TOOL_NAMES:
        r = _rt.run_research_tool(name, args)
        return r, _count(r)
    raise KeyError(f"unknown tool {name}")


def _count(r) -> int:
    if not isinstance(r, dict):
        return 0
    if "error" in r and len(r) == 1:
        return 0
    for k in ("results", "articles", "pathways", "hits", "genes", "items", "records"):
        v = r.get(k)
        if isinstance(v, (list, dict)):
            return len(v)
    return 1


def _summarise_input(name: str, args: dict) -> str:
    if name == "search_diseases":
        return f"query={args.get('query', '')!r}"
    if name in ("highlight_on_map", "lookup_terms"):
        return f"{len(args.get('ids', []))} ids"
    return ", ".join(f"{k}={v}" for k, v in args.items())[:160]


def _name(store, d) -> str:
    return store.labels[store.pos[d]] if d in getattr(store, "pos", {}) else str(d)


def _q(args, *keys) -> str:
    for k in keys:
        v = args.get(k)
        if v:
            v = ", ".join(map(str, v)) if isinstance(v, list) else str(v)
            return v if len(v) <= 80 else v[:77] + "..."
    return ""


def step_label(store, name: str, args: dict) -> str:
    """Human-readable label for a tool call, as shown in the UI step list."""
    n = lambda k: _name(store, args.get(k, ""))  # noqa: E731
    if name in page_tools.NAMES:
        return page_tools.label(store, name, args)
    if name == "search_diseases":
        return f'Searching DisAtlas for "{args.get("query", "")}"'
    if name == "get_neighbours":
        return f"Ranking DisAtlas neighbours of {n('disease_id')}"
    if name == "score_pair":
        return f"Scoring {n('a')} vs {n('b')} in DisAtlas"
    if name == "release_info":
        return "Reading release provenance"
    if name == "highlight_on_map":
        return f"Highlighting {len(args.get('ids', []))} diseases on the map"
    if name == "set_pair":
        return f"Loading {n('a')} and {n('b')} into the pair panel"
    if name == "set_query_disease":
        return f"Selecting {n('disease_id')}"
    if name == "get_disease_genes":
        return f"Fetching genes and phenotypes for {n('disease_id')}"
    if name == "shared_mechanism":
        return f"Comparing shared genes, phenotypes and GO terms: {n('a')} vs {n('b')}"
    if name == "pair_evidence_trace":
        return f"Tracing the shared evidence between {n('a')} and {n('b')}"
    if name == "lookup_terms":
        return f"Translating {len(args.get('ids', []))} ids to names"
    if name == "ask_clarification":
        return "Asking a clarifying question"
    if name == "save_learning":
        return "Noting a discrepancy for the DisAtlas curators"
    if name == "save_insight":
        return "Leaving a note for the DisAtlas curators"
    if name == "pubmed_search":
        return f'Searching PubMed for "{_q(args, "query", "term")}"'
    if name == "pubmed_abstracts":
        return f"Reading {len(args.get('pmids', []) or [])} PubMed abstracts"
    if name == "europepmc_search":
        return f'Searching Europe PMC for "{_q(args, "query", "term")}"'
    if name == "gene_info":
        return f"Looking up gene {_q(args, 'gene', 'symbol', 'query', 'id')}"
    if name == "pathways_for_genes":
        g = args.get("genes") or args.get("symbols") or []
        return f"Looking up pathways for {_q(args, 'genes', 'symbols')}" if len(g) <= 4 else \
            f"Looking up pathways for {len(g)} genes"
    if name == "kegg_pathway":
        return f"Fetching KEGG pathway {_q(args, 'pathway_id', 'id', 'query')}"
    return f"Running {name}"


def _detail(name: str, out: dict, n: int, err: bool) -> str:
    if err or (isinstance(out, dict) and out.get("error")):
        return "error: " + str(out.get("error", ""))[:120]
    if name == "search_diseases":
        r = out.get("results", [])
        return f"{n} matches" + (f" - top: {r[0]['label']}" if r else "")
    if name == "score_pair":
        return f"score {out.get('score', 0):.3f}"
    if name == "shared_mechanism":
        return (f"{out['genes']['n_shared']} shared genes, {out['phenotypes_hpo']['n_shared']} phenotypes, "
                f"{out['go_terms_via_genes']['n_shared']} GO terms")
    if name == "pair_evidence_trace":
        return (f"{len(out.get('modules', []))} modules, {len(out.get('genes', []))} genes, {len(out.get('shared_diseases', []))} shared diseases"
                if out.get("available") else "not available for this release")
    if name == "get_disease_genes":
        return f"{out.get('n_genes', 0)} genes, {out.get('n_phenotypes', 0)} phenotypes"
    if name == "lookup_terms":
        return f"{n} resolved"
    if name in ("pubmed_search", "europepmc_search") and isinstance(out.get("count"), int):
        return f"{n} shown of {out['count']} results"
    return f"{n} result" + ("" if n == 1 else "s")


def _context_text(ctx: dict, store) -> str:
    return page_tools.context_text(ctx, store)


def _context_text_v1(ctx: dict, store) -> str:
    parts = []
    for key, lab in (("query_id", "selected query disease"), ("pair_a", "pair A"), ("pair_b", "pair B")):
        v = (ctx or {}).get(key)
        if v and v in store.pos:
            parts.append(f"{lab}: {store.labels[store.pos[v]]} ({v})")
    return ("[UI context - " + "; ".join(parts) + "]\n") if parts else ""


def _clean_history(messages: list[dict]) -> list[dict]:
    msgs = [{"role": m["role"], "content": str(m["content"])} for m in messages
            if m.get("role") in ("user", "assistant") and str(m.get("content", "")).strip()]
    if not msgs or msgs[-1]["role"] != "user":
        raise ValueError("last message must be from the user")
    msgs = msgs[-MAX_HISTORY:]
    while msgs and msgs[0]["role"] != "user":
        msgs.pop(0)
    merged = []                                        # API requires alternation: merge consecutive same-role turns
    for m in msgs:
        if merged and merged[-1]["role"] == m["role"]:
            merged[-1]["content"] += "\n\n" + m["content"]
        else:
            merged.append(dict(m))
    return merged



# ---------------------------------------------------------------------------------------------- agent turn

_MCP = "disatlas"
_PREFIX = f"mcp__{_MCP}__"


def _short(name: str) -> str:
    m = re.match(r"^mcp__[^_]+(?:_[^_]+)*?__(.+)$", name)
    return m.group(1) if m else name


_UI_TOOLS = {"highlight_on_map", "set_pair", "set_query_disease", "ask_clarification", "lookup_terms"} | page_tools.CONTROL | {"get_page_state"}
_DISATLAS_DATA_TOOLS = {"search_diseases", "get_neighbours", "score_pair", "release_info", "get_disease_genes",
                        "shared_mechanism", "pair_evidence_trace"}
_FINGERPRINT_TOOLS = {"search_diseases", "get_neighbours", "score_pair", "get_disease_genes", "shared_mechanism", "pair_evidence_trace",
                      "disease_card"}   # DisAtlas data calls whose results define the reproducible part of an answer


def _web_label(args: dict) -> str:
    u = urlparse(str(args.get("url", "")))
    p = (u.path or "")[:40]
    return f"Fetching {u.netloc}{p}" if u.netloc else "Fetching a web page"


def _bad_ip(ip) -> bool:
    return ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified


def _private_host(host: str, resolve: bool = True) -> bool:
    """True for hosts the assistant may not fetch: localhost, single-label and .local/.internal names, private, loopback,
    link-local and reserved addresses (also when a name resolves to one), and any suffix in DISATLAS_WEBFETCH_DENY
    (comma-separated, empty by default)."""
    host = (host or "").lower().strip("[]")
    if not host or host in ("localhost",) or host.endswith((".localhost", ".local", ".internal", ".localdomain")):
        return True
    try:
        return _bad_ip(ipaddress.ip_address(host))
    except ValueError:
        pass
    if "." not in host:
        return True
    deny = [s.strip().lower() for s in os.environ.get("DISATLAS_WEBFETCH_DENY", "").split(",") if s.strip()]
    if any(host.endswith(s) or host == s.lstrip(".") for s in deny):
        return True
    if resolve:
        import socket
        try:
            infos = socket.getaddrinfo(host, None)
        except OSError:
            return False                                   # unresolvable here: the fetch itself will fail
        for info in infos:
            try:
                if _bad_ip(ipaddress.ip_address(info[4][0].split("%")[0])):
                    return True
            except ValueError:
                continue
    return False


async def _webfetch_guard(input_data, tool_use_id, context):
    url = str((input_data or {}).get("tool_input", {}).get("url", ""))
    u = urlparse(url)
    if u.scheme not in ("http", "https") or await asyncio.to_thread(_private_host, u.hostname or ""):
        return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                       "permissionDecisionReason": "Only public http(s) URLs may be fetched."}}
    return {}


def _retrieval_entry(name: str, args: dict, out) -> dict:
    """Compact record of one DisAtlas data call: ordered result ids (for the fingerprint) and the names it returned
    (for the grounding tally)."""
    ids, terms = [], set()

    def walk(x):
        if isinstance(x, dict):
            if x.get("disease_id"):
                ids.append(str(x["disease_id"]))
            for k in ("label", "symbol", "gene"):
                if isinstance(x.get(k), str) and len(x[k]) > 2 and not x[k].startswith("ENSG"):
                    terms.add(x[k])
            for k in ("shared_genes", "shared_functions", "shared_phenotypes"):
                for t in x.get(k) or []:
                    if isinstance(t, str) and len(t) > 2 and t != "unnamed gene":
                        terms.add(t)
            for v in x.values():
                if isinstance(v, (dict, list)):
                    walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
    walk(out)
    e = {"tool": name, "args": {k: args[k] for k in sorted(args)}, "ids": ids[:60], "terms": sorted(terms)[:300]}
    if isinstance(out, dict) and isinstance(out.get("score"), (int, float)):
        e["p"] = round(float(out["score"]), 3)
    return e


_PMID_RE = re.compile(r"PMID[:\s]*\d{5,9}", re.I)


def _grounding(release: str, retrieval: list, reply: str) -> dict:
    """Mechanical provenance tally for the DisAtlas evaluation: how many atlas-returned names the reply mentions,
    how many PMIDs it cites, and a fingerprint of the atlas calls (same prompt + release -> same fingerprint)."""
    import hashlib
    main = [r for r in retrieval if not r.get("sub")]
    calls = sorted(json.dumps([r["tool"], r["args"], r["ids"], r.get("p")], sort_keys=True, default=str) for r in main)
    fp = hashlib.sha1(json.dumps([release] + calls).encode()).hexdigest()[:12] if main else None
    low = (reply or "").lower()
    terms = {t for r in retrieval for t in r.get("terms", [])}
    used = sorted(t for t in terms if t.lower() in low)
    return {"fingerprint": fp, "n_atlas_calls": len(main), "n_atlas_calls_deep": len(retrieval) - len(main), "n_atlas_terms_returned": len(terms),
            "n_atlas_terms_in_reply": len(used), "atlas_terms_in_reply": used[:40],
            "n_pmids_in_reply": len(set(_PMID_RE.findall(reply or ""))), "reply_chars": len(reply or "")}


def _build_server(store, actions: list, details: dict, clarify_box: dict, skip: set | None = None,
                  session_box: dict | None = None):
    from claude_agent_sdk import create_sdk_mcp_server, tool
    try:
        from claude_agent_sdk import ToolAnnotations
        ann = ToolAnnotations(readOnlyHint=True, maxResultSizeChars=MAX_RESULT_CHARS + 2000)
        ann_w = ToolAnnotations(readOnlyHint=False, maxResultSizeChars=MAX_RESULT_CHARS + 2000)   # tools that write a file
    except Exception:                                              # noqa: BLE001 - annotations are optional
        ann = ann_w = None
    sdk_tools = []
    for spec in _tools():
        name = spec["name"]
        if skip and name in skip:
            continue

        async def handler(args, _name=name):
            args = dict(args or {})
            try:
                out, n = await asyncio.to_thread(run_tool, store, _name, args, actions, (session_box or {}).get("sid"))
                err = bool(isinstance(out, dict) and out.get("error"))
            except Clarify as c:
                clarify_box.update(question=c.question, options=c.options)
                details[_name].append("waiting for your answer")
                return {"content": [{"type": "text", "text": "The question and options are now shown to the user. "
                                     "End your turn immediately: write nothing further."}]}
            except (KeyError, ValueError, TypeError, IndexError) as e:
                out, n, err = {"error": str(e).strip("'\"")}, 0, True
            except Exception as e:                                 # noqa: BLE001 - never crash the agent loop
                out, n, err = {"error": f"{type(e).__name__}"}, 0, True
            details[_name].append((_detail(_name, out, n, err), n, err))
            res = {"content": [{"type": "text", "text": json.dumps(out, default=str)[:MAX_RESULT_CHARS]}]}
            if err:
                res["is_error"] = True
            return res

        a = ann_w if name == "save_insight" else ann
        kw = {"annotations": a} if a is not None else {}
        sdk_tools.append(tool(name, spec["description"], spec["input_schema"], **kw)(handler))
    return create_sdk_mcp_server(_MCP, version="1.0.0", tools=sdk_tools)


def _img_type(raw: bytes):
    for magic, mt, ext in _IMG_MAGIC:
        if raw.startswith(magic):
            return mt, ext
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp", ".webp"
    return None, None


def _safe_name(name: str, ext: str | None = None) -> str:
    base = os.path.basename(str(name or "").replace("\\", "/")) or "file"
    stem, e = os.path.splitext(base)
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", stem).strip("._-")[:60] or "file"
    return stem + (ext or e.lower())


def _human_size(n: int) -> str:
    return f"{n / 1048576:.1f} MB" if n >= 1048576 else f"{max(1, round(n / 1024))} KB"


def prepare_attachments(atts: list[dict], ws: str | None) -> tuple[list[dict], str, list[dict]]:
    """Validate and decode attachments. Returns (image content blocks, prompt note, metadata for the index).
    Images are shown to the model and text files are inlined into the prompt; nothing is written to disk (ws is None in
    this build). Raises ValueError with a user-facing message."""
    import base64
    import binascii
    if not atts:
        return [], "", []
    if len(atts) > MAX_ATTACH:
        raise ValueError(f"at most {MAX_ATTACH} attachments per message")
    up = None
    if ws:
        up = os.path.join(ws, "uploads")
        os.makedirs(up, mode=0o700, exist_ok=True)
    blocks, lines, inline, meta, total = [], [], [], [], 0
    for a in atts:
        name, data = str(a.get("name") or "file"), str(a.get("data") or "")
        if "," in data[:100] and data.startswith("data:"):
            data = data.split(",", 1)[1]
        try:
            raw = base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError):
            raise ValueError(f"attachment {name!r} is not valid base64")
        total += len(raw)
        if total > MAX_ATTACH_TOTAL:
            raise ValueError(f"attachments exceed {MAX_ATTACH_TOTAL // 1048576} MB in total")
        mt, ext = _img_type(raw)
        if mt:
            if len(data) > MAX_IMAGE_B64:
                raise ValueError(f"image {name!r} is too large ({_human_size(len(raw))}); the limit is about 3.5 MB")
            kind = "image"
            fname = _safe_name(name, ext)
        else:
            fname = _safe_name(name)
            e = os.path.splitext(fname)[1]
            if e not in _TEXT_EXT + _BIN_EXT:
                raise ValueError(f"unsupported attachment type {e or '(none)'} for {name!r}; "
                                 "use an image, CSV/TSV/TXT/JSON/MD, PDF or Excel file")
            if len(raw) > MAX_FILE_BYTES:
                raise ValueError(f"file {name!r} is larger than {MAX_FILE_BYTES // 1048576} MB")
            kind = "text" if e in _TEXT_EXT else ("pdf" if e == ".pdf" else "excel")
        rel = None
        if up:
            stem, e = os.path.splitext(fname)
            k, cand = 1, fname
            while os.path.exists(os.path.join(up, cand)):
                k += 1; cand = f"{stem}-{k}{e}"
            fname = cand
            with open(os.path.join(up, fname), "wb") as fh:
                fh.write(raw)
            rel = "uploads/" + fname
        where = f"saved as {rel}" if rel else "not saved (no workspace)"
        if kind == "image":
            blocks.append({"type": "image", "source": {"type": "base64", "media_type": mt, "data": data}})
            lines.append(f"{fname} (image, {_human_size(len(raw))}, shown to you above; {where})")
        elif kind == "text":
            txt = raw.decode("utf-8", errors="replace")
            n_lines = txt.count("\n") + (1 if txt and not txt.endswith("\n") else 0)
            cut = len(txt) > MAX_INLINE_CHARS
            lines.append(f"{fname} (text, {_human_size(len(raw))}, {n_lines} lines; {where}; contents below"
                         + (f", first {MAX_INLINE_CHARS} characters" if cut else "") + ")")
            inline.append(f"--- {fname} ---\n{txt[:MAX_INLINE_CHARS]}\n--- end of {fname} ---")
        else:
            lines.append(f"{fname} ({kind}, {_human_size(len(raw))}; {where}"
                         + ("; open it with your Read tool" if kind == "pdf" and rel else "")
                         + ("; read it with pandas in Python" if kind == "excel" and rel else "")
                         + ("" if rel else "; its contents are not available in this mode") + ")")
        meta.append({"name": fname, "kind": kind, "size": len(raw), "path": rel,
                     "media_type": mt or _MEDIA.get(os.path.splitext(fname)[1], "application/octet-stream")})
    note = (_ATTACH_NOTE + (" (in your workspace under uploads/)" if up else "") + ": " + "; ".join(lines) + "]"
            + ("\n" + "\n".join(inline) if inline else ""))
    return blocks, note, meta


def _strip_attach_note(text: str) -> str:
    i = text.find(_ATTACH_NOTE)
    return text[:i] if i >= 0 else text


def _prompt_text(messages: list[dict], resumed: bool) -> str:
    msgs = _clean_history(messages)
    last = msgs[-1]["content"]
    if resumed or len(msgs) == 1:
        return last
    prior = "\n\n".join(f"{'User' if m['role'] == 'user' else 'Assistant'}: {m['content'][:6000]}" for m in msgs[:-1])
    return f"Earlier conversation (for context):\n\n{prior}\n\nCurrent message:\n{last}"


def _result_text(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(str(b.get("text", "")) if isinstance(b, dict) else str(b) for b in content)
    return str(content or "")


# ------------------------------------------------------------------------------------------- stall protection
# v4.10.3: a turn whose engine goes silent used to leave the page on "Thinking..." for ever (and later turns could
# hang too). Each turn now has a watchdog; a stalled turn ends with a visible error, and repeated stalls make a
# supervised server exit with code 75 so its supervisor (scripts/supervise.py) starts a clean process.
import contextvars

CHAT_FIRST_EVENT_S = float(os.environ.get("DISATLAS_CHAT_FIRST_EVENT_S", "120"))    # no message at all from the engine
CHAT_IDLE_S = float(os.environ.get("DISATLAS_CHAT_IDLE_S", "420"))                  # silence after the first message
CHAT_RESTART_AFTER_STALLS = int(os.environ.get("DISATLAS_CHAT_RESTART_AFTER_STALLS", "2"))
RESTART_EXIT_CODE = 75
_WD: "contextvars.ContextVar" = contextvars.ContextVar("disatlas_chat_watchdog", default=None)
_STALL_LOCK = threading.Lock()
_STALL = {"consecutive": 0, "total": 0, "last": None}


class ChatStalled(RuntimeError):
    """The assistant engine produced no output within the allowed time."""


def _hard_exit() -> None:                                                  # separate function so tests can replace it
    os._exit(RESTART_EXIT_CODE)


def _note_stall() -> None:
    with _STALL_LOCK:
        _STALL["consecutive"] += 1
        _STALL["total"] += 1
        _STALL["last"] = time.time()
        n = _STALL["consecutive"]
    if n >= CHAT_RESTART_AFTER_STALLS and os.environ.get("DISATLAS_SUPERVISED") == "1":
        print(f"chat: {n} stalled turns in a row, exiting with code {RESTART_EXIT_CODE} for a supervised restart",
              file=sys.stderr, flush=True)
        t = threading.Timer(3.0, _hard_exit)                              # let the error event reach the browser first
        t.daemon = True
        t.start()


def _note_ok() -> None:
    with _STALL_LOCK:
        _STALL["consecutive"] = 0


def _stall_info() -> dict:
    with _STALL_LOCK:
        return dict(_STALL, supervised=os.environ.get("DISATLAS_SUPERVISED") == "1")


class _Watchdog:
    """Cancels the task that runs a turn when the engine has been silent for too long."""

    def __init__(self, task, first_s: float, idle_s: float, poll: float | None = None):
        self.task, self.first_s, self.idle_s = task, first_s, idle_s
        self.poll = poll if poll is not None else max(0.05, min(2.0, first_s / 4, idle_s / 4))
        self.last, self.seen, self.tripped, self._t = time.monotonic(), False, False, None

    def touch(self) -> None:
        self.last, self.seen = time.monotonic(), True

    async def _run(self) -> None:
        while True:
            await asyncio.sleep(self.poll)
            if time.monotonic() - self.last > (self.idle_s if self.seen else self.first_s):
                self.tripped = True
                self.task.cancel()
                return

    def start(self) -> None:
        self._t = asyncio.get_running_loop().create_task(self._run())

    def stop(self) -> None:
        if self._t is not None:
            self._t.cancel()


async def _chat_turn_async_inner(store, messages, context, on_event, cancel, session_id, fork, model_mode=None,
                           attachments=None, creds=None, owner=None) -> dict:
    from claude_agent_sdk import (AssistantMessage, ClaudeAgentOptions, HookMatcher, ResultMessage, SystemMessage,
                                  TextBlock, ToolResultBlock, ToolUseBlock, UserMessage, query)
    try:
        from claude_agent_sdk import StreamEvent
    except ImportError:                                           # pragma: no cover
        StreamEvent = ()                                           # type: ignore
    emit = on_event or (lambda e: None)
    t0 = time.time()
    user_text = _prompt_text(messages, resumed=bool(session_id))
    prompt = _context_text(context or {}, store) + user_text

    actions = page_tools.ActionList(context)
    details: dict = defaultdict(deque)
    link_ents: dict = {}                                           # v4.5: entities this turn's tools returned -> map links
    clarify_box: dict = {}
    mode = "safe"
    names = [t["name"] for t in _tools()]
    research_note = ("live: " + ", ".join(sorted(RESEARCH_TOOL_NAMES))
                     + ("" if RESEARCH_SOURCE == "research_tools" else "; minimal fallback set"))
    system = _strip_learning(SYSTEM.format(release=store.version, research_note=research_note,
                                           evidence_note=_EVIDENCE_ON if evidence.available() else _EVIDENCE_OFF,
                                           page_note=page_tools.SYSTEM_NOTE + map_links.SYSTEM_NOTE))

    model_mode = model_mode if model_mode in MODEL_MODES else DEFAULT_MODE
    main_model, main_effort = (DEEP_MODEL, DEEP_EFFORT) if model_mode == "deep" else (MODEL, EFFORT)
    delegate_on = model_mode == "auto"
    if delegate_on:
        system += _strip_learning(ROUTING_NOTE.format(deep=pretty_model(DEEP_MODEL), release=store.version))
    agent_tools = ["Agent"] if delegate_on else []          # built-in tool set; "Task" kept allowed below

    if creds is None:
        raise _cp.MissingKey("no credentials for this turn")
    new_sid = None
    ws = AGENT_CWD
    kw = dict(cwd=AGENT_CWD, setting_sources=[], tools=list(WEB_TOOLS) + agent_tools, env=_cp.sdk_env(creds),
              allowed_tools=[_PREFIX + n for n in names] + list(WEB_TOOLS) + (list(_AGENT_TOOLS) if delegate_on else []),
              disallowed_tools=[t for t in _DENIED_SAFE + _DENIED_ALWAYS if t not in WEB_TOOLS and not (delegate_on and t in _AGENT_TOOLS)],
              hooks={"PreToolUse": [HookMatcher(matcher="WebFetch", hooks=[_webfetch_guard])]})
    deep_extra = list(WEB_TOOLS)
    if delegate_on:
        kw["agents"] = {"deep_research": _deep_agent(store, names, research_note, deep_extra)}
    session_box = {"sid": session_id or new_sid}                    # save_insight tags a note with the conversation
    opts = ClaudeAgentOptions(
        model=main_model, effort=main_effort, thinking={"type": "adaptive"}, system_prompt=system, permission_mode="dontAsk",
        mcp_servers={_MCP: _build_server(store, actions, details, clarify_box, None, session_box)},
        max_turns=MAX_ITERS, max_budget_usd=MAX_BUDGET_USD, include_partial_messages=True,
        resume=session_id or None, fork_session=bool(fork and session_id), **kw)
    att_blocks, att_note, att_meta = prepare_attachments(attachments or [], None)
    if att_note:
        prompt += att_note
    if att_blocks:
        _content = att_blocks + [{"type": "text", "text": prompt}]

        async def _prompt_stream():
            yield {"type": "user", "session_id": "", "message": {"role": "user", "content": _content},
                   "parent_tool_use_id": None}
        prompt_in = _prompt_stream()
    else:
        prompt_in = prompt
    if att_meta:
        emit({"type": "attachments", "items": att_meta})
    files: list[dict] = []
    sid = new_sid

    steps: dict[str, dict] = {}
    tools_ev: dict[str, dict] = {}
    order: list[dict] = []
    trace: list[dict] = []
    streamed, n_msg, result, last_text = False, 0, None, ""
    pre_save = ""                                   # answer text written before the save_learning / save_insight note
    call_args: dict = {}                            # tool_use_id -> (input, from the deep_research sub-agent)
    first_delta = None
    init_info: dict = {}
    delegated: list = []
    t_deleg = None
    async for m in query(prompt=prompt_in, options=opts):
        _w = _WD.get()
        if _w is not None:
            _w.touch()
        if cancel is not None and cancel.is_set():
            break
        if StreamEvent and isinstance(m, StreamEvent):
            if getattr(m, "parent_tool_use_id", None):
                continue
            ev = m.event or {}
            et = ev.get("type")
            if et == "message_start":
                n_msg += 1
            elif et == "content_block_delta" and (ev.get("delta") or {}).get("type") == "text_delta":
                if not clarify_box:
                    txt = ev["delta"].get("text", "")
                    if txt:
                        first_delta = first_delta or round(time.time() - t0, 2)
                        emit({"type": "delta", "text": _scrub(txt), "iter": n_msg}); streamed = True
            elif et == "content_block_start" and (ev.get("content_block") or {}).get("type") in (
                    "tool_use", "server_tool_use") and streamed:
                emit({"type": "delta", "text": "", "reset": True, "iter": n_msg}); streamed = False
        elif isinstance(m, SystemMessage):
            if m.subtype == "init":
                sid = (m.data or {}).get("session_id") or sid
                session_box["sid"] = sid                              # a forked session gets its own id at init
                init_info = {k: (m.data or {}).get(k) for k in ("tools", "mcp_servers", "skills", "permissionMode")}
        elif isinstance(m, AssistantMessage):
            sub_agent = bool(getattr(m, "parent_tool_use_id", None))
            for b in m.content:
                if isinstance(b, ToolUseBlock):
                    short = _short(b.name)
                    args = dict(b.input or {})
                    builtin = not b.name.startswith("mcp__")
                    label = _builtin_label(short, args) if builtin else step_label(store, short, args)
                    if short in ("save_learning", "save_insight") and not sub_agent and len(last_text) > len(pre_save):
                        pre_save = last_text
                    if short in _AGENT_TOOLS and not sub_agent:
                        delegated.append(str(args.get("subagent_type") or "deep_research"))
                        t_deleg = t_deleg or round(time.time() - t0, 2)
                    if sub_agent:
                        label = pretty_model(DEEP_MODEL) + " · " + label
                    call_args[b.id] = (args, sub_agent)
                    st = {"type": "step", "id": len(order) + 1, "label": _scrub(label), "status": "running",
                          "detail": "", "tool": short, "builtin": builtin, "tool_use_id": b.id}
                    steps[b.id] = st; order.append(st)
                    emit({k: v for k, v in st.items() if k not in ("builtin", "tool_use_id")})
                    summ, code = _tool_view(short, args)
                    tv = {"type": "tool", "id": b.id, "step_id": st["id"], "name": short, "server": (
                        b.name.split("__")[1] if not builtin else None), "input_summary": summ,
                          "command_or_code": code, "output": "", "status": "running"}
                    tools_ev[b.id] = tv
                    emit(dict(tv))
                elif isinstance(b, TextBlock) and b.text.strip() and not sub_agent:
                    last_text = b.text
        elif isinstance(m, UserMessage):
            for b in (m.content if isinstance(m.content, list) else []):
                if not isinstance(b, ToolResultBlock) or b.tool_use_id not in steps:
                    continue
                st = steps[b.tool_use_id]
                short = st["tool"]
                txt = _result_text(b.content)
                err = bool(b.is_error)
                if not err and not st["builtin"]:
                    try:
                        map_links.collect_entities(json.loads(txt), link_ents)
                    except Exception:  # noqa: BLE001 - links are a convenience, never break a turn
                        pass
                if not err and short in _FINGERPRINT_TOOLS:
                    try:
                        _a, _sub = call_args.get(b.tool_use_id, ({}, False))
                        _o = json.loads(txt)
                        if not (isinstance(_o, dict) and _o.get("error")):
                            details["__retrieval__"].append(dict(_retrieval_entry(short, _a, _o), sub=bool(_sub)))
                    except Exception:  # noqa: BLE001 - provenance must never break a turn
                        pass
                blocked = err and bool(re.search(r"\bblocked\b|denied|not allowed|permission", txt, re.I))
                if not st["builtin"] and details.get(short):
                    d = details[short].popleft()
                    detail, n, err = d if isinstance(d, tuple) else (d, 0, False)
                elif blocked:
                    detail, n = "blocked by workspace policy", 0
                elif err:
                    detail, n = "error: " + _scrub(txt)[:100], 0
                elif not st["builtin"]:                            # stdio MCP tool
                    try:
                        o = json.loads(txt)
                        n = len(o.get("results", o.get("items", []))) if isinstance(o, dict) else len(o)
                        detail = _detail(short, o, n, False)
                    except Exception:                              # noqa: BLE001
                        detail, n = f"{len(txt):,} chars", 1
                elif short == "Bash":
                    lines = [x for x in txt.strip().splitlines() if x.strip()]
                    detail, n = (_scrub(lines[-1])[:100] if lines else "done (no output)"), 1
                else:
                    detail, n = f"{len(txt):,} chars", 1
                st.update(status="blocked" if blocked else ("error" if err and st["builtin"] else "done"),
                          detail=_scrub(detail))
                emit({k: v for k, v in st.items() if k not in ("builtin", "tool_use_id")})
                tv = tools_ev.get(b.tool_use_id)
                if tv is not None:
                    tv.update(output=_trim(txt, 4000), status=st["status"])
                    emit(dict(tv))
                for act in actions.pending():                      # live page control: apply while the agent works
                    emit({"type": "action", "action": act})
                trace.append({"tool": short, "input_summary": tv["input_summary"] if tv else "", "n_results": n,
                              **({"error": True} if err else {}), **({"blocked": True} if blocked else {})})
                if short == "ask_clarification" and clarify_box:
                    emit({"type": "clarify", **clarify_box})
        elif isinstance(m, ResultMessage):
            result = m
            sid = m.session_id or sid

    clarify = dict(clarify_box) if clarify_box else None
    if clarify:
        reply = clarify["question"] + "\n\n" + "\n".join(f"- {o}" for o in clarify["options"])
    elif result is not None and (result.result or "").strip():
        reply = result.result
    else:
        reply = last_text
    if not clarify and pre_save and len(reply.strip()) < 500 and pre_save.strip() not in reply:
        reply = pre_save.strip()                    # the last message after save_learning is only a closing note: keep the answer
    if result is not None and result.is_error and not clarify:
        reply = (reply + "\n\n" if reply else "") + f"_(Stopped early: {result.subtype}.)_"
    if cancel is not None and cancel.is_set():
        reply = (reply + "\n\n" if reply else "") + "_(Cancelled.)_"
    for st in order:                                               # a step never left "running"
        if st["status"] == "running":
            st.update(status="done", detail=st["detail"] or "no result")
    step_rows = [{k: s[k] for k in ("id", "label", "status", "detail")} for s in order]
    tool_rows = [{k: v for k, v in t.items() if k != "type"} for t in tools_ev.values()]
    reply = _scrub(reply)
    followups, link_stats = [], None
    if not clarify:
        try:
            pr = map_links.process_reply(reply, store, link_ents)
            reply, followups, link_stats = pr["reply"], pr["followups"], pr["link_stats"]
            followups = _topup_followups(followups, store, context)
        except Exception:  # noqa: BLE001 - fall back to the plain reply
            logging.getLogger("disatlas.chat").exception("map links failed")
            reply = map_links.split_followups(reply)[0]
    out = {"release": store.version, "reply": reply.strip(), "followups": followups, "link_stats": link_stats,
           "actions": actions, "tool_trace": trace,
           "model": main_model, "model_mode": model_mode, "delegated": bool(delegated), "delegated_at_s": t_deleg,
           "models": [main_model] + ([DEEP_MODEL] if delegated and DEEP_MODEL != main_model else []),
           "model_usage": {k: {f: v.get(f) for f in ("inputTokens", "outputTokens", "costUSD") if isinstance(v, dict)}
                           for k, v in (getattr(result, "model_usage", None) or {}).items()} or None,
           "clarify": clarify, "steps": step_rows, "session_id": sid,
           "forked_from": session_id if (fork and session_id) else None,
           "cost_usd": getattr(result, "total_cost_usd", None), "duration_ms": getattr(result, "duration_ms", None),
           "num_turns": getattr(result, "num_turns", None), "usage": getattr(result, "usage", None),
           "first_delta_s": first_delta, "wall_s": round(time.time() - t0, 2), "files": files, "tools": tool_rows,
           "mode": mode, "mcp_servers": [s.get("name") if isinstance(s, dict) else s
                                         for s in (init_info.get("mcp_servers") or [])]}
    retrieval = list(details.get("__retrieval__") or [])
    sources = None                                  # no hidden evidence note (removed for the public build)
    grounding = _grounding(store.version, retrieval, out["reply"])
    out["fingerprint"] = grounding["fingerprint"]
    if sid:
        INDEX.record(sid, store.version, _scrub(user_text if not session_id else _clean_history(messages)[-1]["content"]),
                     {"user": _scrub(_clean_history(messages)[-1]["content"]), "reply": out["reply"], "steps": step_rows,
                      "followups": followups,
                      "actions": actions, "clarify": clarify, "files": files, "tools": tool_rows, "t": time.time(),
                      "model": main_model, "models": out["models"], "model_mode": model_mode,
                      "attachments": att_meta,
                      "retrieval": [{k: v for k, v in r.items() if k != "terms"} for r in retrieval],
                      "grounding": grounding, "sources": sources},
                     parent=session_id, fork=bool(fork), owner=owner, cwd=ws)
        e = INDEX.get(sid) or {}
        out["session_meta"] = {"created": e.get("created"), "updated": e.get("updated"),
                               "n_turns": len(e.get("turns", [])), "title": e.get("title"),
                               "title_custom": bool(e.get("title_custom"))}
        out["turn_index"] = out["session_meta"]["n_turns"] - 1
        _usage.append({"kind": "turn", "session_id": sid, "turn": out["turn_index"], "release": store.version,
                       "model": main_model, "delegated": bool(delegated), "question": _usage.clip(
                           _scrub(_clean_history(messages)[-1]["content"]), 300), "grounding": grounding, "sources": sources,
                       "wall_s": out["wall_s"], "cost_usd": out["cost_usd"]})
    out["attachments"] = att_meta
    emit({"type": "final", **out})
    return out


async def _chat_turn_async(*args, **kw) -> dict:
    """Runs the turn under the stall watchdog (same signature as the inner runner)."""
    task = asyncio.current_task()
    wd = _Watchdog(task, CHAT_FIRST_EVENT_S, CHAT_IDLE_S)
    tok = _WD.set(wd)
    wd.start()
    try:
        out = await _chat_turn_async_inner(*args, **kw)
        _note_ok()
        return out
    except asyncio.CancelledError:
        if wd.tripped:
            task.uncancel()
            _note_stall()
            raise ChatStalled("The assistant stopped responding (no output from the engine). Please try again.") from None
        raise
    finally:
        wd.stop()
        _WD.reset(tok)


def chat_turn(store, messages: list[dict], context: dict | None = None, on_event=None,
              cancel: threading.Event | None = None, session_id: str | None = None, fork: bool = False,
              model_mode: str | None = None, attachments: list[dict] | None = None, creds=None,
              owner: str | None = None) -> dict:
    """Run one user turn through the Agent SDK. Emits events via ``on_event(dict)`` (see module docstring) and returns
    the final payload. Must be called from a thread without a running event loop."""
    if session_id and not _SID_RE.match(session_id):
        raise ValueError("invalid session_id")
    tok = _TURN_SECRETS.set(tuple(creds.secrets()) if creds is not None else ())
    try:
        return asyncio.run(_chat_turn_async(store, messages, context, on_event, cancel, session_id, fork, model_mode,
                                            attachments, creds, owner))
    finally:
        _TURN_SECRETS.reset(tok)


# ---------------------------------------------------------------------------------------------- session replay

_NOTICE_RE = re.compile(r"\s*<(task-notification|system-reminder|local-command|command-name|tool-use-id)\b", re.I)
_TURN_FIELDS = ("steps", "actions", "clarify", "files", "tools", "followups", "model", "models", "sources", "grounding")


def _topup_followups(fu: list, store, context: dict | None, n: int = 3) -> list:
    """Always offer n follow-up moves: the model's own first, then moves built from what is on the page (the
    selected disease and its top neighbour), then data-driven ideas. Names only, never ids."""
    fu = [f for f in (fu or []) if f and str(f).strip()][:n]
    if len(fu) >= n:
        return fu
    page = (context or {}).get("page") if isinstance((context or {}).get("page"), dict) else {}
    qid = ((page or {}).get("query") or {}).get("disease_id") or (context or {}).get("query_id")
    extra = []
    try:
        if qid and qid in store.pos:
            q = store.disease(store.get(qid))
            # suggestion seed only (ranking choice): hubs are shown, shaded, everywhere else
            rows = [r for r in store.neighbours(qid, k=8)["rows"] if not _infectious.is_hub(r["disease_id"])
                    and not _infectious.is_infectious(r["disease_id"])]
            if rows:
                extra.append(f"Trace the shared evidence between {q['label']} and {rows[0]['label']}")
            extra.append(f"Which rare diseases sit closest to {q['label']}, and what links them?")
            extra.append(f"Colour the map by the neighbours of {q['label']} and explain the pattern")
    except Exception:  # noqa: BLE001
        pass
    try:
        from . import ideas as _ideas
        extra += [x["text"] for x in _ideas.ideas(store, n=n, seed=hash(" ".join(fu)) & 0xFFFFFFF)]
    except Exception:  # noqa: BLE001
        pass
    seen = {f.lower() for f in fu}
    for e in extra:
        if len(fu) >= n:
            break
        if e.lower() not in seen:
            fu.append(e); seen.add(e.lower())
    return fu


def _transcript_pairs(raw) -> list[dict]:
    """(question, final answer) pairs from an SDK transcript. Internal notices that the agent runtime injects as
    user messages (background-task completions, system reminders) are not questions: they are dropped, and the
    answer written after them replaces the interim "still working" text of the same turn."""
    pairs: list[dict] = []
    for m in raw:
        msg = m.message if isinstance(m.message, dict) else {}
        content = msg.get("content")
        if m.type == "user":
            texts = [content] if isinstance(content, str) else [
                b.get("text", "") for b in (content or []) if isinstance(b, dict) and b.get("type") == "text"]
            texts = [t for t in texts if t and t.strip()]
            if not texts or all(_NOTICE_RE.match(t) for t in texts):
                continue
            t = _strip_attach_note(_strip_ui_context("\n".join(x for x in texts if not _NOTICE_RE.match(x))))
            if t.startswith("Earlier conversation (for context):"):
                t = t.split("\nCurrent message:\n", 1)[-1]
            pairs.append({"user": t, "reply": ""})
        elif m.type == "assistant" and pairs and not m.parent_tool_use_id:
            txt = "".join(b.get("text", "") for b in (content or []) if isinstance(b, dict) and b.get("type") == "text")
            if txt.strip():
                pairs[-1]["reply"] = txt                           # keep the last text of the turn = the answer
    return pairs


def _inherited_count(pairs: list[dict], turns: list[dict]) -> int:
    """How many leading transcript pairs are inherited history (a fork's earlier turns, legacy turns) rather than turns the
    index holds. v4.10.17: the stored turns are matched to the transcript by question text instead of assuming they are
    its last len(turns) pairs - a cancelled turn or a resent question leaves an extra transcript pair, and the tail rule
    then replayed the first stored turn a second time from the raw transcript, without its map links."""
    n, m = len(pairs), len(turns)
    if n <= m:
        return 0
    key = lambda s: re.sub(r"\s+", " ", s or "").strip()[:120]
    want = [key(_strip_attach_note(t.get("user", "") or "")) for t in turns]
    have = [key(p.get("user", "")) for p in pairs]
    for k in range(n - m, -1, -1):                              # prefer the tail alignment, then earlier starts
        j = 0
        for h in have[k:]:
            if j < m and h == want[j]:
                j += 1
        if j == m:
            return k
    return n - m


def session_messages(sid: str) -> list[dict]:
    """Replay a session for the UI. v4.5.7: the stored turn record is the source of truth - it holds the question
    as typed and the processed answer (map links, follow-ups, map actions). The SDK transcript is only used for
    turns the index does not hold (a fork's inherited history, legacy sessions), with runtime notices removed."""
    e = INDEX.get(sid) or {}
    turns = e.get("turns", []) or []
    try:
        from claude_agent_sdk import get_session_messages
        raw = get_session_messages(sid, directory=e.get("cwd") or AGENT_CWD)
    except Exception:                                              # noqa: BLE001
        raw = []
    pairs = _transcript_pairs(raw)
    out: list[dict] = []
    for p in pairs[:_inherited_count(pairs, turns)]:               # inherited / legacy turns not in the index
        out += [{"role": "user", "content": p["user"]}, {"role": "assistant", "content": p["reply"], "restored_from": "transcript"}]
    for k, t in enumerate(turns):
        u = {"role": "user", "content": _strip_attach_note(t.get("user", "") or "")}
        if t.get("attachments"):
            u["attachments"] = t["attachments"]
        a = {"role": "assistant", "content": t.get("reply", "") or "", "turn_index": k}
        a.update({f: t.get(f) for f in _TURN_FIELDS if t.get(f) is not None})
        for f in ("steps", "actions", "files", "tools", "followups"):
            a.setdefault(f, [])
        out += [u, a]
    return out


# ---------------------------------------------------------------------------------------------- routes

class ChatMessage(BaseModel):
    role: str
    content: str = Field(max_length=40000)


class ChatAttachment(BaseModel):
    name: str = Field(max_length=255)
    type: str = Field(default="", max_length=120)
    data: str = Field(max_length=15_000_000)                     # base64 (data: URL prefix allowed)


class ChatRequest(BaseModel):
    release: str | None = None
    attachments: list[ChatAttachment] = Field(default_factory=list, max_length=MAX_ATTACH)
    messages: list[ChatMessage] = Field(min_length=1, max_length=60)
    context: dict = Field(default_factory=dict)
    session_id: str | None = None
    fork: bool = False
    model_mode: str | None = Field(default=None, pattern="^(auto|fast|deep)$")


@router.get("/status")
def status(request: Request):
    try:
        _local_only(request); access = "ok"
    except HTTPException:
        access = "locked"
    st = _cp.status()
    return {"enabled": _DISABLED_REASON is None, "access": access, "reason": _DISABLED_REASON, **st,
            "effort": EFFORT, "deep_effort": DEEP_EFFORT, "model_modes": list(MODEL_MODES), "default_mode": DEFAULT_MODE,
            "evidence": evidence.available(), "research_tools": RESEARCH_SOURCE, "streaming": True,
            "engine": f"claude-agent-sdk {_SDK_VERSION}" if _SDK_VERSION else None, "web_tools": WEB_TOOLS,
            "sessions": True, "mode": "safe", "stalls": _stall_info(), "code_tools": [], "files": False,
            "usage_log": _usage.enabled(), "learnings": _learnings.enabled(),
            "key_storage": "browser sessionStorage only; sent with each chat request and never stored on the server"}


_LOOPBACK = {"127.0.0.1", "::1", "localhost", "testclient"}


def _local_only(request: Request) -> None:
    """Who may use the chat API. Loopback clients (an SSH tunnel arrives as 127.0.0.1), browsers holding the access-key
    cookie, or anyone when DISATLAS_CHAT_ALLOW_REMOTE=1. Without an access key and without server credentials (every user
    brings their own key) remote browsers are allowed too, because a turn can only spend the caller's own key."""
    host = (request.client.host if request.client else "") or ""
    if ALLOW_REMOTE or host in _LOOPBACK or host.startswith("127.") or has_access_key(request):
        return
    if not os.environ.get("DISATLAS_ACCESS_KEY") and not _cp.allow_server_key():
        return
    raise HTTPException(403, "assistant locked: open this server's access link (…/?key=<access key>) once in this browser")


ACCESS_COOKIE = "disatlas_key"


def has_access_key(request: Request) -> bool:
    import hmac
    key = os.environ.get("DISATLAS_ACCESS_KEY", "")
    got = request.cookies.get(ACCESS_COOKIE, "")
    return bool(key) and bool(got) and hmac.compare_digest(key.encode(), got.encode())


def _owner(request: Request) -> str | None:
    o = request.cookies.get(OWNER_COOKIE, "")
    return o if _OWNER_RE.match(o or "") else None


def _set_owner(resp, owner: str) -> None:
    resp.set_cookie(OWNER_COOKIE, owner, max_age=365 * 86400, httponly=True, samesite="strict",
                    secure=os.environ.get("DISATLAS_HTTPS") == "1")


def _credentials(request: Request):
    try:
        return _cp.from_request(request.headers)
    except _cp.ChatOff as e:
        raise HTTPException(503, f"chat disabled: {e}")
    except _cp.MissingKey as e:
        raise HTTPException(401, str(e))


def _prepare(req: ChatRequest, request: Request):
    """-> (store, messages, credentials, owner id, owner is new)."""
    _local_only(request)
    if _DISABLED_REASON is not None:
        raise HTTPException(503, f"chat disabled: {_DISABLED_REASON}")
    creds = _credentials(request)
    if req.session_id and not _SID_RE.match(req.session_id):
        raise HTTPException(400, "invalid session_id")
    owner = _owner(request)
    new_owner = owner is None
    if new_owner:
        owner = uuid.uuid4().hex
    release = req.release
    if req.session_id:
        e = INDEX.get(req.session_id, owner)
        if e is None:
            raise HTTPException(404, "unknown session")
        release = release or e.get("release")
    try:
        store = request.app.state.reg.get(release)
    except KeyError as e:
        raise HTTPException(404, str(e).strip("'\""))
    msgs = [m.model_dump() for m in req.messages]
    try:
        _clean_history(msgs)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return store, msgs, creds, owner, new_owner


def _claim(sid: str | None, fork: bool) -> str | None:
    if not sid or fork:
        return None
    with _BUSY_LOCK:
        if sid in _BUSY:
            raise HTTPException(409, "this session is already answering a message")
        _BUSY.add(sid)
    return sid


def _release(key: str | None) -> None:
    if key:
        with _BUSY_LOCK:
            _BUSY.discard(key)


def _error_text(e: Exception, creds) -> str:
    msg = str(e) if isinstance(e, (ValueError, ChatStalled, _cp.MissingKey)) else f"assistant failed: {type(e).__name__}"
    return _scrub(msg, creds.secrets() if creds is not None else ())


@router.post("")
def chat(req: ChatRequest, request: Request, response: Response):
    store, msgs, creds, owner, new_owner = _prepare(req, request)
    if new_owner:
        _set_owner(response, owner)
    key = _claim(req.session_id, req.fork)
    try:
        return chat_turn(store, msgs, req.context, session_id=req.session_id, fork=req.fork, model_mode=req.model_mode,
                         attachments=[a.model_dump() for a in req.attachments], creds=creds, owner=owner)
    except ValueError as e:
        raise HTTPException(400, _error_text(e, creds))
    except ChatStalled as e:
        raise HTTPException(504, str(e))
    except Exception as e:                                         # noqa: BLE001 - SDK / CLI / provider failures
        raise HTTPException(502, _error_text(e, creds))
    finally:
        _release(key)
        creds = None


def _sse(ev: dict) -> str:
    return f"event: {ev.get('type', 'message')}\ndata: {json.dumps(ev, default=str)}\n\n"


@router.post("/stream")
def chat_stream(req: ChatRequest, request: Request):
    store, msgs, creds, owner, new_owner = _prepare(req, request)
    key = _claim(req.session_id, req.fork)
    q: queue.Queue = queue.Queue()
    cancel = threading.Event()
    DONE = object()
    box = {"creds": creds}

    def worker():
        c = box.pop("creds", None)
        try:
            chat_turn(store, msgs, req.context, on_event=q.put, cancel=cancel, session_id=req.session_id,
                      fork=req.fork, model_mode=req.model_mode, attachments=[a.model_dump() for a in req.attachments],
                      creds=c, owner=owner)
        except Exception as e:                                     # noqa: BLE001 - reported to the client, not logged
            q.put({"type": "error", "message": _error_text(e, c)})
        finally:
            c = None
            _release(key)
            q.put(DONE)

    threading.Thread(target=worker, daemon=True).start()

    def gen():
        last_ev = time.monotonic()
        got_ev = False
        try:
            while True:
                try:
                    ev = q.get(timeout=15)
                except queue.Empty:
                    limit = (CHAT_IDLE_S if got_ev else CHAT_FIRST_EVENT_S) + 90        # the watchdog fires first; this is the backstop
                    if time.monotonic() - last_ev > limit:
                        _note_stall()
                        _release(key)
                        yield _sse({"type": "error", "message": "The assistant stopped responding. Please try again."})
                        break
                    yield ": keep-alive\n\n"
                    continue
                last_ev, got_ev = time.monotonic(), True
                if ev is DONE:
                    break
                yield _sse(ev)
        finally:
            cancel.set()                                          # client went away -> stop at the next message

    resp = StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
    if new_owner:
        _set_owner(resp, owner)
    return resp


@router.get("/sessions")
def list_sessions(request: Request):
    _local_only(request)
    return {"sessions": INDEX.list(_owner(request))}


def _own(sid: str, request: Request) -> dict:
    if not _SID_RE.match(sid):
        raise HTTPException(400, "invalid session_id")
    owner = _owner(request)
    e = INDEX.get(sid, owner) if owner else None
    if e is None:
        raise HTTPException(404, "unknown session")
    return e


@router.get("/sessions/{sid}")
def get_session(sid: str, request: Request):
    _local_only(request)
    e = _own(sid, request)
    return {"session_id": sid, "title": e.get("title"), "title_custom": bool(e.get("title_custom")),
            "release": e.get("release"), "forked_from": e.get("forked_from"), "created": e.get("created"), "updated": e.get("updated"),
            "n_turns": len(e.get("turns", [])), "messages": session_messages(sid)}


class RenameRequest(BaseModel):
    title: str = Field(max_length=2000)


@router.patch("/sessions/{sid}")
def rename_session(sid: str, req: RenameRequest, request: Request):
    """Rename a conversation. The new title is kept by later turns and copied by forks."""
    _local_only(request)
    _own(sid, request)
    try:
        title = _clean_title(req.title)
    except ValueError as e:
        raise HTTPException(422, str(e))
    e = INDEX.rename(sid, title, _owner(request))
    if e is None:
        raise HTTPException(404, "unknown session")
    return {"session_id": sid, "title": e.get("title"), "title_custom": True, "updated": e.get("updated")}


class FeedbackRequest(BaseModel):
    turn: int | None = Field(default=None, ge=0, le=500)
    rating: str | None = Field(default=None, pattern="^(up|down)$")
    role: str | None = Field(default=None, pattern="^(wetlab|bioinformatics|clinician|other)$")
    comment: str | None = Field(default=None, max_length=300)


@router.post("/sessions/{sid}/feedback")
def session_feedback(sid: str, req: FeedbackRequest, request: Request):
    """Helpful / not helpful on a reply, or the user's role. Written only when the usage log is on."""
    _local_only(request)
    _own(sid, request)
    _usage.append({"kind": "feedback", "session_id": sid, **req.model_dump(exclude_none=True)})
    return {"ok": True, "logged": _usage.enabled()}


class EventRequest(BaseModel):
    session_id: str | None = None
    kind: str = Field(pattern="^(next_step_chip|copy_id|open_session|map_highlight_click|map_link|followup_chip|replay_actions|share_link|rename_session)$")
    target: str | None = Field(default=None, max_length=120)


@router.post("/events")
def chat_event(req: EventRequest, request: Request):
    """Follow-up actions after an answer (which next step was taken). Written only when the usage log is on."""
    _local_only(request)
    sid = req.session_id if (req.session_id and _SID_RE.match(req.session_id)) else None
    _usage.append({"kind": "event", "session_id": sid, "event": req.kind, "target": req.target})
    return {"ok": True, "logged": _usage.enabled()}


@router.delete("/sessions/{sid}")
def delete_session(sid: str, request: Request):
    """Remove one of this browser's conversations from the index (the SDK transcript stays in the run folder)."""
    _local_only(request)
    _own(sid, request)
    if not INDEX.delete(sid, _owner(request)):
        raise HTTPException(404, "unknown session")
    return {"deleted": sid}


@router.get("/files/{sid}/{path:path}")
def get_file(sid: str, path: str, request: Request):
    """The assistant has no file tools in this build, so a session has no files; kept so older pages get a clean 404."""
    _local_only(request)
    _own(sid, request)
    raise HTTPException(404, "no such file")


@router.get("/capabilities")
def capabilities():
    """Read-only listing for the UI Capabilities popover."""
    st = _cp.status()
    return {"provider": st["provider"], "model": st["model"], "effort": EFFORT, "deep_model": st["deep_model"],
            "deep_effort": DEEP_EFFORT, "mode": "safe", "skills": [], "connectors": [],
            "tools": list(WEB_TOOLS) + ["ask_clarification"]}
