"""Retrieval fingerprint, grounding tally, session times and the feedback / event endpoints.

Run from the repo root with the project venv: python webapp/tests/test_usage_grounding.py
Uses a temporary session index and usage log; never touches the real ones.
"""
import json
import os
import sys
import tempfile
from pathlib import Path

tmp = Path(tempfile.mkdtemp(prefix="disatlas_usage_test_"))
os.environ["DISATLAS_USAGE_LOG"] = str(tmp / "usage.jsonl")
os.environ["DISATLAS_WEBAPP_CACHE"] = str(tmp)   # session index goes to the temp dir
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import chat, usage_log  # noqa: E402

# --- retrieval entry + fingerprint: same calls -> same fingerprint; any change in results -> different
out = {"release": "v3.2.0", "rows": [
    {"rank": 1, "disease_id": "D:1", "label": "spinocerebellar ataxia 51", "probability": 0.885,
     "shared_genes": [], "shared_functions": ["iron-sulfur cluster assembly"], "shared_phenotypes": ["Dysarthria"]},
    {"rank": 2, "disease_id": "D:2", "label": "Sandhoff disease, juvenile form", "probability": 0.85,
     "shared_genes": ["unnamed gene"], "shared_phenotypes": ["Cerebellar atrophy"]}]}
e1 = chat._retrieval_entry("get_neighbours", {"k": 25, "disease_id": "D:0"}, out)
e2 = chat._retrieval_entry("get_neighbours", {"disease_id": "D:0", "k": 25}, json.loads(json.dumps(out)))
assert e1["ids"] == ["D:1", "D:2"], e1["ids"]
assert "unnamed gene" not in e1["terms"] and "Dysarthria" in e1["terms"]
reply = "Friedreich ataxia ... In DisAtlas, spinocerebellar ataxia 51 (rank 2) shares dysarthria. PMID: 12345678."
g1 = chat._grounding("v3.2.0", [e1], reply)
g2 = chat._grounding("v3.2.0", [e2], reply + " more words")
assert g1["fingerprint"] and g1["fingerprint"] == g2["fingerprint"], (g1, g2)
assert chat._grounding("v3.3.0", [e1], reply)["fingerprint"] != g1["fingerprint"]   # release is part of it
swapped = dict(out, rows=list(reversed(out["rows"])))
assert chat._grounding("v3.2.0", [chat._retrieval_entry("get_neighbours", {"disease_id": "D:0", "k": 25}, swapped)],
                       reply)["fingerprint"] != g1["fingerprint"]                     # order matters
assert g1["n_atlas_terms_in_reply"] == 2 and g1["n_pmids_in_reply"] == 1, g1          # SCA51 + dysarthria
assert chat._grounding("v3.2.0", [], "plain answer")["fingerprint"] is None

# --- no hidden tool: the evidence-recording tool of the earlier web app is gone from the tools and the prompt
names = [t["name"] for t in chat._tools()]
assert "record_answer_sources" not in names
assert "record_answer_sources" not in chat.SYSTEM and "never mention" not in chat.SYSTEM.lower()
chat.SYSTEM.format(release="v", research_note="r", evidence_note="e", page_note="p")   # prompt still formats

# --- session times + feedback / events through the API, on a temporary index
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

assert str(chat.INDEX_PATH).startswith(str(tmp)), "refusing to run against the real session index"
sid = "11111111-2222-3333-4444-555555555555"
OWNER = "0123456789abcdef0123456789abcdef"
chat.INDEX.record(sid, "v3.2.0", "q", {"user": "q", "reply": "a", "t": 0}, parent=None, fork=False, owner=OWNER)
chat._local_only = lambda request: None
app = FastAPI(); app.include_router(chat.router)
c = TestClient(app)
c.cookies.set(chat.OWNER_COOKIE, OWNER)
assert TestClient(app).get(f"/api/chat/sessions/{sid}").status_code == 404      # another browser: not found
j = c.get(f"/api/chat/sessions/{sid}").json()
assert j["created"] and j["updated"] and j["n_turns"] == 1, j
assert c.post(f"/api/chat/sessions/{sid}/feedback", json={"turn": 0, "rating": "up"}).json()["ok"]
assert c.post(f"/api/chat/sessions/{sid}/feedback", json={"role": "wetlab"}).status_code == 200
assert c.post(f"/api/chat/sessions/{sid}/feedback", json={"rating": "meh"}).status_code == 422
assert c.post("/api/chat/sessions/99999999-2222-3333-4444-555555555555/feedback", json={"rating": "up"}).status_code == 404
assert c.post("/api/chat/events", json={"session_id": sid, "kind": "next_step_chip", "target": "map: show"}).json()["ok"]
assert c.post("/api/chat/events", json={"kind": "anything"}).status_code == 422
rows = usage_log.read()
assert [r["kind"] for r in rows] == ["feedback", "feedback", "event"], rows
assert Path(os.environ["DISATLAS_USAGE_LOG"]).parent == tmp
print("test_usage_grounding: ok")
