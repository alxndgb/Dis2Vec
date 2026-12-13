"""v4.15.1 set briefing (/api/guide/briefing_set): gene recurrence with k of n, tier weighting, coverage,
pathway and drug support, the exclusion of the selected diseases from the closest list, and the refusals.
Synthetic store and synthetic gene index only - no release data, no server.
Run: python -m pytest -q webapp/tests/test_set_briefing.py  (or: python webapp/tests/test_set_briefing.py).
"""
import os
import sys
import types

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pandas as pd                                                      # noqa: E402

from app import atlas_guide as A                                         # noqa: E402
from app import set_trace as S                                           # noqa: E402

DIS = {"D1": "alpha", "D2": "beta", "D3": "gamma", "D4": "delta", "D5": "epsilon"}
# D1: AAA (tier 1) + BBB (tier 3); D2: AAA (tier 2) + CCC (tier 1); D3: AAA (tier 1); D4: nothing recorded
DIS_GENES = {"D1": {"E1": (1, 3), "E2": (3, 1)}, "D2": {"E1": (2, 2), "E3": (1, 1)}, "D3": {"E1": (1, 1)}, "D4": {}}
ENS = {"E1": {"symbol": "AAA", "name": "gene aaa"}, "E2": {"symbol": "BBB", "name": "gene bbb"},
       "E3": {"symbol": "CCC", "name": "gene ccc"}, "E4": {"symbol": None, "name": ""}}
REACTOME = dict(universe={"E1", "E2", "E3"}, M=3, gene_terms={"E1": ["T1"], "E2": ["T1"], "E3": ["T2"]},
                terms={"T1": {"E1", "E2"}, "T2": {"E3"}}, names={"T1": "pathway one", "T2": "pathway two"})
GO = dict(universe={"E1", "E2", "E3"}, M=3, gene_terms={"E1": ["G1"], "E2": ["G1"]},
          terms={"G1": {"E1", "E2"}}, names={"G1": "process one"})
INDEX = dict(dis_genes=DIS_GENES, ens_info=ENS, reactome=REACTOME, go=GO, linked=set(ENS), gene_dis={})


class Store:
    """The few store methods the briefing uses."""

    version = "v3.2.0"

    def __init__(self, mean=0.9, near=None):
        self.mean, self._near = mean, near

    def get(self, d):
        if d not in DIS:
            raise KeyError("unknown disease " + d)
        return d

    def disease(self, i):
        return dict(disease_id=i, label=DIS[i], disease_class="rare" if i == "D3" else "common",
                    is_cancer=(i == "D2"))

    def neighbours_multi(self, ids, k=10):
        rows = self._near if self._near is not None else [
            dict(rank=1, disease_id="D5", label=DIS["D5"], disease_class="common", probability=0.91, probability_sd=0.02),
            dict(rank=2, disease_id="D1", label=DIS["D1"], disease_class="common", probability=0.80, probability_sd=0.30)]
        return dict(rows=rows[:k])

    def pairwise(self, ids):
        return dict(ids=list(ids), unknown=[], n=len(ids), mean=self.mean, min=self.mean, max=self.mean, matrix=[])


def req(st):
    reg = types.SimpleNamespace(get=lambda release: st)
    return types.SimpleNamespace(app=types.SimpleNamespace(state=types.SimpleNamespace(reg=reg)))


def call(ids, st=None, **kw):
    st = st or Store()
    A.available, A._load = (lambda: True), (lambda: INDEX)
    return A.guide_briefing_set(req(st), ids=ids, release=None, k=kw.pop("k", 10),
                                min_support=kw.pop("min_support", 0.3))


def test_genes_recur_with_k_of_n():
    """A gene in every member outranks a gene in one of them, and each row carries k of n."""
    r = call("D1,D2,D3")
    assert r["available"] is True and r["n_members"] == 3
    g = {x["symbol"]: x for x in r["genes"]}
    assert r["genes"][0]["symbol"] == "AAA"
    assert (g["AAA"]["k"], g["AAA"]["n"]) == (3, 3) and g["AAA"]["support"] == 1.0
    assert g["BBB"]["k"] == 1 and abs(g["BBB"]["support"] - 1 / 3) < 1e-12
    assert g["BBB"]["below_support"] is False                               # 1 of 3 clears the 0.3 floor
    strict = {x["symbol"]: x for x in call("D1,D2,D3", min_support=0.5)["genes"]}
    assert strict["BBB"]["below_support"] is True and strict["AAA"]["below_support"] is False
    assert g["AAA"]["member_labels"] == ["alpha", "beta", "gamma"]
    assert [x["symbol"] for x in r["genes"]].index("AAA") < [x["symbol"] for x in r["genes"]].index("BBB")


