"""The web interface reads only the DisAtlas release data folder, and its numbers are those of the release.

  * boundary: every release file the app reads resolves inside disatlas_config.DATA; release_data.path() refuses anything
    else; no other app module reads data files or names paths outside the repository;
  * thresholds: the cosine confidence cut-offs equal the all-pairs quantiles in matrix_meta.json (rounded to 2 decimals);
  * end to end on the release data (skipped when data/zenodo is not unpacked): store, map, clusters, hub rule, infectious
    rule, Figure 4 trace and the release-graph trace.
"""
import json
import os
import re

import pytest

import disatlas_config as cfg
from app import release_data as rd

APP = os.path.join(cfg.WEBAPP, "app")
ZEN = os.path.join(cfg.DATA, "zenodo", "model_outputs")
have_zenodo = pytest.mark.skipif(not os.path.isdir(ZEN), reason="data/zenodo not unpacked")


def test_every_release_file_is_inside_the_data_folder():
    for k, rel in rd.FILES.items():
        p = rd.path(rel)
        assert os.path.commonpath([p, cfg.DATA]) == cfg.DATA, k
    assert os.path.commonpath([rd.path(rd.MODEL_DIR), cfg.DATA]) == cfg.DATA


@pytest.mark.parametrize("bad", ["../README.md", "/etc/passwd", "raw/../../src/disatlas/model.py"])
def test_path_refuses_anything_outside(bad):
    with pytest.raises(rd.OutsideRelease):
        rd.path(bad)


def test_data_folder_is_this_repository():
    assert cfg.DATA == os.path.realpath(os.environ.get("DISATLAS_DATA_DIR") or os.path.join(cfg.REPO, "data"))


READERS = re.compile(r"\b(read_parquet|read_csv|read_table|np\.load|pickle\.load|safetensors|json\.load\(open)\b")
OUTSIDE = re.compile(r"/(projects|oscache|scratch)/|processed_data|raw_data|DIS2VEC_|\.claude/settings|~/")


def _app_sources():
    for root, _, names in os.walk(APP):
        for n in names:
            if n.endswith(".py"):
                yield os.path.join(root, n)


def test_only_release_data_reads_data_files():
    offenders = []
    for p in _app_sources():
        if os.path.basename(p) == "release_data.py":
            continue
        for i, line in enumerate(open(p, encoding="utf-8"), 1):
            if READERS.search(line) and not line.lstrip().startswith("#"):
                offenders.append(f"{os.path.relpath(p, cfg.WEBAPP)}:{i}: {line.strip()[:120]}")
    # run-folder state, not release data: store.py's cosine-histogram cache and chat.py's session index
    RUN_STATE = (("app/store.py", "np.load(p)"), ("app/chat.py", "json.load(open(self.path))"))
    offenders = [o for o in offenders if not any(o.startswith(f) and s in o for f, s in RUN_STATE)]
    assert not offenders, "\n".join(offenders)


def test_no_paths_outside_the_repository():
    offenders = []
    for p in list(_app_sources()) + [os.path.join(cfg.WEBAPP, "disatlas_config.py")]:
        for i, line in enumerate(open(p, encoding="utf-8"), 1):
            if OUTSIDE.search(line):
                offenders.append(f"{os.path.relpath(p, cfg.WEBAPP)}:{i}: {line.strip()[:120]}")
    assert not offenders, "\n".join(offenders)


@have_zenodo
def test_thresholds_are_the_release_all_pairs_quantiles():
    from app import atlas_guide, set_trace
    q = json.load(open(os.path.join(ZEN, "cosine_matrix", "matrix_meta.json")))["cosine_quantiles"]
    assert atlas_guide.HIGH_COS == round(q["q99.9"], 2) and atlas_guide.MED_COS == round(q["q99"], 2)
    assert set_trace.COH_HIGH == round(q["q99"], 2) and set_trace.COH_LOW == round(q["q95"], 2)
    js = open(os.path.join(cfg.WEBAPP, "static", "map.js"), encoding="utf-8").read()
    assert "p >= %.2f && sd <= 0.05" % atlas_guide.HIGH_COS in js and "p >= %.2f && sd <= 0.12" % atlas_guide.MED_COS in js


@pytest.fixture(scope="module")
def store():
    if not os.path.isdir(ZEN):
        pytest.skip("data/zenodo not unpacked")
    from app import store as S
    return S.Registry().get()


