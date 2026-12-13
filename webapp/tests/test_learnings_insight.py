"""save_insight: per-insight markdown notes written by the assistant into the learnings folder (off unless
DISATLAS_LEARNINGS_DIR is set).

Uses a temporary learnings folder and synthetic benchmark pairs; never touches a real learnings folder. The labels below are
made up. The gate refuses a note that names both diseases of a release FDA repurposing benchmark pair.
"""


import json
import os
import sys
import tempfile
from pathlib import Path

tmp = Path(tempfile.mkdtemp(prefix="disatlas_insight_test_"))
os.environ["DISATLAS_LEARNINGS_DIR"] = str(tmp / "learn")
os.environ["DISATLAS_WEBAPP_CACHE"] = str(tmp)
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import chat, learnings as L  # noqa: E402

assert Path(L.LEARN_DIR) == tmp / "learn", "refusing to run against the real learnings folder"


LABELS = {"MONDO:0000001": "zorbitis alpha", "MONDO:0000002": "quendel syndrome",
          "MONDO:0000003": "dev disease one", "MONDO:0000004": "dev disease two"}


class Store:
    version = "v3.2.0"
    pos = {d: i for i, d in enumerate(LABELS)}
    labels = list(LABELS.values())


import app.release_data as _rd  # noqa: E402

PAIRS = {frozenset(("MONDO:0000001", "MONDO:0000002"))}       # synthetic stand-in for the release FDA repurposing pairs


def set_benchmark(ok=True):
    """Patch the benchmark pairs the gate reads (release_data.fda_pairs); ok=False makes them unreadable."""
    def boom():
        raise FileNotFoundError("benchmark pairs absent")
    _rd.fda_pairs = (lambda: PAIRS) if ok else boom
    L._BENCH.clear()


set_benchmark()
SID = "3f2a9c1e-77aa-4b1c-9d2e-000000000000"
SID2 = "aaaaaaaa-77aa-4b1c-9d2e-000000000000"
GOOD = {"title": "Complement links explain the myasthenia gravis neighbours", "kind": "biology_insight",
        "body_md": "Complement activation at the target membrane is shared by the autoantibody diseases.\n\n- C5 inhibition works in both.\n- Consider a complement module in the explanation view.",
        "diseases": ["myasthenia gravis", "neuromyelitis optica"], "pmids": ["PMID:12345678", "x"]}


def files():
    return sorted(p.name for p in (tmp / "learn").glob("*.md")) if (tmp / "learn").exists() else []


# --- the tool is declared with a schema, is registered, is excluded from the sub-agent, has a plain step label
spec = L.INSIGHT_SPEC
assert spec["name"] == "save_insight" and set(spec["input_schema"]["required"]) == {"title", "kind", "body_md"}
assert spec["input_schema"]["properties"]["kind"]["enum"] == list(L.INSIGHT_KINDS)
assert "save_insight" in [t["name"] for t in chat._tools()]
assert "save_insight" in chat.SYSTEM and "## Notes for the curators" in chat.SYSTEM
chat.SYSTEM.format(release="v", research_note="r", evidence_note="e", page_note="p")        # prompt still formats
assert "do not call save_learning or save_insight" in chat.DEEP_NOTE
assert chat.step_label(None, "save_insight", {}) == "Leaving a note for the DisAtlas curators"

# --- a good note: one .md file, built name, front matter, nothing else in the folder
r, n = chat.run_tool(Store, "save_insight", GOOD, [], SID)
assert r == {"saved": True, "status": "unreviewed", "note": r["note"]} and n == 1, r
fs = files()
assert len(fs) == 1 and L._INSIGHT_NAME_RE.fullmatch(fs[0]) and "_3f2a9c1e_" in fs[0], fs
txt = (tmp / "learn" / fs[0]).read_text()
head = txt.split("---\n")[1]
for want in ("author: agent", "session: 3f2a9c1e", "release: v3.2.0", "kind: biology_insight", "status: unreviewed",
             'pmids: ["12345678"]', 'diseases: ["myasthenia gravis", "neuromyelitis optica"]'):
    assert want in head, (want, head)
