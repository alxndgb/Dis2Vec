"""v4.15.22: /nochat/ page. Run: python webapp/tests/test_v41522_nochat.py"""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
# repo-root modules are found through the line above
from fastapi.testclient import TestClient
from app import main

from app import usage_log
EV = []; usage_log.append = lambda e: EV.append(e)   # the test must not write to the real usage log
c = TestClient(main.app)
r = c.get("/nochat/")
assert r.status_code == 200 and "nochat/nochat.js" in r.text, r.status_code
assert "chat.js" not in r.text.replace("nochat.js", "") and "agent_bridge" not in r.text, "assistant scripts must not load"
assert c.get("/nochat/nochat.js").status_code == 200 and c.get("/nochat/nochat.css").status_code == 200
assert c.get("/").status_code == 200 and "chat.js" in c.get("/").text, "main page unchanged"
# a chat request that comes from the page is refused before it reaches the chat code
for path in ("/api/chat/events", "/api/chat"):
    for ref in ("http://x:8020/nochat/?disease=MONDO:0016244", "http://x:8020/nochat/"):
        rr = c.post(path, json={}, headers={"Referer": ref})
        assert rr.status_code == 403 and "not available" in rr.text, (path, rr.status_code)
assert any(e.get("event") == "open_nochat" for e in EV), "opening the page is logged as a plain event"
assert not any(e.get("kind") != "event" for e in EV), "nothing but plain events was logged"
print("test_v41522_nochat: ok")
