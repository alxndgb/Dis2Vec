"""DisAtlas web interface: FastAPI entrypoint. Run with ``webapp/run_webapp.sh`` (see webapp/README.md).

Serves one release: the final (gene-anchored) DisAtlas model, read from the release data folder (app/release_data.py).
Every data endpoint still takes ``?release=`` for compatibility; the only value is v3.2.0.
"""
from __future__ import annotations
import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
_WEBAPP_ROOT = os.path.abspath(os.path.join(_HERE, ".."))
if _WEBAPP_ROOT not in sys.path:     # webapp/ holds disatlas_config.py
    sys.path.insert(0, _WEBAPP_ROOT)

import disatlas_config as cfg  # noqa: E402

from contextlib import asynccontextmanager  # noqa: E402

from fastapi import FastAPI, HTTPException, Query  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402

from .store import Registry  # noqa: E402
from . import chat  # noqa: E402
from .map_api import router as map_router  # noqa: E402
from . import drugs  # noqa: E402
from . import atlas_guide  # noqa: E402
from . import annotations as annotations_api  # noqa: E402
from . import display_rules as infectious_rule  # noqa: E402
from . import ideas as _ideas  # noqa: E402
from . import walk_trace  # noqa: E402
from . import pair_figure  # noqa: E402
from . import set_trace  # noqa: E402


@asynccontextmanager
async def lifespan(app: FastAPI):
    reg = Registry(default=os.environ.get("DISATLAS_WEBAPP_RELEASE") or None,
                   verify=os.environ.get("DISATLAS_WEBAPP_VERIFY", "1") != "0")
    walk_trace.warm()    # walk-mass trace bundle (H54), loaded in the background
    reg.get()            # load the default release at startup so the first request is fast and errors surface early
    app.state.reg = reg
    drugs.warm()         # build/load the drug index in the background (~20 s first time)
    atlas_guide.warm()   # gene / pathway index for the gene entry point and briefing cards
    reg.get().warm_cos()   # histogram of every pair's cosine, for the percentile on the radar
    atlas_guide.warm_conf(reg.get())   # overall confidence of every disease (map colour), computed in the background
    yield


app = FastAPI(title="DisAtlas webapp", lifespan=lifespan)


@app.middleware("http")
async def _access_key_cookie(request, call_next):
    """GET /?key=<access key> stores the key as an HttpOnly cookie and redirects without it."""
    import hmac
    from fastapi.responses import RedirectResponse
    got = request.query_params.get("key")
    if got is None:
        return await call_next(request)
    key = os.environ.get("DISATLAS_ACCESS_KEY", "")
    resp = RedirectResponse(request.url.path or "/", status_code=303)
    if key and hmac.compare_digest(key.encode(), got.encode()):
        resp.set_cookie(chat.ACCESS_COOKIE, key, max_age=180 * 86400, httponly=True, samesite="strict",
                        secure=os.environ.get("DISATLAS_HTTPS") == "1")
    return resp


@app.middleware("http")
async def _chat_off_root(request, call_next):
    """DISATLAS_CHAT=off: the start page is the no-chat page."""
    from fastapi.responses import RedirectResponse
    from . import chat_providers
    if chat_providers.provider() == "off" and request.method == "GET" and request.url.path in ("/", "/index.html"):
        return RedirectResponse("nochat/", status_code=307)
    return await call_next(request)


@app.middleware("http")
async def _nochat_guard(request, call_next):
    """The /nochat/ page uses no language model. A request to the assistant routes that comes from that page is refused
    (the page also blocks them in the browser); opening the page is logged as a plain usage event."""
    from urllib.parse import urlparse
    from fastapi.responses import JSONResponse
    from . import usage_log as _usage
    root = (request.scope.get("root_path") or "").rstrip("/")     # reverse-proxy prefix, "" at /
    def _rel(path: str) -> str:
        return path[len(root):] if root and (path == root or path.startswith(root + "/")) else path
    p = _rel(request.url.path)
    if p.startswith("/api/chat"):
        if _rel(urlparse(request.headers.get("referer", "")).path).startswith("/nochat"):
            return JSONResponse({"detail": "the assistant is not available on this page"}, status_code=403)
    elif p in ("/nochat", "/nochat/") and request.method == "GET":
        try:
            _usage.append({"kind": "event", "session_id": None, "event": "open_nochat", "target": None})
        except Exception:  # noqa: BLE001 - logging must never break the page
            pass
    return await call_next(request)


