"""v4.9 session rename: title normalisation, _SessionIndex.rename (atomic, under the lock), custom titles kept by later
record() calls and copied by forks, and (when FastAPI is installed) the PATCH /api/chat/sessions/{id} route, including
the refusal for non-local clients.  The index and helpers are extracted from app/chat.py with ast, so the core tests need
neither FastAPI nor the SDK.  Run: python3 webapp/tests/test_session_rename.py   (or with pytest)"""
import ast, json, os, re, shutil, sys, tempfile, threading, time, types
from pathlib import Path

SRC = (Path(__file__).resolve().parents[1] / "app" / "chat.py").read_text()
WANT = {"_SessionIndex", "_title", "_strip_ui_context", "_clean_title", "TITLE_MAX", "_CTRL_RE", "_SID_RE"}
mod = ast.parse(SRC)
nodes = [n for n in mod.body if (isinstance(n, (ast.FunctionDef, ast.ClassDef)) and n.name in WANT) or
         (isinstance(n, (ast.Assign, ast.AnnAssign)) and any(getattr(t, "id", None) in WANT for t in (n.targets if isinstance(n, ast.Assign) else [n.target])))]
NS = {"re": re, "os": os, "json": json, "threading": threading, "time": time}
exec(compile(ast.Module(body=ast.parse("from __future__ import annotations").body + nodes,
                        type_ignores=[]), "chat_extract", "exec"), NS)
assert WANT <= NS.keys(), WANT - NS.keys()
clean, Index = NS["_clean_title"], NS["_SessionIndex"]

SID, SID2, FORK = "3f2a9c1e-77aa-4b1c-9d2e-0123456789ab", "aaaaaaaa-0000-4000-8000-000000000000", "bbbbbbbb-0000-4000-8000-000000000000"
OWN, OTHER = "0123456789abcdef0123456789abcdef", "fedcba9876543210fedcba9876543210"   # browser owner ids


def _tmp():
    d = tempfile.mkdtemp(dir=os.path.dirname(os.path.abspath(__file__)))   # local dir: some sandboxes block /tmp
    return d, os.path.join(d, "idx", "chat_sessions.json")


def _turn(u, r="a"):
    return {"user": u, "reply": r}


# ------------------------------------------------------------------------------------------------ normalisation
def test_clean_title_normalises():
    assert clean("  Iron   overload\tpair\n notes  ") == "Iron overload pair notes"
    assert clean("a\x00b\x07c\x1bd\x7fe\u200bf") == "abcdef"                 # control / zero-width removed
    assert clean("x \x00 y") == "x y"                                         # no double space left behind
    assert clean("Ünïcode – ok ✓") == "Ünïcode – ok ✓"
    assert clean("a" * 80) == "a" * 80
    assert clean("  " + "b" * 80 + "  ") == "b" * 80                          # trimmed before the length check


def test_clean_title_rejects():
    for bad in ["", "   ", "\n\t", "\x00\x01", "\u200b", "a" * 81, None, 5, ["x"]]:
        try:
            clean(bad)
        except ValueError:
            continue
        raise AssertionError(f"accepted {bad!r}")


# ------------------------------------------------------------------------------------------------ index
def test_rename_unknown_id_returns_none_and_does_not_create():
    d, p = _tmp()
    try:
        ix = Index(p)
        assert ix.rename(SID, "x") is None
        assert ix.get(SID) is None and not os.path.exists(p)
    finally:
        shutil.rmtree(d)


def test_rename_sets_title_and_flag_and_persists_atomically():
    d, p = _tmp()
    try:
        ix = Index(p)
        ix.record(SID, "v3.2.0", "first question about aromatase excess", _turn("q1"), None, False, owner=OWN)
        e0 = ix.get(SID)
        assert e0["title"].startswith("first question") and not e0.get("title_custom")
        seen = []
        real = os.replace
        NS["os"] = types.SimpleNamespace(**{k: getattr(os, k) for k in ("makedirs", "path")},
                                         replace=lambda a, b: (seen.append((a, b)), real(a, b)))
        try:
            e = ix.rename(SID, "Aromatase pair")
        finally:
            NS["os"] = os
        assert seen == [(p + ".tmp", p)], seen                                   # written to .tmp, then os.replace
        assert e["title"] == "Aromatase pair" and e["title_custom"] is True
        assert not os.path.exists(p + ".tmp")
        on_disk = json.load(open(p))[SID]                                         # a fresh index sees the new title
        assert on_disk["title"] == "Aromatase pair" and on_disk["title_custom"] is True
        assert on_disk["turns"] == [_turn("q1")] and on_disk["created"] == e0["created"]
        assert Index(p).list(OTHER) == [] and Index(p).list(None) == []          # other browsers see nothing
        assert ix.rename(SID, "Hijack", OTHER) is None and ix.get(SID, OTHER) is None
        row = Index(p).list(OWN)[0]
        assert row["title"] == "Aromatase pair" and row["title_custom"] is True and row["n_turns"] == 1
    finally:
        shutil.rmtree(d)


