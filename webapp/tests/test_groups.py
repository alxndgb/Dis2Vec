"""Group anchors: membership from the release MONDO term table, info thresholds, link upgrade (synthetic tables only)."""
import os
import sys


sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import groups, map_links as ml, display_rules  # noqa: E402



class Store:
    version = "vT"
    ids = ["MONDO:0000001", "ORPHANET:10", "MONDO:0000010", "EFO_0000011", "MONDO:0000012", "MONDO:0000013",
           "MONDO:0000014", "MONDO:0000015", "MONDO:0000099", "MONDO:0000500"]
    pos = {d: i for i, d in enumerate(ids)}
    labels = ids


GUIDE = {"linked": set(), "ens_info": {}, "reactome": {"terms": {}, "names": {}}, "go": {"terms": {}, "names": {}}}


import pandas as _pd
from types import SimpleNamespace as _NS

MEMBERS = ["ORPHANET:10", "MONDO:0000010", "EFO_0000011", "MONDO:0000012", "MONDO:0000014", "MONDO:0000015", "MONDO:0000099"]
TERMS = _pd.DataFrame(dict(disease_id=MEMBERS + ["MONDO:0000014", "MONDO:0000001", "MONDO:0000012"],
                           term_id=["MONDO:0000001"] * 7 + ["MONDO:0000012", "MONDO:0000001", "MONDO:0000012"]))
NAMES = _pd.DataFrame(dict(term_id=["MONDO:0000001", "MONDO:0000012"], name=["root group", "child b"]))
_REAL_RD = groups.rd
_REAL_IS_BROAD = display_rules.is_broad


try:
    import pytest

    @pytest.fixture(autouse=True)
    def _restore():
        """Each test patches groups.rd and display_rules.is_broad; put the real ones back so other test files are unaffected."""
        yield
        groups.rd = _REAL_RD; display_rules.is_broad = _REAL_IS_BROAD; groups._state.clear()
except ImportError:          # run as a script without pytest
    pass


def _fake_rd(ok=True):
    def boom():
        raise FileNotFoundError("release MONDO table absent")
    return _NS(mondo_disease_terms=(lambda: TERMS) if ok else boom, mondo_terms=(lambda: NAMES) if ok else boom)


def setup():
    """Release MONDO term table (disease_id, term_id): the 7 members recorded under MONDO:0000001, one under MONDO:0000012."""
    groups._state.clear()
    groups.rd = _fake_rd()
    display_rules.is_broad = lambda d: d == "MONDO:0000001"
    return None


def test_members_and_info():
    p = setup()
    try:
        s = Store()
        m = groups.members(s, "MONDO:0000001")
        # equivalents (ORPHANET:10, EFO_0000011) are members; the obsolete child is dropped; the term itself is not a member
        assert "MONDO:0000001" not in m and "MONDO:0000013" not in m, m
        assert set(m) == {"ORPHANET:10", "MONDO:0000010", "EFO_0000011", "MONDO:0000012", "MONDO:0000014", "MONDO:0000015", "MONDO:0000099"}, m
        g = groups.info(s, "MONDO:0000001")
        assert g == {"id": "MONDO:0000001", "n_members": 7, "broad": True, "on_map": False}, g
        assert groups.info(s, "MONDO:0000012") is None                      # one member below it: ordinary disease
        assert groups.info(s, "MONDO:0000500") is None and groups.info(s, "MONDO:NOPE") is None
        assert groups.label_of("MONDO:0000001") == "root group"
    finally:
        groups.rd = _REAL_RD; groups._state.clear()


def test_missing_obo_never_raises():
    groups._state.clear()
    groups.rd = _fake_rd(ok=False)
    display_rules.is_broad = lambda d: False
    assert groups.members(Store(), "MONDO:0000001") == []
    assert groups.info(Store(), "MONDO:0000001") is None
    groups._state.clear()


def test_upgrade_and_clean():
    p = setup()
    try:
        s = Store()
        t = "See [root group](map:disease/MONDO:0000001) and [child a](map:disease/MONDO:0000010)."
        out = ml.upgrade_group_links(t, s)
        assert "(map:group/MONDO:0000001)" in out and "(map:disease/MONDO:0000010)" in out, out
        R = ml.Resolver(s, drug_ids=set(), guide=GUIDE, clusters=set())
        assert ml._clean_link("group", "MONDO:0000001", "", R) == "map:group/MONDO:0000001"
        assert ml._clean_link("group", "MONDO:0000012", "", R) == "map:disease/MONDO:0000012"   # not a group: falls back
        assert ml._clean_link("group", "MONDO:9", "", R) is None
        assert "map:group" in ml.SYSTEM_NOTE and "group=true" in ml.SYSTEM_NOTE
        # end to end: the model's disease link to the broad term leaves process_reply as a group link
        pr = ml.process_reply("A [root group](map:disease/MONDO:0000001) is broad.", s, {}, R)
        assert "(map:group/MONDO:0000001)" in pr["reply"], pr["reply"]
    finally:
        groups.rd = _REAL_RD; groups._state.clear()


def test_store_without_groups_is_harmless():
    class Bare:
        pos = {"MONDO:0000001": 0}
    groups._state.clear()
    groups.rd = _fake_rd(ok=False)
    display_rules.is_broad = lambda d: False
    assert ml.upgrade_group_links("[x](map:disease/MONDO:0000001)", Bare()) == "[x](map:disease/MONDO:0000001)"
    groups._state.clear()


if __name__ == "__main__":
    n = 0
    for k, v in sorted(globals().items()):
        if k.startswith("test_") and callable(v):
            v(); n += 1
    print(f"test_groups: {n} ok")