def _msg(e: KeyError) -> str:
    return str(e.args[0]) if e.args else str(e)


def _store(release):
    try:
        return app.state.reg.get(release)
    except KeyError as e:
        raise HTTPException(404, _msg(e))
    except (FileNotFoundError, ValueError) as e:
        raise HTTPException(500, f"cannot load release {release}: {e}")


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/standalone")
def standalone_info():
    """The standalone annotation tool of the earlier web app is not part of this release."""
    return {"available": False}


@app.get("/api/data_status")
def data_status():
    """Which release data files the web interface found (no paths outside the data folder, no contents)."""
    from . import release_data as rd
    return {"data_dir": os.path.relpath(cfg.DATA, cfg.REPO), "files": rd.status()}


@app.get("/api/version")
def version():
    """Webapp version, build hash of the served code and server start time (shown at the top left)."""
    from .version import info
    return info()


@app.get("/api/releases")
def releases():
    reg = app.state.reg
    return {"default": reg.default, "releases": reg.releases(), "disease_meta": reg.meta_path}


@app.get("/api/info")
def info(release: str | None = None):
    return _store(release).info()


@app.get("/api/diseases")
def diseases(q: str = "", limit: int = Query(25, ge=1, le=200), offset: int = Query(0, ge=0), release: str | None = None,
             browse: bool = False, shuffle: int = Query(0, ge=0)):
    """browse=1: paged dropdown search (empty q lists every disease A-Z; 1+ characters filter); returns total."""
    s = _store(release)
    if browse:
        rows, total = s.search_page(q, limit, offset, shuffle=shuffle)
        return {"release": s.version, "results": rows, "total": total, "offset": offset}
    return {"release": s.version, "results": s.search(q, limit)}


@app.get("/api/pair")
def pair(a: str, b: str, release: str | None = None):
    s = _store(release)
    try:
        return {"release": s.version, **s.pair(a, b)}
    except KeyError as e:
        raise HTTPException(404, _msg(e))


@app.get("/api/neighbours/{disease_id}")
def neighbours(disease_id: str, k: int = Query(50, ge=1, le=1000), by: str = Query("probability", pattern="^(probability|cosine)$"),
               disease_class: str | None = Query(None, pattern="^(rare|common)$"), release: str | None = None):
    s = _store(release)
    try:
        r = s.neighbours(disease_id, k=k, by=by, disease_class=disease_class)
    except KeyError as e:
        raise HTTPException(404, _msg(e))
    infectious_rule.flag_rows(r["rows"])                 # H51 display flag only; rows, ranks and scores unchanged
    return {"release": s.version, **r, "infectious_rule": _h51_note()}


def _h51_note() -> dict:
    i = infectious_rule.info()
    return dict(ok=i.get("ok", False), root=i.get("root"), mondo_data_version=i.get("mondo_data_version"),
                n_node_ids=i.get("n_node_ids"), display_only=True)


@app.get("/api/display_rules")
def display_rules_info():
    """The interpretation display rules shared with the manuscript (display only): H51 infectious, hub, H54 specificity."""
    return {**infectious_rule.rules_info(), "specificity": infectious_rule.spec_info(), "walk_trace": walk_trace.info()}


@app.get("/api/hub_diseases")
def hub_diseases():
    """v4.10.0: the hub-disease list (display rule; top 1% by number of neighbours) so the page can shade hub diseases on
    the drug card, the map drug layer and chat links. Nothing is hidden by the app; the user can toggle them."""
    i = infectious_rule.hub_info()
    return {"ok": bool(i.get("ok")), "ids": sorted(infectious_rule._hubs()["ids"]), "n_hubs": i.get("n_hubs", 0),
            "degree_p99": i.get("degree_p99"), "n_diseases": i.get("n_diseases"), "rule": i.get("rule"), "tooltip": i.get("tooltip")}


@app.get("/api/broad_terms")
def broad_terms():
    """The broad-term display rule: very broad MONDO categories left off the map (display only). Used by the map toggle and the help text."""
    return infectious_rule.broad_info()


