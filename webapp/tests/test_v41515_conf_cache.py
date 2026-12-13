"""v4.15.15: the saved confidence levels are reused and are invalidated by a change of input. Run: python webapp/tests/test_v41515_conf_cache.py"""
import os, sys, tempfile, types
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ["DISATLAS_CONF_CACHE_DIR"] = tempfile.mkdtemp()
from app import atlas_guide as g

st = types.SimpleNamespace(version="vT", ids=["A", "B", "C"], score_source="matrix")
assert g._conf_load(st) is None, "nothing saved yet"
g._conf_save(st, {"A": 1, "B": 2, "C": 3})
assert g._conf_load(st) == {"A": 1, "B": 2, "C": 3}, "read back"
state = dict(done=0, total=3, rank=None, error=None)
g._conf_run(st, None, state)                       # must come from the file: this store has no neighbours()
assert state["rank"] == {"A": 1, "B": 2, "C": 3} and state.get("cached") and state["done"] == 3
st2 = types.SimpleNamespace(version="vT", ids=["A", "B", "D"], score_source="matrix")
assert g._conf_load(st2) is None, "a different disease list is not reused"
st3 = types.SimpleNamespace(version="vT", ids=["A", "B", "C"], score_source="live")
assert g._conf_load(st3) is None, "a different score source is not reused"
g._CONF_RULE += 1
assert g._conf_load(st) is None, "a new rule is not reused"
print("test_v41515_conf_cache: ok")