def test_tier_weighting_breaks_equal_support():
    """Two genes in one member each: the better-supported tier comes first."""
    r = call("D1,D2")
    sym = [x["symbol"] for x in r["genes"]]
    assert sym[0] == "AAA"                                  # in both members
    assert sym.index("CCC") < sym.index("BBB")              # tier 1 in one member beats tier 3 in one member
    assert {x["symbol"]: x["support"] for x in r["genes"]}["CCC"] == 0.5


def test_coverage_lists_members_without_genes():
    """A member with no gene links is reported, not dropped, and the shares use the members that have genes."""
    r = call("D1,D2,D3,D4")
    assert r["coverage"]["n_selected"] == 4 and r["coverage"]["n_with_genes"] == 3
    assert abs(r["coverage"]["fraction"] - 0.75) < 1e-12
    assert [x["disease_id"] for x in r["coverage"]["no_genes"]] == ["D4"]
    assert {x["symbol"]: x for x in r["genes"]}["AAA"]["n"] == 3        # denominator = members with genes
    assert abs(r["confidence"]["numbers"]["coverage"] - 0.75) < 1e-12
    assert any("gene links recorded" in w for w in r["confidence"]["reasons"])
    assert "no gene links recorded" in r["text"]


def test_confidence_and_coherence_panel():
    """The panel is the set-trace one: five numbers, the thresholds and a label from them."""
    r = call("D1,D2,D3")
    assert r["coherence"]["label"] == "coherent" and r["pairwise"]["mean"] == 0.9
    assert set(r["confidence"]["numbers"]) >= {"support_top", "loo_stability", "coverage", "coherence", "spread_top"}
    assert r["confidence"]["rules"]["coherent"] == S.COH_HIGH
    # top rows are AAA (3 of 3) and the two singletons, so the mean support of the top list is 5/9
    assert abs(r["confidence"]["numbers"]["support_top"] - 5 / 9) < 1e-12
    assert r["confidence"]["numbers"]["coverage"] == 1.0
    assert r["confidence"]["label"] == "medium"             # shared gene, but two of the three top rows are singletons
    low = call("D1,D2,D3", st=Store(mean=0.1))
    assert low["coherence"]["heterogeneous"] is True and low["confidence"]["label"] == "low"
    assert "splitting" in low["coherence"]["text"]
    assert "the members are not close to each other" in low["confidence"]["reasons"]


def test_confidence_high_when_every_member_shares_the_top_rows():
    """High needs full support, a stable top list, full coverage and a coherent set."""
    saved = {d: dict(DIS_GENES.get(d, {})) for d in ("D4", "D5")}
    DIS_GENES["D4"], DIS_GENES["D5"] = {"E1": (1, 1)}, {"E1": (1, 1)}
    try:
        r = call("D3,D4,D5")
        assert [x["symbol"] for x in r["genes"]] == ["AAA"]
        assert r["confidence"]["numbers"]["support_top"] == 1.0 and r["confidence"]["numbers"]["loo_stability"] == 1.0
        assert r["confidence"]["label"] == "high"
    finally:
        for d, g in saved.items():
            DIS_GENES[d] = g


def test_pathways_carry_member_support():
    """Pathway and process rows say how many members put a gene in them."""
    r = call("D1,D2,D3")
    p = {x["name"]: x for x in r["pathways"]}
    assert p["pathway one"]["k"] == 3 and p["pathway one"]["n"] == 3        # AAA is in it, and all three have AAA
    assert p["pathway two"]["k"] == 1 and abs(p["pathway two"]["support"] - 1 / 3) < 1e-12
    ps = {x["name"]: x for x in call("D1,D2,D3", min_support=0.5)["pathways"]}
    assert ps["pathway two"]["below_support"] is True and ps["pathway one"]["below_support"] is False
    assert "AAA" in p["pathway one"]["genes"]
    assert r["processes"] and r["processes"][0]["k"] == 3


def test_closest_excludes_the_selected_diseases():
    """A member returned by the store is never shown as a neighbour of the set."""
    r = call("D1,D2,D3")
    assert [x["disease_id"] for x in r["nearest"]] == ["D5"]
    assert r["nearest"][0]["level"] in ("high", "medium", "low")
    assert r["nearest"][0]["k"] == 0                       # D5 has no genes in this synthetic index
    assert "no gene in common" in r["nearest"][0]["shared_text"]