@app.get("/api/group/{disease_id}")
def group(disease_id: str, release: str | None = None):
    """v4.11.0: a group anchor (a category and the atlas diseases below it). Display only; used by map:group chat links
    and the briefing's 'show the members' button."""
    from . import groups as _groups
    s = _store(release)
    if disease_id not in s.pos:
        raise HTTPException(404, "unknown disease id")
    g = _groups.info(s, disease_id)
    if g is None:
        raise HTTPException(404, "not a group: fewer than %d atlas diseases below it" % _groups.MIN_GROUP)
    return {"release": s.version, **g, "label": s.labels[s.pos[disease_id]], "ids": _groups.members(s, disease_id),
            "min_group": _groups.MIN_GROUP}


@app.get("/api/pair_shared")
def pair_shared(a: str, b: str, k: int = Query(100, ge=10, le=500), rules: bool = True, release: str | None = None):
    """Evidence trace for a pair: diseases in both A's and B's top-k neighbour lists (this release), ordered by the mean
    of their two probabilities. rules=1 applies the display rules (hubs flagged hub=true and listed after the others; infectious after non-infectious);
    rules=0 shows every shared neighbour in that order. Scores and ranks are the release's own, unchanged."""
    s = _store(release)
    try:
        na = s.neighbours(a, k=k)["rows"]; nbr = s.neighbours(b, k=k)["rows"]
    except KeyError as e:
        raise HTTPException(404, _msg(e))
    B = {r["disease_id"]: r for r in nbr}
    rows = []
    for r in na:
        o = B.get(r["disease_id"])
        if o is None or r["disease_id"] in (a, b):
            continue
        rows.append(dict(disease_id=r["disease_id"], label=r["label"], disease_class=r["disease_class"],
                         rank_a=r["rank"], rank_b=o["rank"], probability_a=r["probability"], probability_b=o["probability"],
                         probability_mean=(r["probability"] + o["probability"]) / 2))
    rows.sort(key=lambda x: -x["probability_mean"])
    for i, r in enumerate(rows, 1):
        r["shared_rank"] = i
    out = infectious_rule.order_intermediates(rows, rules=rules)
    return {"release": s.version, "a": s.disease(s.get(a)), "b": s.disease(s.get(b)), "k": k, "n_shared": len(rows),
            "rules_on": rules, **out, "display_rules": infectious_rule.rules_info()}



@app.get("/api/ideas")
def chat_ideas(n: int = Query(5, ge=1, le=8), seed: int | None = None, release: str | None = None):
    """Starter ideas for the chat panel, built from this release's diseases and genes (different on every page load
    unless seed is given). Text only; the chat answers each with its normal tools."""
    s = _store(release)
    return {"release": s.version, "seed": seed, "ideas": _ideas.ideas(s, n=n, seed=seed)}


@app.get("/api/pair_trace")
def pair_trace(a: str, b: str, rules: bool = True, rank: str = Query("specificity", pattern="^(contribution|specificity)$"),
               release: str | None = None, top: int = Query(25, ge=1, le=500)):
    """Walk-mass evidence trace of a pair (v3.2.0): the two-step walk mass M2 between A and B split into shared evidence
    modules, genes and shared neighbour diseases (item_attrib.py logic). rank=specificity orders the displayed rows by
    share x IDF then infectious last (H54); rank=contribution by share of walk mass (H51); rules=0 shows every row by
    share. Shares are the computed values, unchanged by the ordering. Not a pair score."""
    s = _store(release)
    try:
        da, db = s.disease(s.get(a)), s.disease(s.get(b))
    except KeyError as e:
        raise HTTPException(404, _msg(e))
    base = {"release": s.version, "a": da, "b": db, "rules_on": rules, "rank_requested": rank, "kind": "walk_trace",
            "display_rules": {**infectious_rule.rules_info(), "specificity": infectious_rule.spec_info()}}
    if not walk_trace.available(s.version):
        why = ("The walk-mass trace is built for v3.2.0 only." if s.version != walk_trace.RELEASE
               else "The walk-mass trace is still loading or unavailable: " + str(walk_trace.info().get("error", "loading")))
        return {**base, "available": False, "reason": why}
    try:
        tr = walk_trace.trace(da["disease_id"], db["disease_id"])
    except KeyError as e:
        return {**base, "available": False, "reason": f"{_msg(e)} has no edges in the walk graph."}
    out = infectious_rule.rank_walk_trace(tr, rules=rules, rank=rank)
    n = {k_: len(out[k_]) for k_ in ("modules", "genes", "neighbours")}
    for k_ in ("modules", "genes", "neighbours"):
        out[k_] = out[k_][:top]
    return {**base, "available": True, "M2": tr["M2"], "n_total": n, "top": top, **out}


