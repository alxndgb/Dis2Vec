"""v4.5.0 map links: validation, auto-linking and follow-up extraction (no atlas data needed)."""
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import map_links as ml  # noqa: E402


class Store:
    pos = {"MONDO:0004979": 0, "MONDO:0005147": 1, "MONDO:0011122": 2, "ORPHANET:101992": 3,
           **{f"MONDO:00130{k:02d}": 4 + k for k in range(10)}}
    labels = ["asthma", "type 1 diabetes [x]", "obesity", "C2 deficiency"] + [f"dis{k}" for k in range(10)]


GUIDE = {"linked": {"ENSG00000077238"}, "ens_info": {"ENSG00000077238": {"symbol": "IL4R", "name": "IL-4 receptor"}},
         "reactome": {"terms": {"R-HSA-6785807": {"ENSG00000077238"}}, "names": {}}, "go": {"terms": {}, "names": {}}}
R = ml.Resolver(Store(), drug_ids={"CHEMBL1201828"}, guide=GUIDE, clusters={34})


def test_validate_keeps_valid_and_unwraps_unknown():
    t = ("See [asthma](map:disease/MONDO:0004979) and [made up](map:disease/MONDO:9999999), "
         "[IL4R](map:gene/IL4R), [dupilumab](map:drug/CHEMBL1201828), [bad drug](map:drug/X), "
         "[IL-4 signalling](map:pathway/R-HSA-6785807), [C34](map:cluster/34), [C99](map:cluster/99), "
         "[both](map:highlight/MONDO:0004979,MONDO:0005147,NOPE?label=Type 2), [x](map:launch/1), "
         "[colour](map:encode?colour_by=area_fine&evil=1), [fit](map:view/fit), [web](https://example.org)")
    out, kept, dropped = ml.validate_links(t, R)
    assert "[asthma](map:disease/MONDO:0004979)" in out
    assert "made up" in out and "MONDO:9999999" not in out
    assert "[IL4R](map:gene/ENSG00000077238)" in out              # symbol canonicalised to Ensembl
    assert "[dupilumab](map:drug/CHEMBL1201828)" in out and "map:drug/X" not in out
    assert "map:pathway/R-HSA-6785807" in out and "map:cluster/34" in out and "map:cluster/99" not in out
    assert "map:highlight/MONDO:0004979,MONDO:0005147?label=Type%202" in out and "NOPE" not in out
    assert "map:launch" not in out and "map:encode?colour_by=area_fine)" in out and "evil" not in out
    assert "[web](https://example.org)" in out
    assert kept == 8 and dropped == 4


def test_autolink_every_mention_and_skips_code():
    ents = {}
    ml.collect_entities({"results": [{"disease_id": "MONDO:0004979", "label": "asthma"},
                                     {"compound_id": "CHEMBL1201828", "label": "dupilumab"},
                                     {"symbol": "IL4R", "ensembl": "ENSEMBL:ENSG00000077238"},
                                     {"disease_id": "MONDO:0000000", "label": "not on map"}]}, ents)
    t = "`asthma` in code. Asthma and asthma again; dupilumab blocks IL4R. il4r lower. ## not here\n```\nIL4R\n```"
    out, n = ml.autolink(t, ents, R)
    assert out.count("](map:disease/MONDO:0004979)") == 2 and "[Asthma](map:disease/MONDO:0004979) and [asthma](map:disease/MONDO:0004979) again" in out
    assert "`asthma` in code" in out
    assert "[dupilumab](map:drug/CHEMBL1201828)" in out
    assert "[IL4R](map:gene/ENSG00000077238)" in out and "il4r lower" in out
    assert "```\nIL4R\n```" in out
    assert "not on map" not in out and n == 4


def test_autolink_respects_existing_links():
    ents = {"asthma": ("disease", "MONDO:0004979", "asthma")}
    t = "[asthma](map:disease/MONDO:0004979) then asthma."
    out, n = ml.autolink(t, ents, R)
    assert n == 1 and out == "[asthma](map:disease/MONDO:0004979) then [asthma](map:disease/MONDO:0004979)."
    assert "[[" not in out and out.count("map:") == 2


