"""v4.15.0 set-based why close: the aggregation, support floor, leave-one-out stability, coherence thresholds,
confidence rules, member selection and the member/target side mapping (synthetic data only, no store, no server).
Run: python -m pytest -q webapp/tests/test_set_trace.py  (or: python webapp/tests/test_set_trace.py).
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app import set_trace as S  # noqa: E402


def test_zero_fill_mean():
    """An item one member shares strongly must not outrank an item every member shares (missing = zero)."""
    per = [{"A": 0.2, "B": 0.9}, {"A": 0.2}, {"A": 0.2}, {"A": 0.2}]
    rows = {r["id"]: r for r in S.aggregate(per, min_support=0.0)}
    assert abs(rows["A"]["mean_share"] - 0.2) < 1e-12
    assert abs(rows["B"]["mean_share"] - 0.225) < 1e-12      # 0.9 / 4, not 0.9
    assert rows["A"]["k"] == 4 and rows["B"]["k"] == 1
    assert rows["A"]["support"] == 1.0 and rows["B"]["support"] == 0.25
    assert S.aggregate(per, min_support=0.0)[0]["id"] == "B"  # 0.225 > 0.2 on the mean alone
    first = S.aggregate(per)[0]                               # with the support floor, A leads and B is flagged
    assert first["id"] == "A" and rows["A"]["below_support"] is False
    assert {r["id"]: r["below_support"] for r in S.aggregate(per)}["B"] is True


def test_median_range_and_spread():
    per = [{"A": 0.1}, {"A": 0.3}, {"A": 0.5}, {}]
    r = S.aggregate(per, min_support=0.0)[0]
    assert r["k"] == 3 and r["n"] == 4
    assert abs(r["mean_share"] - 0.225) < 1e-12
    assert abs(r["median_share"] - 0.2) < 1e-12               # over all four members: (0.1 + 0.3) / 2
    assert r["min_share"] == 0.0 and r["max_share"] == 0.5
    assert abs(r["spread"] - (((0.1 - 0.3) ** 2 + 0 + (0.5 - 0.3) ** 2) / 3) ** 0.5 / 0.3) < 1e-12
    assert S.aggregate([{"A": 0.4}], min_support=0.0)[0]["spread"] == 0.0


def test_support_floor_keeps_and_flags_rows():
    per = [{"A": 0.1, "R": 0.9}] + [{"A": 0.1} for _ in range(4)]
    rows = S.aggregate(per, min_support=0.5)
    ids = [r["id"] for r in rows]
    assert ids == ["A", "R"]                                  # the rare item is kept, but last
    assert rows[1]["below_support"] is True and rows[1]["k"] == 1


def test_idf_orders_equal_shares():
    per = [{"GEN": 0.3, "SPEC": 0.3}, {"GEN": 0.3, "SPEC": 0.3}]
    rows = S.aggregate(per, idf={"GEN": 1.0, "SPEC": 4.0})
    assert [r["id"] for r in rows] == ["SPEC", "GEN"]
    assert rows[0]["idf"] == 4.0 and abs(rows[0]["score"] - 1.2) < 1e-12


def test_leave_one_out_stability():
    shared = [{"A": 0.3, "B": 0.2, "C": 0.1} for _ in range(4)]
    loo = S.leave_one_out(shared, top=3)
    assert loo["top"] == ["A", "B", "C"] and loo["min_overlap"] == 3 and loo["stability"] == 1.0
    driven = [{"X": 0.9}] + [{"A": 0.1} for _ in range(3)]    # X is one member only
    loo2 = S.leave_one_out(driven, min_support=0.0, top=1)
    assert loo2["top"] == ["X"] and loo2["min_overlap"] == 0 and loo2["stability"] == 0.0
    assert len(loo2["overlaps"]) == 4
    assert S.leave_one_out([{"A": 0.5}], top=3)["stability"] == 1.0


def test_coherence_thresholds():
    assert S.coherence(0.9)["label"] == "coherent"
    assert S.coherence(S.COH_HIGH)["label"] == "coherent"
    assert S.coherence(0.5)["label"] == "mixed"
    assert S.coherence(0.2)["label"] == "heterogeneous"
    assert S.coherence(0.2)["heterogeneous"] is True
    assert S.coherence(0.9)["heterogeneous"] is False
    assert S.coherence(None)["label"] is None
    assert S.COH_LOW < S.COH_HIGH <= 1.0


def _rows(support, spread=0.1):
    return [dict(support=support, spread=spread) for _ in range(5)]


def test_confidence_rules():
    strong = S.confidence(_rows(1.0), dict(stability=1.0, min_overlap=5, n_top=5), 1.0, S.coherence(0.9))
    assert strong["label"] == "high" and strong["numbers"]["support_top"] == 1.0
    weak = S.confidence(_rows(0.2), dict(stability=0.2, min_overlap=1, n_top=5), 1.0, S.coherence(0.9))
    assert weak["label"] == "low"
    mid = S.confidence(_rows(0.6), dict(stability=0.6, min_overlap=3, n_top=5), 1.0, S.coherence(0.5))
    assert mid["label"] == "medium"
    het = S.confidence(_rows(1.0), dict(stability=1.0, min_overlap=5, n_top=5), 1.0, S.coherence(0.1))
    assert het["label"] == "low" and "not close to each other" in " ".join(het["reasons"])
    part = S.confidence(_rows(1.0), dict(stability=1.0, min_overlap=5, n_top=5), 0.8, S.coherence(0.9))
    assert part["label"] == "medium"                           # incomplete coverage cannot be "high"
    gone = S.confidence(_rows(1.0), dict(stability=1.0, min_overlap=5, n_top=5), 0.4, S.coherence(0.9))
    assert gone["label"] == "low"                              # fewer than half the members traced
    assert set(strong["numbers"]) >= {"support_top", "loo_stability", "spread_top", "coverage", "coherence"}


def test_select_caps_and_dedupes():
    ids = ["D%d" % i for i in range(S.CAP + 3)]
    p = S.select(ids + ["D0", "T", " "], "T")
    assert len(p["members"]) == S.CAP and p["members"] == ids[:S.CAP]
    assert p["capped"] == ids[S.CAP:] and p["duplicates"] == ["D0"]
    assert "T" not in p["members"] and p["cap"] == S.CAP
    assert S.select(["A", "A", "B"], "Z")["members"] == ["A", "B"]


def test_drop_selected():
    rows = [dict(disease_id="A"), dict(disease_id="N1"), dict(disease_id="B")]
    assert [r["disease_id"] for r in S.drop_selected(rows, ["A", "B"])] == ["N1"]
    assert len(S.drop_selected(rows, [])) == 3


def _ranked(share_item, in_a, in_b):
    return dict(modules=[dict(item="M1", label="m", type="Pathway", frac_of_M2=share_item, idf=2.0, n_diseases=7,
                              in_a=in_a, in_b=in_b)],
                genes=[dict(item="ENSEMBL:G1", label="G1", frac_of_M2=0.1, in_a=1, in_b=1)],
                neighbours=[dict(neighbour="MONDO:9", label="nb", frac_of_M2=0.2, broad_frac_a=0.4, broad_frac_b=0.1,
                                 top_modules_a="M1", top_modules_b="M2", hub=True)])


def test_member_target_sides_follow_the_sorted_pair():
    """walk_trace keys the pair by sorted ids, so in_a / in_b and the broad fractions must be mapped back."""
    low = S.member_shares(_ranked(0.5, 3, 9), "MONDO:0001", "MONDO:0009")      # member sorts first -> a = member
    high = S.member_shares(_ranked(0.5, 3, 9), "MONDO:0009", "MONDO:0001")     # member sorts second -> b = member
    assert low["meta"]["modules"]["M1"]["in_member"] == 3 and low["meta"]["modules"]["M1"]["in_target"] == 9
    assert high["meta"]["modules"]["M1"]["in_member"] == 9 and high["meta"]["modules"]["M1"]["in_target"] == 3
    assert low["extra"]["MONDO:9"]["broad_frac_member"] == 0.4
    assert high["extra"]["MONDO:9"]["broad_frac_member"] == 0.1
    assert low["extra"]["MONDO:9"]["top_modules_member"] == "M1"
    assert high["extra"]["MONDO:9"]["top_modules_member"] == "M2"
    assert low["modules"] == {"M1": 0.5} and low["neighbours"] == {"MONDO:9": 0.2}
    assert low["meta"]["neighbours"]["MONDO:9"]["hub"] is True
    assert S.member_shares(_ranked(0.5, 1, 1), "A", "B", 12.5)["M2"] == 12.5


def test_trace_rows_and_annotate_round_trip():
    per = [S.member_shares(_ranked(0.4, 1, 1), "MONDO:0001", "MONDO:0009"),
           S.member_shares(_ranked(0.2, 1, 1), "MONDO:0002", "MONDO:0009")]
    meta = {k: dict(per[0]["meta"][k]) for k in S.LEVELS}
    rows = S.aggregate([p["modules"] for p in per], {"M1": 2.0})
    tr = S.trace_rows(rows, meta["modules"], "modules")
    assert tr[0]["item"] == "M1" and abs(tr[0]["frac_of_M2"] - 0.3) < 1e-12
    assert tr[0]["display_rank"] == 1 and tr[0]["type"] == "Pathway" and tr[0]["n_diseases"] == 7
    assert tr[0]["set"]["k"] == 2 and tr[0]["set"]["n"] == 2
    nb = S.trace_rows(S.aggregate([p["neighbours"] for p in per]), meta["neighbours"], "neighbours",
                      {k: v for p in per for k, v in p["extra"].items()})
    assert nb[0]["neighbour"] == "MONDO:9" and nb[0]["broad_frac_a"] in (0.4, 0.1)
    view = dict(links=[dict(id="M1")], headline=dict(modules=[dict(id="M1")], genes=[], neighbours=[]),
                categories=[dict(rows=[dict(id="M1"), dict(id="OTHER")], rows_share=[dict(id="M1")])])
    S.annotate(view, {r["item"]: r["set"] for r in tr})
    assert view["links"][0]["set"]["support"] == 1.0
    assert view["headline"]["modules"][0]["set"]["k"] == 2
    assert view["categories"][0]["rows"][0]["set"]["n"] == 2
    assert "set" not in view["categories"][0]["rows"][1]


def test_cut_ties_does_not_slice_a_tie_group():
    """The cut is extended to the end of the tie group, and capped."""
    rows = [dict(id="A", score=1.0), dict(id="B", score=0.5), dict(id="C", score=0.5), dict(id="D", score=0.5),
            dict(id="E", score=0.4)]
    assert [r["id"] for r in S.cut_ties(rows, 2)] == ["A", "B", "C", "D"]
    assert [r["id"] for r in S.cut_ties(rows, 4)] == ["A", "B", "C", "D"]     # next score differs
    assert [r["id"] for r in S.cut_ties(rows, 1)] == ["A"]
    assert S.cut_ties(rows, 0) == [] and S.cut_ties([], 3) == []
    assert len(S.cut_ties([dict(id=str(i), score=0.5) for i in range(100)], 2)) == 2 * S.CUT_TIE_MAX
    flagged = [dict(id="A", score=0.5), dict(id="B", score=0.5, below_support=True)]
    assert [r["id"] for r in S.cut_ties(flagged, 1)] == ["A"]                 # a flagged row is a different group


def test_leave_one_out_ignores_tie_order():
    """Members that differ only in which equals they contribute do not count as instability."""
    per = [{"A": 1.0, "B": 1.0}, {"A": 1.0, "C": 1.0}, {"A": 1.0, "D": 1.0}]
    loo = S.leave_one_out(per, None, 0.0, top=2)
    assert loo["n_top"] == 4 and loo["top_requested"] == 2                    # A + the three tied at 1/3
    assert loo["stability"] >= 0.75


if __name__ == "__main__":
    n = 0
    for k, f in sorted(list(globals().items())):
        if k.startswith("test_"):
            f(); n += 1
            print("ok", k)
    print("%d tests passed" % n)
