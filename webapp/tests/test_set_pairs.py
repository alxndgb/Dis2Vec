"""v4.15.6 selection-only pairs (/api/guide/set_pairs): every member pair with the score and rank the pair explorer shows,
closest first, the member means, the closeness label, the refusals, the cap, the unknown ids and the cache.
Synthetic store only - no release data, no server.
Run: python -m pytest -q webapp/tests/test_set_pairs.py  (or: python webapp/tests/test_set_pairs.py).
"""
import os
import sys
import types

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app import atlas_guide as A                                         # noqa: E402
from app import set_trace as S                                           # noqa: E402

DIS = {"D1": "alpha", "D2": "beta", "D3": "gamma", "D4": "delta"}
# score of the second disease in the first one's list, and its row number there
SCORE = {("D1", "D2"): (0.95, 1), ("D2", "D1"): (0.94, 2), ("D1", "D3"): (0.60, 40), ("D3", "D1"): (0.61, 30),
         ("D2", "D3"): (0.30, 900), ("D3", "D2"): (0.29, 950), ("D1", "D4"): (0.5, 5), ("D4", "D1"): (0.5, 6),
         ("D2", "D4"): (0.4, 7), ("D4", "D2"): (0.4, 8)}


class Store:
    version = "v3.2.0"
    ids = list(DIS)                       # the guide reads len(st.ids) for the all-pairs universe

    def __init__(self, mean=0.9):
        self.mean, self.calls, self.fail = mean, 0, set()

    def get(self, d):
        if d not in DIS:
            raise KeyError("unknown disease " + d)
        return d

    def disease(self, i):
        return dict(disease_id=i, label=DIS[i], disease_class="common", is_cancer=False)

    def pairwise(self, ids):
        self.calls += 1
        return dict(ids=list(ids), unknown=[], n=len(ids), mean=self.mean, min=0.3, max=0.95, matrix=[])

    def set_pair_scores(self, ids):
        out = {}
        for (a, b), (p, r) in SCORE.items():
            if a in ids and b in ids and (a, b) not in self.fail:
                out[(a, b)] = dict(rank=r, probability=p, probability_sd=0.01, n_candidates=1000)
        return out


def req(st):
    reg = types.SimpleNamespace(get=lambda release: st)
    return types.SimpleNamespace(app=types.SimpleNamespace(state=types.SimpleNamespace(reg=reg)))


def call(ids, st=None):
    st = st or Store()
    A._PAIRS_CACHE.clear()
    return A.guide_set_pairs(req(st), ids=ids, release=None)


def test_every_pair_closest_first_with_both_ranks():
    r = call("D1,D2,D3")
    assert r["available"] is True and r["kind"] == "set_pairs" and r["n_members"] == 3 and len(r["pairs"]) == 3
    assert [(p["a"], p["b"]) for p in r["pairs"]] == [("D1", "D2"), ("D1", "D3"), ("D2", "D3")]
    p = r["pairs"][0]
    assert (p["probability"], p["rank_ab"], p["rank_ba"], p["n_candidates"]) == (0.95, 1, 2, 1000)
    assert (p["a_label"], p["b_label"]) == ("alpha", "beta")
    assert [x["probability"] for x in r["pairs"]] == sorted((x["probability"] for x in r["pairs"]), reverse=True)


def test_member_means_and_least_close_member():
    r = call("D1,D2,D3")
    m = {x["disease_id"]: x for x in r["member_means"]}
    assert m["D1"]["n_pairs"] == 2 and abs(m["D1"]["mean_probability"] - (0.95 + 0.60) / 2) < 1e-12
    assert min(r["member_means"], key=lambda x: x["mean_probability"])["disease_id"] == "D3"


def test_closeness_label_and_summary_come_from_the_set_trace_rules():
    hi, lo = call("D1,D2", Store(mean=0.95)), call("D1,D2", Store(mean=0.2))
    assert hi["coherence"]["label"] != lo["coherence"]["label"]
    assert hi["coherence"] == S.coherence(0.95) and lo["coherence"]["heterogeneous"] is True
    assert hi["pairwise"] == dict(n=2, mean=0.95, min=0.3, max=0.95)


def test_direction_does_not_depend_on_the_order_of_the_ids():
    a, b = call("D3,D1,D2"), call("D2,D3,D1")
    assert [(p["a"], p["b"], p["probability"]) for p in a["pairs"]] == [(p["a"], p["b"], p["probability"]) for p in b["pairs"]]


def test_one_disease_is_refused_and_unknown_ids_are_reported():
    r = call("D1")
    assert r["available"] is False and "at least two" in r["reason"] and r["pairs"] == []
    r = call("D1,D2,NOPE")
    assert r["available"] is True and r["unknown"] == ["NOPE"] and r["n_members"] == 2 and len(r["pairs"]) == 1
    r = call("NOPE,ALSO")
    assert r["available"] is False and r["unknown"] == ["NOPE", "ALSO"]
    r = call("D1,D1,D2")
    assert r["duplicates"] == ["D1"] and len(r["pairs"]) == 1
    assert call("")["available"] is False


def test_cap_reports_the_extra_ids_and_never_scores_them():
    ids = ["D1", "D2", "D3", "D4"] + ["X%d" % i for i in range(S.CAP + 3)]
    r = call(",".join(ids))
    assert r["cap"] == S.CAP and r["n_members"] <= S.CAP
    assert len(r["capped"]) + len(r["unknown"]) + r["n_members"] >= len(ids) - len(r["duplicates"])


def test_a_pair_that_cannot_be_scored_is_listed_not_hidden():
    st = Store()
    st.fail = {("D1", "D3")}
    r = call("D1,D2,D3", st)
    assert len(r["pairs"]) == 2 and [(x["a"], x["b"]) for x in r["failed_pairs"]] == [("D1", "D3")]
    st2 = Store()
    st2.fail = set(SCORE)
    r2 = call("D1,D2", st2)
    assert r2["available"] is False and r2["pairs"] == [] and "could not be computed" in r2["reason"]


def test_cache_serves_the_same_selection_once_and_not_a_failed_answer():
    st = Store()
    A._PAIRS_CACHE.clear()
    first = A.guide_set_pairs(req(st), ids="D1,D2,D3", release=None)
    again = A.guide_set_pairs(req(st), ids="D3,D2,D1", release=None)
    assert st.calls == 1 and again["pairs"] == first["pairs"]
    st2 = Store()
    st2.fail = set(SCORE)
    A._PAIRS_CACHE.clear()
    A.guide_set_pairs(req(st2), ids="D1,D2", release=None)
    A.guide_set_pairs(req(st2), ids="D1,D2", release=None)
    assert st2.calls == 2, "a failed answer is not cached"
    A._PAIRS_CACHE.clear()
    for i in range(A._PAIRS_CACHE_MAX):
        A._PAIRS_CACHE[("v", (str(i),))] = {}
    A.guide_set_pairs(req(Store()), ids="D1,D2", release=None)
    assert len(A._PAIRS_CACHE) <= A._PAIRS_CACHE_MAX


if __name__ == "__main__":
    n = 0
    for k, f in sorted(list(globals().items())):
        if k.startswith("test_"):
            f(); n += 1
            print("ok", k)
    print("%d tests passed" % n)
