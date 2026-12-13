"""v4.10.0 hub rule: hub diseases are flagged and listed after the others, never dropped (synthetic data only).
(The drug tool test was removed: the release data have no drug tables.) Run: python -m pytest -q
webapp/tests/test_display_rules_hubs.py  (or: python webapp/tests/test_display_rules_hubs.py)."""
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pandas as pd  # noqa: E402

from app import display_rules as dr  # noqa: E402

HUBS = {"SYN:H1", "SYN:H2"}
INF = {"SYN:I1", "SYN:H2"}          # SYN:H2 is both hub and infectious


def _synthetic():
    dr._state.clear(); dr._state.update(ids=set(INF), info=dict(ok=True, mondo_data_version="synthetic"))
    dr._hub_state.clear()
    info = dict(ok=True, n_hubs=len(HUBS), degree_p99=50.0, n_diseases=1000, rule="synthetic hub rule")
    info["tooltip"] = dr._hub_tooltip(info)
    dr._hub_state.update(ids=set(HUBS), info=info)
    dr._spec_state.clear(); dr._spec_state.update(info=dict(ok=False))


def _rows():
    ids = ["SYN:A", "SYN:H1", "SYN:I1", "SYN:B", "SYN:H2", "SYN:C"]
    return [dict(disease_id=i, label=i.lower(), shared_rank=k + 1, probability_mean=1 - k / 10) for k, i in enumerate(ids)]


def test_order_intermediates_keeps_hubs_and_orders_them_last():
    _synthetic()
    out = dr.order_intermediates(_rows(), rules=True)
    got = [r["disease_id"] for r in out["rows"]]
    assert len(got) == 6, got                                       # nothing dropped
    assert got == ["SYN:A", "SYN:B", "SYN:C", "SYN:H1", "SYN:I1", "SYN:H2"], got
    assert out["n_hubs"] == 2 and out["n_hidden_hubs"] == 0 and out["n_infectious"] == 2
    flags = {r["disease_id"]: r["hub"] for r in out["rows"]}
    assert flags["SYN:H1"] and flags["SYN:H2"] and not flags["SYN:A"]
    assert "at least 50 neighbours" in out["hub_tooltip"] and "1,000" in out["hub_tooltip"]
    assert [r["probability_mean"] for r in out["rows"] if r["disease_id"] == "SYN:H1"] == [0.9]   # values untouched


def test_order_intermediates_rules_off_keeps_order_and_flags():
    _synthetic()
    out = dr.order_intermediates(_rows(), rules=False)
    assert [r["disease_id"] for r in out["rows"]] == [r["disease_id"] for r in _rows()]
    assert sum(r["hub"] for r in out["rows"]) == 2


def test_rank_walk_trace_keeps_hub_neighbours():
    _synthetic()
    items = pd.DataFrame(dict(item=["M1", "BROAD", "G1"], level=["module", "module", "gene"], label=["m1", "broad", "g1"],
                              frac_of_M2=[0.4, 0.3, 0.1]))
    nb = pd.DataFrame(dict(neighbour=["SYN:H1", "SYN:A", "SYN:I1", "SYN:H2", "SYN:B"], label=list("habcd"),
                           frac_of_M2=[0.5, 0.2, 0.1, 0.1, 0.05]))
    out = dr.rank_walk_trace(dict(items=items, neighbours=nb), rules=True, rank="contribution")
    got = [r["neighbour"] for r in out["neighbours"]]
    assert len(got) == 5 and got == ["SYN:A", "SYN:B", "SYN:H1", "SYN:I1", "SYN:H2"], got
    assert out["n_hubs"] == 2 and out["n_hidden_hubs"] == 0
    assert [r["hub"] for r in out["neighbours"]] == [False, False, True, False, True]
    assert [r["display_rank"] for r in out["neighbours"]] == [1, 2, 3, 4, 5]
    raw = dr.rank_walk_trace(dict(items=items, neighbours=nb), rules=False, rank="contribution")
    assert [r["neighbour"] for r in raw["neighbours"]] == list(nb.neighbour)


def test_rules_info_says_hubs_are_shown():
    _synthetic()
    h = dr.rules_info()["hub"]
    assert h["shown"] is True and "neighbours" in h["tooltip"]


if __name__ == "__main__":
    for k, f in list(globals().items()):
        if k.startswith("test_") and callable(f):
            f(); print("ok", k)