@have_zenodo
def test_store_scores_are_release_cosines(store):
    assert len(store.ids) == 13021 and store.n_labelled == 13021
    m = rd.model()
    p = store.pair("MONDO:0016244", "MONDO:0100244")                           # aHUS - PNH
    assert p["probability"] == pytest.approx(m.score("MONDO:0016244", "MONDO:0100244"), abs=1e-6)
    assert p["score_kind"] == "cosine"
    nb = store.neighbours("MONDO:0016244", k=10)["rows"]
    assert [r["rank"] for r in nb] == list(range(1, 11))
    assert all(a["probability"] >= b["probability"] for a, b in zip(nb, nb[1:]))


@have_zenodo
def test_map_and_clusters_are_figure5(store):
    from app import map_api
    m = map_api._build(store)
    assert m["method"] == "isomap" and m["n"] == 13021 and m["n_unmapped"] == 0 and m["n_clusters"] == 55


@have_zenodo
def test_display_rule_sets(store):
    from app import display_rules as dr
    dr._state.clear(); dr._hub_state.clear(); dr._spec_state.clear()      # other test files load synthetic rule sets
    assert dr.info()["n_node_ids"] == 149
    h = dr.hub_info()
    assert h["ok"] and h["n_hubs"] == 131 and h["n_diseases"] == 13021


@have_zenodo
def test_traces(store):
    from app import display_rules as dr, pair_figure, walk_trace
    dr._state.clear(); dr._hub_state.clear(); dr._spec_state.clear()
    tr = walk_trace.trace("MONDO:0016244", "MONDO:0100244")
    assert tr["kind"] == "figure4"
    want = rd.fig4_items(); want = want[(want["pair"] == "aHUS-PNH") & (want["list"] == "gene")]
    assert set(tr["items"].query("level == 'gene'")["item"]) == set(want["item"])
    tr2 = walk_trace.trace("MONDO:0005011", "MONDO:0005101")
    assert tr2["kind"] == "release_graph" and tr2["M2"] > 0
    assert sum(c["share"] for c in tr2["composition"]) == pytest.approx(1.0, abs=1e-9)
    assert tr2["neighbours"]["frac_of_M2"].sum() == pytest.approx(1.0, abs=1e-9)
    v = pair_figure.build(dr.rank_walk_trace(tr2), tr2["M2"])
    json.dumps(v, allow_nan=False)


@have_zenodo
def test_drug_layer_from_release(store):
    from types import SimpleNamespace as NS
    from app import drugs, page_tools
    I = drugs._load()
    ev = rd.drug_events()
    assert set(ev["compound_id"]) <= set(I["by"])                                   # every event-time compound is searchable
    assert int((I["df"]["status"] == "approved").sum()) == len(rd.drug_si_approved().drop_duplicates(["drug", "disease_id"]))
    hit = drugs.search_drugs(q="eculizumab", limit=1)["results"][0]
    assert hit["compound_id"] == "CHEMBL:CHEMBL1201828" and hit["label"] == "Eculizumab" and hit["best"] == "approved"
    req = NS(app=NS(state=NS(reg=NS(get=lambda _r: store))))
    card = drugs.drug_diseases(req, id="CHEMBL1201828", release=None)
    st = {r["disease_id"]: r["status"] for r in card["on_map"]}
    assert st["MONDO:0100244"] == "approved" and st["MONDO:0016244"] == "approved"   # PNH, aHUS
    json.dumps(card, allow_nan=False)
    out, n = page_tools.run(store, "get_drug_diseases", {"compound_id": "CHEMBL:CHEMBL1201828"}, page_tools.ActionList({}))
    assert n == len(out["rows"]) > 0 and "SI mechanism-timeline" in out["note"]


@have_zenodo
def test_body_system_shows_names_not_ids(store):
    from app import annotations as ann
    A = ann.load(rd.RELEASE)
    vals = {v for v in A["columns"]["area_fine"] if v}
    names = set(rd.body_system_names().values())
    assert vals and not any(str(v).startswith("MONDO:") for v in vals), sorted(vals)[:5]
    assert vals <= names | {"multiple body systems"}


@have_zenodo
def test_trial_phases_are_used(store):
    from app import drugs
    I = drugs._load()
    tp = rd.trial_phase()
    assert set(tp["max_phase"]) <= {1, 2, 3, 4}
    ev = rd.drug_events()
    assert set(map(tuple, tp[["compound_id", "disease_id"]].to_numpy())) <= set(map(tuple, ev[["compound_id", "disease_id"]].to_numpy()))
    df = I["df"].set_index(["compound_id", "disease_id"])
    for c, d, p in tp.sample(200, random_state=0).itertuples(index=False):
        s = df.loc[(c, d), "status"]
        assert s == "approved" or STATUS_RANK[s] <= STATUS_RANK["phase%d" % p], (c, d, p, s)


STATUS_RANK = {s: i for i, s in enumerate(["approved", "phase4", "phase3", "phase2", "phase1", "other"])}
