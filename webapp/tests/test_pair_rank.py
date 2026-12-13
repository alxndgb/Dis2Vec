"""v4.14.0: Store.pair_rank gives the same score and rank as the row of the Top-K table (Store.neighbours), in both directions."""
import os, sys
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app.store import ReleaseStore as Store  # noqa: E402


class Fake:
    """Just enough of Store for neighbours() and pair_rank(): deterministic per-seed probabilities with a few ties."""
    score_source = "test"

    def __init__(self, n=40, seeds=3):
        rng = np.random.default_rng(7)
        self.ids = ["D%d" % i for i in range(n)]
        self.P = np.round(rng.random((seeds, n, n)), 2)         # coarse values -> ties
        self.C = np.round(rng.random((n, n)), 2)
        self.disease_class = ["rare"] * n

    def get(self, d):
        return self.ids.index(d)

    def disease(self, i):
        return {"disease_id": self.ids[i], "label": "L" + self.ids[i]}

    def _scores(self, q, cols):
        PS = self.P[:, q, :][:, :, cols]
        return PS, PS.mean(0), self.C[q][:, cols]


def test_rank_matches_top_k_rows():
    f = Fake()
    for a, b in (("D3", "D17"), ("D0", "D39"), ("D12", "D5")):
        r = Store.pair_rank(f, a, b)
        for tag, (x, y) in (("ab", (a, b)), ("ba", (b, a))):
            rows = Store.neighbours(f, x, k=1000)["rows"]
            row = next(z for z in rows if z["disease_id"] == y)
            assert r["rank_" + tag] == row["rank"], (a, b, tag)
            if tag == "ab":
                assert abs(r["probability"] - row["probability"]) < 1e-12
                assert abs(r["cosine_mean"] - row["cosine_mean"]) < 1e-12
                assert abs(r["probability_sd"] - row["probability_sd"]) < 1e-12
        assert r["n_candidates"] == len(f.ids) - 1


def test_rank_by_cosine():
    f = Fake()
    r = Store.pair_rank(f, "D3", "D17", by="cosine")
    rows = Store.neighbours(f, "D3", k=1000, by="cosine")["rows"]
    assert r["rank_ab"] == next(z for z in rows if z["disease_id"] == "D17")["rank"]


if __name__ == "__main__":
    test_rank_matches_top_k_rows(); test_rank_by_cosine(); print("test_pair_rank: ok")