def test_custom_title_survives_later_turns():
    d, p = _tmp()
    try:
        ix = Index(p)
        ix.record(SID, "v3.2.0", "first", _turn("first"), None, False)
        ix.rename(SID, "My title")
        for k in range(3):
            ix.record(SID, "v3.2.0", f"follow-up {k}", _turn(f"f{k}"), SID, False)
        e = ix.get(SID)
        assert e["title"] == "My title" and e["title_custom"] is True and len(e["turns"]) == 4
    finally:
        shutil.rmtree(d)


def test_automatic_title_is_set_once():
    d, p = _tmp()
    try:
        ix = Index(p)
        ix.record(SID, "v3.2.0", "first", _turn("first"), None, False)
        ix.record(SID, "v3.2.0", "second question", _turn("second"), SID, False)
        assert ix.get(SID)["title"] == "first"
    finally:
        shutil.rmtree(d)


def test_fork_copies_parent_title():
    d, p = _tmp()
    try:
        ix = Index(p)
        ix.record(SID, "v3.2.0", "first", _turn("first"), None, False)
        ix.rename(SID, "Shared analysis")
        ix.record(FORK, "v3.3.0", "a new question", _turn("new"), SID, True)
        f = ix.get(FORK)
        assert f["title"] == "Shared analysis" and f.get("title_custom") is True and f["forked_from"] == SID
        assert len(f["turns"]) == 2 and ix.get(SID)["title"] == "Shared analysis" and len(ix.get(SID)["turns"]) == 1
        ix.record(SID2, "v3.2.0", "other", _turn("o"), None, False)               # an unrelated fork base
        ix.record("cccccccc-0000-4000-8000-000000000000", "v3.2.0", "q", _turn("q"), SID2, True)
        assert not ix.get("cccccccc-0000-4000-8000-000000000000").get("title_custom")
    finally:
        shutil.rmtree(d)


def test_rename_and_record_concurrently_keep_both():
    d, p = _tmp()
    try:
        ix = Index(p)
        ix.record(SID, "v3.2.0", "first", _turn("first"), None, False)
        ths = [threading.Thread(target=ix.record, args=(SID, "v3.2.0", f"t{k}", _turn(f"t{k}"), SID, False)) for k in range(8)]
        ths += [threading.Thread(target=ix.rename, args=(SID, f"Title {k}")) for k in range(4)]
        [t.start() for t in ths]
        [t.join() for t in ths]
        e = ix.get(SID)
        assert len(e["turns"]) == 9 and e["title"].startswith("Title ") and e["title_custom"] is True
    finally:
        shutil.rmtree(d)


# ------------------------------------------------------------------------------------------------ route (FastAPI)
def _route_client():
    try:
        import fastapi  # noqa: F401
        from fastapi.testclient import TestClient
    except Exception:
        return None
    # Build a minimal app around the real route function and guard (extracted, so the SDK and atlas are not needed).
    from fastapi import APIRouter, FastAPI, HTTPException, Request
    from pydantic import BaseModel, Field
    want = {"RenameRequest", "rename_session", "_local_only", "has_access_key", "_LOOPBACK", "ACCESS_COOKIE", "_own", "_owner",
            "_OWNER_RE", "OWNER_COOKIE"}
    rnodes = [n for n in mod.body if (isinstance(n, (ast.FunctionDef, ast.ClassDef)) and n.name in want) or
              (isinstance(n, ast.Assign) and any(getattr(t, "id", None) in want for t in n.targets))]
    d, p = _tmp()
    ns = dict(NS, router=APIRouter(prefix="/api/chat"), HTTPException=HTTPException, Request=Request, BaseModel=BaseModel,
              Field=Field, ALLOW_REMOTE=False, INDEX=Index(p), _cp=types.SimpleNamespace(allow_server_key=lambda: False))
    exec(compile(ast.Module(body=ast.parse("from __future__ import annotations").body + rnodes,
                            type_ignores=[]), "chat_routes", "exec"), ns)
    app = FastAPI()
    app.include_router(ns["router"])
    return TestClient(app), ns, d


