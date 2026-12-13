"""v4.12.0: pair_figure.build applies the manuscript Figure 4 display criteria to a ranked trace (synthetic trace; no atlas data)."""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import pair_figure as pf  # noqa: E402


def _mod(i, t, f, rank, lbl=None):
    return dict(item=i, label=lbl or i, type=t, frac_of_M2=f, display_rank=rank, reactome_infectious=False, n_diseases=5, idf=2.0)


def _trace():
    mods = [_mod("BROAD", "Broad similarity", 0.30, 0)] + [_mod(f"R{k}", "Reactome pathway", 0.02, k + 1) for k in range(10)]
    mods.insert(2, _mod("MN", "Mechanism node (automated)", 0.10, 11, "node x"))
    nb = [dict(neighbour="MONDO:1", label="hub disease", frac_of_M2=0.05, hub=True),
          dict(neighbour="MONDO:2", label="alpha", frac_of_M2=0.04), dict(neighbour="ORPHANET:2", label="alpha (orphanet)", frac_of_M2=0.04),
          dict(neighbour="MONDO:3", label="beta", frac_of_M2=0.03), dict(neighbour="MONDO:4", label="gamma", frac_of_M2=0.02),
          dict(neighbour="MONDO:5", label="delta", frac_of_M2=0.01)]
    genes = [dict(item=f"G{k}", label=f"GENE{k}", frac_of_M2=0.05 - 0.005 * k) for k in range(8)]
    return dict(modules=mods, genes=genes, neighbours=nb, n_hubs=1, broad_frac=0.30)


def test_build_applies_figure_criteria(monkeypatch=None):
    pf._EQ = {"ORPHANET:2": "MONDO:2"}
    try:
        r = pf.build(_trace(), 1.0)
    finally:
        pf._EQ = None
    assert all(m["id"] != "BROAD" for m in r["diagram"]["modules"]), "broad similarity is not an item"
    assert [len(r["diagram"][k]) for k in ("modules", "genes", "neighbours")] == [8, 5, 3]
    assert [len(r["bars"][k]) for k in ("modules", "genes", "neighbours")] == [5, 3, 2]
    ids = [n["id"] for n in r["diagram"]["neighbours"]]
    assert "MONDO:1" not in ids and "ORPHANET:2" not in ids and ids[0] == "MONDO:2", ids   # hub dropped, equivalent node merged
    assert r["n_hubs_dropped"] == 1 and r["n_merged"] == 1 and r["n_items"] == 11 and r["n_genes"] == 8
    comp = {c["group"]: c["share"] for c in r["composition"]}
    assert abs(comp["Broad similarity"] - 0.30) < 1e-9 and abs(comp["Pathway"] - 0.20) < 1e-9 and abs(comp["Mechanism node"] - 0.10) < 1e-9
    assert [c["group"] for c in r["composition"]][0] == "Broad similarity", "figure order of the evidence-type bar"
    assert [m["rank"] for m in r["diagram"]["modules"]] == list(range(1, 9)) and r["has_evidence"]
    assert any(m["short"] == "node x, automated node" for m in r["diagram"]["modules"]), "automated mechanism nodes are tagged"


def test_empty_trace_has_no_evidence():
    r = pf.build(dict(modules=[], genes=[], neighbours=[], n_hubs=0, broad_frac=0), 1.0)
    assert r["has_evidence"] is False and r["composition"] == []


BG_G = ("Broad similarity", "Phenotype, cell or tissue")


def test_categories_top50_background_and_links():
    mods = [_mod("BROAD", "Broad similarity", 0.30, 0)]
    mods += [_mod(f"REACTOME:R-HSA-{k}", "Reactome pathway", 0.004, k + 1) for k in range(70)]
    mods += [_mod(f"LITGO:GO:{k:07d}", "Literature GO process", 0.002, 100 + k) for k in range(3)]
    mods += [_mod(f"PATH:CL:{k:07d}", "Cell type (pathology)", 0.01 - 0.0001 * k, 200 + k) for k in range(60)]
    mods += [_mod("NAMED:x", "Named gene set", 0.02, 500), _mod("MECHNODE:AUTO:R-HSA-9", "Mechanism node (automated)", 0.01, 501)]
    genes = [dict(item=f"ENSEMBL:ENSG{k}", label=f"GENE{k}", frac_of_M2=0.02, idf=3.0) for k in range(5)]
    nb = [dict(neighbour="MONDO:2", label="alpha", frac_of_M2=0.04, top_modules_a="REACTOME:R-HSA-3;NOPE:1", top_modules_b="REACTOME:R-HSA-4", broad_frac_a=0.5, broad_frac_b=0.3)]
    r = pf.build(dict(modules=mods, genes=genes, neighbours=nb, n_hubs=0, broad_frac=0.3), 1.0)
    cats = {c["key"]: c for c in r["categories"]}
    assert [c["key"] for c in r["categories"]][-1] == "pheno" and cats["pheno"]["background"] is True, "phenotype/cell/tissue is last and background"
    assert cats["pathway"]["n"] == 70 and len(cats["pathway"]["rows"]) == 70 and len(cats["pathway"]["rows_share"]) == 70, "all rows kept"
    assert cats["pheno"]["n"] == 60 and len(cats["pheno"]["rows"]) == 60
    assert [x["rank"] for x in cats["pathway"]["rows"]] == list(range(1, 71))
    assert cats["pathway"]["rows"][0]["link"] == {"kind": "pathway", "id": "R-HSA-0"}
    assert cats["go"]["rows"][0]["link"]["kind"] == "process" and cats["go"]["rows"][0]["link"]["id"] == "GO:0000000"
    assert cats["mech"]["rows"][0]["link"] == {"kind": "pathway", "id": "R-HSA-9"} and "link" not in cats["named"]["rows"][0]
    assert cats["gene"]["rows"][0]["link"] == {"kind": "gene", "id": "ENSG0"}
    assert cats["nb"]["rows"][0]["via_a"] == ["REACTOME:R-HSA-3"] or cats["nb"]["rows"][0]["via_a"] == []
    assert r["default_tab"] == "pathway", r["default_tab"]
    assert all(x["type"] != "Cell type (pathology)" for x in r["headline"]["modules"]), "phenotype left out of the leading evidence"
    comp = {c["group"]: c for c in r["composition"]}
    assert comp["Phenotype, cell or tissue"]["background"] and comp["Broad similarity"]["background"] and not comp["Pathway"]["background"]
    # v4.13.1: broad similarity has its own (background) tab listing the neighbours that carry it; the top links are specific, coloured evidence
    br = cats["broad"]
    assert br["background"] is True and [c["key"] for c in r["categories"]].index("broad") < [c["key"] for c in r["categories"]].index("pheno")
    assert len(br["rows"]) == 1 and abs(br["rows"][0]["share"] - 0.5 * 0.04 * 0.8) < 1e-12 and br["rows"][0]["broad_a"] == 0.5
    assert len(r["links"]) == 5 and [x["rank"] for x in r["links"]] == [1, 2, 3, 4, 5]
    assert all(x["group"] not in BG_G and x["color"].startswith("#") for x in r["links"]), "links are specific evidence with an evidence-type colour"
    assert all(x["color"] for x in r["headline"]["genes"]) and all(x["color"] for x in r["headline"]["neighbours"])