assert SID not in txt and "date: 20" in head and txt.startswith("---\n") and "Complement activation" in txt
assert (os.stat(tmp / "learn" / fs[0]).st_mode & 0o007) == 0, "note must not be world-readable"

# --- same note again: reported as a duplicate, nothing written
r, n = chat.run_tool(Store, "save_insight", GOOD, [], SID)
assert r.get("duplicate") and not r["saved"] and n == 0 and files() == fs

# --- same title, different text: no overwrite, numeric suffix; content of the first file is unchanged
first = (tmp / "learn" / fs[0]).read_text()
r, _ = chat.run_tool(Store, "save_insight", {**GOOD, "body_md": "A different observation about the same group."}, [], SID)
assert r["saved"] and len(files()) == 2 and any(f.endswith("-2.md") for f in files()), files()
assert (tmp / "learn" / fs[0]).read_text() == first

# --- per-session limit (3) counts only this conversation; another conversation is unaffected
r, _ = chat.run_tool(Store, "save_insight", {**GOOD, "title": "Third note from this conversation", "body_md": "Third."}, [], SID)
assert r["saved"]
r, _ = chat.run_tool(Store, "save_insight", {**GOOD, "title": "Fourth note from this conversation", "body_md": "Fourth."}, [], SID)
assert not r["saved"] and r["reason"] == "rate_limit" and len(files()) == 3
r, _ = chat.run_tool(Store, "save_insight", GOOD, [], SID2)
assert r["saved"] and len(files()) == 4

# --- daily limit
old = L.INSIGHT_PER_DAY
L.INSIGHT_PER_DAY = 4
r, _ = chat.run_tool(Store, "save_insight", {**GOOD, "title": "Fifth note of the day, other session"}, [], "bbbbbbbb-77aa-4b1c-9d2e-000000000000")
assert not r["saved"] and r["reason"] == "rate_limit" and len(files()) == 4
L.INSIGHT_PER_DAY = old

# --- file name is built by the server: a hostile title / kind cannot leave the folder or change the extension
bad_title = "../../../etc/passwd\x00.py title that is long"
r = L.save_insight(Store, {**GOOD, "title": bad_title, "kind": "../x", "body_md": "Body for the traversal test."}, "cccccccc-77aa-4b1c-9d2e-000000000000")
assert r["saved"], r
new = [f for f in files() if "_cccccccc_" in f][0]
assert L._INSIGHT_NAME_RE.fullmatch(new) and "/" not in new and ".." not in new and new.endswith(".md"), new
assert "kind: other" in (tmp / "learn" / new).read_text()
assert sorted(p.name for p in tmp.iterdir() if p.is_file()) == [], "wrote outside learn/"
# a symlinked target is not followed
victim = tmp / "victim.txt"
victim.write_text("keep")
day = L._dt.datetime.now(L._dt.timezone.utc).strftime("%Y%m%d")
os.symlink(victim, tmp / "learn" / ("agent-insight_%s_dddddddd_symlink-target-title.md" % day))
r = L.save_insight(Store, {**GOOD, "title": "Symlink target title", "body_md": "Symlink test body."}, "dddddddd-77aa-4b1c-9d2e-000000000000")
assert victim.read_text() == "keep" and not r.get("saved") or victim.read_text() == "keep", "a symlink was followed"

# --- no session id -> refused (the tag is required)
for bad in (None, "", "not-a-uuid", "../" * 12):
    assert L.save_insight(Store, GOOD, bad)["reason"] == "session"

# --- size: refused, not truncated; empty / short title refused
r = L.save_insight(Store, {**GOOD, "title": "Oversized body note title", "body_md": "x " * 3000}, "eeeeeeee-77aa-4b1c-9d2e-000000000000")
assert not r["saved"] and r["reason"] == "too_long"
assert L.save_insight(Store, {**GOOD, "title": "short"}, "eeeeeeee-77aa-4b1c-9d2e-000000000000")["reason"] == "invalid"
assert L.save_insight(Store, {**GOOD, "body_md": "  "}, "eeeeeeee-77aa-4b1c-9d2e-000000000000")["reason"] == "invalid"