def test_patch_route():
    got = _route_client()
    if got is None:
        print("  (FastAPI not installed: route test skipped)")
        return
    c, ns, d = got
    try:
        ns["INDEX"].record(SID, "v3.2.0", "first", _turn("first"), None, False, owner=OWN)
        c.cookies.set(ns["OWNER_COOKIE"], OWN)
        url = "/api/chat/sessions/"
        r = c.patch(url + SID, json={"title": "  New\n name  "})
        assert r.status_code == 200, r.text
        assert r.json()["title"] == "New name" and r.json()["title_custom"] is True
        assert ns["INDEX"].get(SID)["title"] == "New name"
        assert c.patch(url + "not-a-session-id", json={"title": "x"}).status_code == 400
        assert c.patch(url + SID2, json={"title": "x"}).status_code == 404
        for bad in ["", "   ", "\x00", "a" * 81]:
            assert c.patch(url + SID, json={"title": bad}).status_code in (400, 422), bad
        assert c.patch(url + SID, json={}).status_code == 422
        assert c.patch(url + SID, json={"title": 5}).status_code == 422
        assert ns["INDEX"].get(SID)["title"] == "New name"                       # failed calls change nothing
        other = type(c)(c.app)                                   # another browser (no owner cookie): not found
        assert other.patch(url + SID, json={"title": "Hijack"}).status_code == 404
        other.cookies.set(ns["OWNER_COOKIE"], OTHER)
        assert other.patch(url + SID, json={"title": "Hijack"}).status_code == 404 and ns["INDEX"].get(SID)["title"] == "New name"
        # a remote client without the access key is refused by _local_only, before any lookup
        loop = ns["_LOOPBACK"]
        ns["_LOOPBACK"] = set()                                # TestClient's host "testclient" now counts as remote
        os.environ["DISATLAS_ACCESS_KEY"] = "k" * 24          # with an access key set, remote browsers need its cookie
        remote = c
        r = remote.patch(url + SID, json={"title": "Hijack"})
        assert r.status_code == 403 and "locked" in r.json()["detail"], r.text
        r = remote.patch(url + SID2, json={"title": "Hijack"})
        assert r.status_code == 403
        assert ns["INDEX"].get(SID)["title"] == "New name"
        # the access-key cookie unlocks it
        os.environ["DISATLAS_ACCESS_KEY"] = "k" * 24
        try:
            remote.cookies.set("disatlas_key", "k" * 24)
            assert remote.patch(url + SID, json={"title": "With key"}).status_code == 200
        finally:
            os.environ.pop("DISATLAS_ACCESS_KEY", None)
            remote.cookies.clear(); remote.cookies.set(ns["OWNER_COOKIE"], OWN)
            ns["_LOOPBACK"] = loop
        assert c.patch(url + SID, json={"title": "Local again"}).status_code == 200
    finally:
        shutil.rmtree(d)


def test_route_is_guarded_in_source():
    m = re.search(r'@router\.patch\("/sessions/\{sid\}"\)\ndef rename_session\(sid: str, req: RenameRequest, request: Request\):\n(.*?)\n\n\n', SRC, re.S)
    assert m, "PATCH route missing"
    body = m.group(1)
    assert body.index("_local_only(request)") < body.index("_own(sid, request)") < body.index("_clean_title") < body.index("INDEX.rename")
    assert "INDEX.rename(sid, title, _owner(request))" in body                                  # scoped to this browser
    assert '"title": e.get("title"), "title_custom": bool(e.get("title_custom"))' in SRC      # get_session returns the flag


if __name__ == "__main__":
    fails = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn(); print("ok  ", name)
            except Exception as e:  # noqa: BLE001
                fails += 1; print("FAIL", name, repr(e))
    print("test_session_rename:", "ok" if not fails else f"{fails} failed")
    sys.exit(1 if fails else 0)