def test_followups_split_and_cap():
    t = "Answer.\n\n<followups>\n- Which genes drive this?\n- Compare with [asthma](map:disease/MONDO:0004979)?\n" \
        "3. A third one\n- fourth?\n- fifth dropped\n</followups>\n"
    pr = ml.process_reply(t, Store(), {}, R)
    assert pr["reply"] == "Answer." and len(pr["followups"]) == 3          # the prompt asks for exactly 3; extra lines are cut
    assert pr["followups"][1] == "Compare with [asthma](map:disease/MONDO:0004979)?"
    assert pr["followups"][2] == "A third one"
    pr2 = ml.process_reply("No block here.", Store(), {}, R)
    assert pr2["followups"] == [] and pr2["reply"] == "No block here."
    pr3 = ml.process_reply("Cut off.\n<followups>\n- one question", Store(), {}, R)   # unterminated block
    assert pr3["reply"] == "Cut off." and pr3["followups"] == ["one question"]


def test_raw_ids_become_named_links():
    st = Store()
    out, n = ml.name_ids("Asthma (MONDO:0004979) and the index (ORPHANET:101992). Single MONDO:0011122. "
                         "Unknown MONDO:9999999 stays. `MONDO:0004979` in code. [x](map:disease/MONDO:0004979)", st)
    assert "[Asthma](map:disease/MONDO:0004979) and" in out
    assert "the index ([C2 deficiency](map:disease/ORPHANET:101992))" in out
    assert "Single [obesity](map:disease/MONDO:0011122)" in out
    assert "MONDO:9999999 stays" in out and "`MONDO:0004979`" in out and "[x](map:disease/MONDO:0004979)" in out
    run = ", ".join(f"MONDO:00130{k:02d}" for k in range(10)) + ", MONDO:9999999"
    out, n = ml.name_ids("- Deficiencies: " + run, st)
    assert out.count("](map:disease/") == 6 and "and 4 more ([highlight all 10](map:highlight/MONDO:0013000," in out
    assert "(+1 not on this map)" in out and "9999999" not in out
    assert not re.search(r"(?<![/,\w])MONDO:00130", re.sub(r"\]\([^)]*\)", "]", out)), "no bare id left in visible text"
    out, _ = ml.name_ids("MONDO:0004979, MONDO:0005147, MONDO:0011122", st)
    assert out.startswith("[asthma](map:disease/MONDO:0004979), [type 1 diabetes (x)](map:disease/MONDO:0005147)")
    assert "([highlight these 3](map:highlight/MONDO:0004979,MONDO:0005147,MONDO:0011122))" in out
    out, _, _ = ml.validate_links(out, ml.Resolver(st, drug_ids=set(), guide={}, clusters=None))
    assert "map:highlight/MONDO:0004979,MONDO:0005147,MONDO:0011122" in out


def test_lexicon_links_names_tools_did_not_return():
    class St:
        pos = {"MONDO:0011030": 0, "MONDO:0016244": 1}
        labels = ["paroxysmal nocturnal hemoglobinuria", "atypical hemolytic-uremic syndrome"]
    G = {"linked": {"ENSG00000106804", "ENSG00000125730"},
         "ens_info": {"ENSG00000106804": {"symbol": "C5"}, "ENSG00000125730": {"symbol": "C3"}},
         "reactome": {"terms": {"R-HSA-166658": set()}, "names": {"R-HSA-166658": "Complement cascade"}},
         "go": {"terms": {}, "names": {}}}
    Rx = ml.Resolver(St(), drug_ids={"CHEMBL1201828"}, guide=G, clusters={5})
    ml._LEX.clear()
    import types, sys as _s
    fake = types.ModuleType("app.drugs")
    class _Col(list):
        def astype(self, _t): return self
    fake._load = lambda: {"summ": {"compound_id": _Col(["CHEMBL1201828"]), "label": _Col(["ECULIZUMAB"])}}
    import app as _pkg
    old_mod, old_attr = _s.modules.get("app.drugs"), getattr(_pkg, "drugs", None)
    _s.modules["app.drugs"] = fake; _pkg.drugs = fake      # the lexicon imports "from . import drugs"
    try:
        txt = ("**Eculizumab**, a C5 antibody, is approved for paroxysmal nocturnal hemoglobinuria. "
               "It blocks the complement cascade downstream of C3. Cluster C5 is unrelated. `C3` in code.")
        out, n = ml.autolink(txt, {}, Rx)
    finally:
        if old_mod is not None:
            _s.modules["app.drugs"] = old_mod
        else:
            _s.modules.pop("app.drugs", None)
        if old_attr is not None:
            _pkg.drugs = old_attr
        else:
            delattr(_pkg, "drugs")
        ml._LEX.clear()
    assert "**[Eculizumab](map:drug/CHEMBL1201828)**" in out, out
    assert "[C5](map:gene/ENSG00000106804) antibody" in out and "Cluster C5 is" in out
    assert "[paroxysmal nocturnal hemoglobinuria](map:disease/MONDO:0011030)" in out
    assert "[complement cascade](map:pathway/R-HSA-166658)" in out
    assert "[C3](map:gene/ENSG00000125730)." in out and "`C3`" in out