def test_shared_genes_of_a_neighbour():
    """A neighbour that shares a gene reports it with the number of members behind it."""
    near = [dict(rank=1, disease_id="D4", label=DIS["D4"], disease_class="common", probability=0.9, probability_sd=0.01)]
    saved = dict(DIS_GENES["D4"])
    DIS_GENES["D4"] = {"E1": (1, 1)}
    try:
        r = call("D1,D2,D3", st=Store(near=near))
        n0 = r["nearest"][0]
        assert n0["shared_genes"] == ["AAA"] and n0["n_shared_genes"] == 1
        assert n0["k"] == 3 and n0["support"] == 1.0
        assert "3 of the 3 selected diseases" in n0["shared_text"]
    finally:
        DIS_GENES["D4"] = saved


def test_drugs_count_each_disease_once():
    """k of n over the members, one count per disease however many trials it has, best status kept."""
    from app import drugs as D
    df = pd.DataFrame([dict(disease_id="D1", compound_id="C1", compound_label="DRUG ONE", status="phase2", n_trials=4, max_phase=2, _r=0),
                       dict(disease_id="D1", compound_id="C1", compound_label="Drug one", status="phase3", n_trials=2, max_phase=3, _r=0),
                       dict(disease_id="D2", compound_id="C1", compound_label="Drug One", status="approved", n_trials=1, max_phase=4, _r=0),
                       dict(disease_id="D2", compound_id="C2", compound_label="DRUG TWO", status="phase1", n_trials=9, max_phase=1, _r=1)])
    saved = D._load
    D._load = lambda: dict(df=df)
    A._cache.pop("drugs_by_dis", None)
    try:
        rows, total = A._set_drugs(["D1", "D2", "D3"], {d: DIS[d] for d in DIS}, 3, 0.3)
        strict, _ = A._set_drugs(["D1", "D2", "D3"], {d: DIS[d] for d in DIS}, 3, 0.5)
    finally:
        D._load = saved
        A._cache.pop("drugs_by_dis", None)
    assert total == 2
    one = [x for x in rows if x["drug"].lower() == "drug one"][0]
    assert one["k"] == 2 and one["n"] == 3 and abs(one["support"] - 2 / 3) < 1e-12
    assert one["status"] == "approved"                      # best status over the members
    assert one["n_trials"] == 5                             # 4 from D1 (first row only, one count per disease) + 1 from D2
    assert one["member_labels"] == ["alpha", "beta"]
    assert rows[0]["drug"].lower() == "drug one"            # recurring drug first
    two = [x for x in rows if x["drug"].lower() == "drug two"][0]
    assert two["k"] == 1 and abs(two["support"] - 1 / 3) < 1e-12 and two["below_support"] is False   # floor 0.3
    assert [x for x in strict if x["drug"].lower() == "drug two"][0]["below_support"] is True        # floor 0.5


def test_one_disease_and_unknown_ids():
    """One usable disease is the pair case (refused); unknown and duplicate ids are reported, not fatal."""
    r = call("D1")
    assert r["available"] is False and "at least two" in r["reason"]
    r2 = call("D1,D1,D2,NOPE")
    assert r2["available"] is True and r2["n_members"] == 2
    assert r2["unknown"] == ["NOPE"] and r2["duplicates"] == ["D1"]


def test_cap_reports_the_extra_ids():
    """Beyond the cap the ids are reported, never silently used."""
    ids = ",".join(["D1", "D2", "D3"] * 6)
    r = call(ids)
    assert r["cap"] == S.CAP and r["n_members"] <= S.CAP
    assert r["duplicates"] and r["capped"] == []            # duplicates are removed before the cap applies


def test_no_genes_at_all():
    """A set with no gene links says so instead of showing empty tables."""
    r = call("D4,D5")
    assert r["available"] is True and r["genes"] == [] and r["n_genes"] == 0
    assert r["coverage"]["n_with_genes"] == 0 and r["pathways"] == [] and r["processes"] == []
    assert "No gene links are recorded for any of them" in r["text"]
    assert r["confidence"]["label"] == "low"


if __name__ == "__main__":
    n = 0
    for k, f in sorted(list(globals().items())):
        if k.startswith("test_"):
            f(); n += 1
            print("ok", k)
    print("%d tests passed" % n)
