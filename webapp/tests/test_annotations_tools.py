"""Annotation layer: API module and the assistant's set_map_encoding / annotate_by_field tools.

Runs against the release data (annotations are computed from data/ through app/release_data.py); skips if absent.
    python -m pytest -q webapp/tests/test_annotations_tools.py
"""
from types import SimpleNamespace

from app import annotations as ann, page_tools

REL = "v3.2.0"


def test_annotations_tools():
    main()


def main():
    A = ann.load(REL)
    if not A:
        import pytest
        pytest.skip("release data (data/zenodo) not present")
    ids = A["ids"]
    assert len(ids) == 13021 and set(ann.SERVED) <= set(A["columns"])
    assert "is_matched" not in A["columns"] and "match_family" not in A["columns"]
    fa = "MONDO:0100339"
    assert ann.value(REL, fa, "symptom_count") > 0 and ann.value(REL, fa, "gene_count") >= 1
    store = SimpleNamespace(version=REL, pos={d: i for i, d in enumerate(ids)}, labels=list(ids),
                            disease_class=["rare" if i % 2 else "common" for i in range(len(ids))])
    acts = page_tools.ActionList({})
    out, n = page_tools.run(store, "annotate_by_field", {"field": "pathway_count", "min_value": 1}, acts)
    assert out["ok"] and out["n"] == n == sum(1 for v in A["columns"]["pathway_count"] if v >= 1), out
    assert sum(out["by_class"].values()) == n and len(out["top"]) <= 12
    assert acts[0]["type"] == "layer" and len(acts[0]["ids"]) == n
    assert acts[1]["type"] == "map_encoding" and "pathway_count" in acts[1]["hover_fields"] and acts[1]["hover_note"]
    acts = page_tools.ActionList({})
    out, n = page_tools.run(store, "annotate_by_field", {"field": "gene_count", "min_value": 50, "size_by_field": True}, acts)
    assert out["ok"] and all(ann.value(REL, d, "gene_count") >= 50 for d in acts[0]["ids"]) and acts[1]["size_by"] == "gene_count"
    out, _ = page_tools.run(store, "annotate_by_field", {"field": "is_matched"}, page_tools.ActionList({}))
    assert "error" in out
    acts = page_tools.ActionList({})
    out, k = page_tools.run(store, "set_map_encoding", {"colour_by": "area_fine", "hide_categories": ["other"]}, acts)
    assert out["ok"] and k == 1 and acts[0] == {"type": "map_encoding", "colour_by": "area_fine", "hide_categories": ["other"]}
    out, k = page_tools.run(store, "set_map_encoding", {}, page_tools.ActionList({}))
    assert "error" in out and k == 0
    names = {s["name"] for s in page_tools.SPECS}
    assert {"set_map_encoding", "annotate_by_field"} <= names
    assert page_tools.label(store, "annotate_by_field", {"field": "pathway_count"})
    print("PASS test_annotations_tools")


if __name__ == "__main__":
    main()