@app.get("/api/pair_figure")
def pair_figure_api(a: str, b: str, release: str | None = None):
    """Figure 4 d/e/f-style explanation of a disease pair: the walk-mass trace with the manuscript figure's display criteria
    (specificity order, infectious last, hubs left out, Orphanet/MONDO merge, top 8/5/3 and 5/3/2). Display only."""
    s = _store(release)
    try:
        da, db = s.disease(s.get(a)), s.disease(s.get(b))
    except KeyError as e:
        raise HTTPException(404, _msg(e))
    base = {"release": s.version, "a": da, "b": db, "kind": "pair_figure"}
    if da["disease_id"] == db["disease_id"]:
        return {**base, "available": False, "reason": "Pick two different diseases."}
    try:   # v4.14.0: similarity score and the rank of each disease among the other's neighbours (display only; the numbers of the Top-K table)
        base["similarity"] = s.pair_rank(da["disease_id"], db["disease_id"])
    except Exception as e:  # noqa: BLE001 - the explanation must still open without the score
        base["similarity"] = None
        base["similarity_error"] = str(e)[:120]
    if not walk_trace.available(s.version):
        why = ("The evidence trace is built for v3.2.0 only." if s.version != walk_trace.RELEASE
               else "The evidence trace is still loading or unavailable: " + str(walk_trace.info().get("error", "loading")))
        return {**base, "available": False, "reason": why}
    try:
        tr = walk_trace.trace(da["disease_id"], db["disease_id"])
    except KeyError as e:
        return {**base, "available": False, "reason": f"{_msg(e)} has no edges in the walk graph."}
    out = infectious_rule.rank_walk_trace(tr, rules=True, rank="specificity")
    return {**base, "available": True, "rank": out["rank"], "hub_a": infectious_rule.is_hub(da["disease_id"]), "hub_b": infectious_rule.is_hub(db["disease_id"]),
            "hub_tip": infectious_rule.hub_tooltip(), **pair_figure.build(out, tr["M2"])}


MAX_MULTI = 200


@app.get("/api/neighbours_multi")
def neighbours_multi(ids: str = Query(..., max_length=20000), k: int = Query(50, ge=1, le=1000),
                     by: str = Query("probability", pattern="^(probability|cosine)$"),
                     disease_class: str | None = Query(None, pattern="^(rare|common)$"), release: str | None = None):
    lst = [x.strip() for x in ids.split(",") if x.strip()]
    if not lst:
        raise HTTPException(422, "give at least one disease id")
    if len(lst) > MAX_MULTI:
        raise HTTPException(422, f"at most {MAX_MULTI} diseases can be averaged")
    s = _store(release)
    try:
        r = s.neighbours_multi(lst, k=k, by=by, disease_class=disease_class)
    except KeyError as e:
        raise HTTPException(404, _msg(e))
    infectious_rule.flag_rows(r["rows"])                 # H51 display flag only
    return {"release": s.version, **r, "infectious_rule": _h51_note()}


SET_CAP = set_trace.CAP