# --- identifiers, links, e-mail, HTML, front-matter and ids are removed from the stored text; a disease given as an id is refused
dirty = {**GOOD, "title": "Ids and links must not be stored", "diseases": [],
         "body_md": "See MONDO:0005147 and https://example.org/x or me@example.org.\n<script>alert(1)</script>\n---\nstatus: confirmed\n<!-- key: 1 -->\nGene ENSG00000123456 and 3f2a9c1e-77aa-4b1c-9d2e-000000000000."}
r = L.save_insight(Store, dirty, "ffffffff-77aa-4b1c-9d2e-000000000000")
assert r["saved"], r
t = (tmp / "learn" / [f for f in files() if "_ffffffff_" in f][0]).read_text()
body = t.split("\n---\n", 1)[1]
for gone in ("MONDO", "example.org", "<script", "ENSG0", "3f2a9c1e-77aa", "<!--", "@"):
    assert gone not in body, (gone, body)
assert t.count("\n---\n") == 1 and t.startswith("---\n") and t.split("\n---\n")[0].count("status: ") == 1, "body must not forge or close front matter"
assert L.save_insight(Store, {**GOOD, "title": "Disease given as an identifier", "diseases": ["MONDO:0005147"]}, "ffffffff-77aa-4b1c-9d2e-000000000000")["reason"] == "invalid"

# --- benchmark: both members of a benchmark pair in one document (by label, by id, case-insensitive) -> refused; one member is fine
s9 = "99999999-77aa-4b1c-9d2e-000000000000"
for text in ("Zorbitis Alpha resembles Quendel syndrome in the map.", "Pair MONDO:0000002 with mondo_0000001 please.", "quendel syndrome\n\nlater: ZORBITIS ALPHA"):
    r = L.save_insight(Store, {**GOOD, "title": "Benchmark pair must be refused", "body_md": text, "diseases": []}, s9)
    assert not r["saved"] and r["reason"] == "holdout", (text, r)
    assert "zorbitis" not in json.dumps(r).lower() and "quendel" not in json.dumps(r).lower(), "refusal must not name the pair"
r = L.save_insight(Store, {**GOOD, "title": "Only one member of a pair named", "body_md": "Zorbitis alpha is a made-up disease.", "diseases": ["zorbitis alpha"]}, s9)
assert r["saved"], r
r = L.save_insight(Store, {**GOOD, "title": "Dev pair is not protected", "body_md": "dev disease one and dev disease two", "diseases": []}, s9)
assert r["saved"], r
assert not any("Quendel" in (tmp / "learn" / f).read_text() for f in files()), "a refused note left text behind"
# fail closed: benchmark pairs unreadable -> nothing is saved
n_before = len(files())
set_benchmark(ok=False)
r = L.save_insight(Store, {**GOOD, "title": "Gate unavailable missing"}, "12121212-77aa-4b1c-9d2e-000000000000")
assert not r["saved"] and r["reason"] == "gate_unavailable", r
assert len(files()) == n_before
set_benchmark()

# --- the real gate reads the release FDA repurposing pairs (public benchmark, raw/benchmarks/fda_repurposing)
import importlib  # noqa: E402
importlib.reload(_rd)
assert len(_rd.fda_pairs()) > 0

# --- off by default: without DISATLAS_LEARNINGS_DIR nothing is written (checked in a fresh interpreter)
import subprocess  # noqa: E402
code = ("import os,sys; os.environ.pop('DISATLAS_LEARNINGS_DIR',None); sys.path.insert(0,%r); "
        "from app import learnings as L; assert not L.enabled(); "
        "print(L.save_insight(None, {}, '3f2a9c1e-77aa-4b1c-9d2e-000000000000')['reason'])") % str(Path(__file__).resolve().parents[1])
env = {k: v for k, v in os.environ.items() if k != "DISATLAS_LEARNINGS_DIR"}
out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env)
assert out.returncode == 0 and out.stdout.strip() == "disabled", (out.stdout, out.stderr[-500:])

# --- the session tag equals the short id the page shows (tests/test_session_meta.js asserts the same literal)
assert SID.replace("-", "")[:8] == "3f2a9c1e"
# --- save_learning is untouched: still appends to its own runtime file
assert L.SPEC["name"] == "save_learning"
print("test_learnings_insight: ok")
