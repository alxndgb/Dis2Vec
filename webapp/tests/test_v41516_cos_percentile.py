"""v4.15.16: the all-pairs cosine percentile of the radar. Run: python webapp/tests/test_v41516_cos_percentile.py"""
import os, sys, tempfile, threading, types
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
# repo-root modules (disatlas_config, disatlas_releases) are found through the line above
os.environ["DISATLAS_CONF_CACHE_DIR"] = tempfile.mkdtemp()
from app.store import ReleaseStore

def fake(X, ids):
    s = object.__new__(ReleaseStore)
    s.version, s.ids, s.pos, s.X, s._cos, s._cos_lock = "vT", ids, {d: i for i, d in enumerate(ids)}, X, None, threading.Lock()
    return s

rng = np.random.default_rng(0)
ids = ["D%d" % i for i in range(60)]
X = {}
for seed in (1, 2, 3):
    A = rng.normal(size=(60, 8)).astype(np.float32); X[seed] = A / np.linalg.norm(A, axis=1, keepdims=True)
st = fake(X, ids)
allc = np.array([np.mean([X[s][i] @ X[s][j] for s in X]) for i in range(60) for j in range(i + 1, 60)])
assert int(st.cosine_hist().sum()) == 60 * 59 // 2, "every pair counted once"
for a, b in (("D0", "D1"), ("D5", "D40"), ("D10", "D11")):
    c, p = st.cos_percentiles([(a, b)])[0]
    exact = 100.0 * float((allc <= c + 1e-6).mean())
    assert abs(p - exact) <= 100.0 / len(allc) + 1e-9, (p, exact)
assert all(0 <= p <= 100 for _, p in st.cos_percentiles([("D2", "D3"), ("D4", "D9")]))
st2 = fake(X, ids)                                  # a second store reads the saved file, no computation
st2.cosine_hist.__func__  # noqa: B018
saved = os.listdir(os.environ["DISATLAS_CONF_CACHE_DIR"]); assert any(f.startswith("cosine_hist_vT") for f in saved), saved
st2.X = None                                       # would fail if it computed again
st2._cos_key = lambda: st._cos_key()
assert int(st2.cosine_hist().sum()) == 60 * 59 // 2, "read from the file"
X2 = {k: v[::-1].copy() for k, v in X.items()}      # different embeddings: the saved file must not be reused
st3 = fake(X2, ids); assert st3._cos_key() != st._cos_key()
print("test_v41516_cos_percentile: ok")