@app.get("/api/set_figure")
def set_figure_api(members: str = Query(..., max_length=4000), target: str = Query(...), release: str | None = None,
                   min_support: float = Query(set_trace.MIN_SUPPORT, ge=0.0, le=1.0),
                   top: int = Query(set_trace.LOO_TOP, ge=1, le=20)):
    """Why is a SET of selected diseases close to one target disease (v3.2.0): the walk-mass trace of every
    member against the target, averaged over the members with items a member does not share counted as zero.
    Every row carries k of n support, the mean share and the median and range over the members; rows below the
    support floor are kept and flagged. Returns the pair explorer's view model plus set support, leave-one-out
    stability, set coherence, coverage and one confidence label (app/set_trace.py). Display only, not a score."""
    s = _store(release)
    try:
        dt = s.disease(s.get(target))
    except KeyError as e:
        raise HTTPException(404, _msg(e))
    res, unknown, by_id = [], [], {}
    for x in members.split(","):
        x = x.strip()
        if not x:
            continue
        try:
            d = s.disease(s.get(x))
        except KeyError:
            unknown.append(x); continue
        res.append(d["disease_id"]); by_id[d["disease_id"]] = d
    pick = set_trace.select(res, dt["disease_id"])
    sel = [by_id[i] for i in pick["members"]]
    capped = pick["capped"]
    base = {"release": s.version, "kind": "set_figure", "target": dt, "members": sel, "n_members": len(sel),
            "cap": SET_CAP, "capped": capped, "unknown": unknown, "duplicates": pick["duplicates"], "min_support": min_support, "rank": "specificity",
            "display_rules": {**infectious_rule.rules_info(), "specificity": infectious_rule.spec_info()}}
    if len(sel) < 2:
        return {**base, "available": False,
                "reason": "Select at least two diseases other than the target; one disease against the target is the pair explanation."}
    if not walk_trace.available(s.version):
        why = ("The set explanation is built for v3.2.0 only." if s.version != walk_trace.RELEASE
               else "The evidence trace is still loading or unavailable: " + str(walk_trace.info().get("error", "loading")))
        return {**base, "available": False, "reason": why}
    ids = [d["disease_id"] for d in sel]
    try:
        pw = s.pairwise(ids)
    except Exception as e:  # noqa: BLE001 - the explanation must still open without the coherence number
        pw = {"error": str(e)[:120]}
    coh = set_trace.coherence(pw.get("mean"))
    per, no_trace = [], []
    for d in sel:
        try:
            tr = walk_trace.trace(d["disease_id"], dt["disease_id"])
        except (KeyError, RuntimeError) as e:
            no_trace.append(dict(disease_id=d["disease_id"], label=d["label"],
                                 reason=f"{_msg(e)} has no edges in the walk graph." if isinstance(e, KeyError) else str(e)[:160]))
            continue
        ranked = infectious_rule.rank_walk_trace(tr, rules=True, rank="specificity")
        per.append(set_trace.member_shares(ranked, d["disease_id"], dt["disease_id"], tr["M2"]))
    cover = dict(n_selected=len(sel), n_traced=len(per), fraction=(len(per) / len(sel)), no_trace=no_trace)
    if not per:
        return {**base, "available": False, "coverage": cover,
                "reason": "None of the selected diseases has edges to the target in the walk graph."}
    meta = {k: {} for k in set_trace.LEVELS}
    extra: dict = {}
    for p in per:
        for k in set_trace.LEVELS:
            for i, mrow in p["meta"][k].items():
                meta[k].setdefault(i, mrow)
        for i, x in p["extra"].items():       # the via-modules shown are those of the member that shares it most
            if x["share"] > (extra.get(i) or {}).get("share", -1.0):
                extra[i] = x
    agg, idfs = {}, {}
    for k in set_trace.LEVELS:
        idfs[k] = {i: (mrow.get("idf")) for i, mrow in meta[k].items()}
        agg[k] = set_trace.aggregate([p[k] for p in per], idfs[k], min_support)
    out = {k: set_trace.trace_rows(agg[k], meta[k], k, extra if k == "neighbours" else None) for k in set_trace.LEVELS}
    m2 = sum(p["M2"] for p in per) / len(per)
    view = pair_figure.build(out, m2)
    stats = {str(r["item"]): r["set"] for k in set_trace.LEVELS for r in out[k]}
    set_trace.annotate(view, stats)
    loo = set_trace.leave_one_out([p["modules"] for p in per], idfs["modules"], min_support, top=top)
    conf = set_trace.confidence(set_trace.cut_ties(agg["modules"], top), loo, cover["fraction"], coh)
    hub_nb = [dict(id=r["id"], label=(meta["neighbours"].get(r["id"]) or {}).get("label"), k=r["k"], n=r["n"],
                   mean_share=r["mean_share"]) for r in agg["neighbours"] if (meta["neighbours"].get(r["id"]) or {}).get("hub")]
    return {**base, "available": True, "M2_mean": m2, "coverage": cover, "coherence": coh,
            "pairwise": {k: pw.get(k) for k in ("mean", "min", "max", "n", "error")},
            "leave_one_out": loo, "confidence": conf, "n_total": {k: len(agg[k]) for k in set_trace.LEVELS},
            "hub_neighbours": hub_nb[:10], "n_hub_neighbours": len(hub_nb),
            "hub_target": infectious_rule.is_hub(dt["disease_id"]), "hub_tip": infectious_rule.hub_tooltip(),
            "member_M2": [dict(disease_id=p["member"], M2=p["M2"]) for p in per], **view}


app.include_router(chat.router)
app.include_router(map_router)
app.include_router(drugs.router)
app.include_router(atlas_guide.router)
app.include_router(annotations_api.router)

app.mount("/", StaticFiles(directory=os.path.join(_WEBAPP_ROOT, "static"), html=True), name="static")