def test_screenshot_complement_text_is_fully_linked():
    class St:
        pos = {"MONDO:0100001": 0}
        labels = ["complement component 6 deficiency"]
    sy = {"C2": "E2", "C3": "E3", "C5": "E5", "C6": "E6", "C7": "E7", "C8A": "E8A", "C8B": "E8B", "C9": "E9",
          "CFH": "EH", "CFI": "EI", "CFB": "EB", "C5AR1": "EAR"}
    ens = {"ENSG%011d" % (k + 1): s for k, s in enumerate(sy)}
    sym2e = {s: e for e, s in ens.items()}
    names = {"CFH": "complement factor H", "CFI": "complement factor I", "CFB": "complement factor B", "C5AR1": "complement C5a receptor 1"}
    G = {"linked": set(ens) - {sym2e["C5AR1"]},
         "ens_info": {e: {"symbol": s, "name": names.get(s, "complement " + s)} for e, s in ens.items()},
         "gene_dis": {sym2e[s]: {"MONDO:0100001": ("A", 1)} for s in ("C5", "C6", "C7", "C8A", "C9")},
         "reactome": {"terms": {}, "names": {"R-HSA-166658": "Complement cascade"}},
         "go": {"terms": {"GO:0006956": {"x"}, "GO:0038178": {"y"}},
                "names": {"GO:0006956": "complement activation", "GO:0038178": "complement component C5a signaling pathway"}}}
    Rx = ml.Resolver(St(), drug_ids={"CHEMBL0000001"}, guide=G, clusters={5})
    ml._LEX.clear()
    try:
        txt = ("The complement cascade is central. C3 is cleaved; CFH and CFI restrain it.\n\n"
               "- **C5a receptor:** drugx blocks it.\n"
               "- Their shared genes are C3, CFH, CFB and CFI.\n"
               "- Most of the congenital complement deficiencies (C2, C3, C5 to C9, factor H, factor I) have no inhibitor.\n"
               "- A drug (anti-C5) helps C3-driven disease; C8 deficiency is rarer than cluster C8. CFH-like genes stay plain.")
        out = ml.process_reply(txt, St(), {"drugx": ("drug", "CHEMBL0000001", "drugx")}, Rx)
    finally:
        ml._LEX.clear()
    r = out["reply"]
    for w in ("C3", "CFH", "CFI", "CFB", "C2", "C5", "C9", "factor H", "factor I", "C5a receptor",
              "complement cascade", "drugx"):
        assert re.search(r"\[%s\]\(map:" % re.escape(w), r), (w, r)
    assert r.count("[C3](map:gene/") == 4 and r.count("[CFH](map:gene/") == 3, r
    assert "[C5a receptor](map:process/GO:0038178)" in r   # fixture has the specific term; production falls back
    assert "genes](map:highlight/MONDO:0100001" in r, r
    assert "[[" not in r and "](map:gene/%s)" % sym2e["C5AR1"] not in r
    assert out["link_stats"]["ranges"] == 1
    assert "anti-[C5](map:gene/" in r and "[C3](map:gene/" in r.split("anti-")[1] and "-driven" in r, r
    assert "[C8](map:highlight/MONDO:0100001" in r and "cluster C8." in r, r


def test_slash_joined_symbols_both_link():
    G = {"linked": {"ENSG1", "ENSG2"}, "ens_info": {"ENSG1": {"symbol": "C1R", "name": "a"}, "ENSG2": {"symbol": "C1S", "name": "b"}},
         "gene_dis": {}, "reactome": {"terms": {}, "names": {}}, "go": {"terms": {}, "names": {}}}
    class St:
        pos = {}; labels = []
    Rx = ml.Resolver(St(), drug_ids=set(), guide=G, clusters=set()); ml._LEX.clear()
    try:
        out, n = ml.autolink("C1r/C1s deficiency; C1R/C1S too; see map:gene/C1R and http://x.org/C1S", {}, Rx)
    finally:
        ml._LEX.clear()
    assert out.startswith("[C1r](map:gene/ENSG1)/[C1s](map:gene/ENSG2) deficiency; [C1R](map:gene/ENSG1)/[C1S](map:gene/ENSG2)"), out
    assert out.endswith("map:gene/C1R and http://x.org/C1S"), out


if __name__ == "__main__":
    for k, f in list(globals().items()):
        if k.startswith("test_") and k != "test_autolink_first_mention_only_and_skips_code":
            f()
    print("ok")
