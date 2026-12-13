"""v4.12.0: map:pair/A,B links: validation and the prompt note."""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import map_links as ml  # noqa: E402
from test_map_links import R  # noqa: E402


def test_pair_link_needs_two_known_distinct_diseases():
    t = ("[a](map:pair/MONDO:0004979,MONDO:0005147) [b](map:pair/MONDO:0004979) [c](map:pair/MONDO:0004979,MONDO:0004979) "
         "[d](map:pair/MONDO:0004979,MONDO:9999999) [e](map:pair/MONDO:0004979,MONDO:0005147,MONDO:0011122)")
    out, kept, dropped = ml.validate_links(t, R)
    assert "[a](map:pair/MONDO:0004979,MONDO:0005147)" in out
    assert "map:pair/MONDO:0004979)" not in out and "MONDO:9999999" not in out and "MONDO:0004979,MONDO:0004979" not in out
    assert "map:pair/MONDO:0004979,MONDO:0005147,MONDO:0011122" not in out        # three ids are ambiguous: plain text
    assert kept == 1 and dropped == 4, (kept, dropped)


def test_prompt_describes_pair_anchor():
    assert "map:pair/<id>,<id>" in ml.SYSTEM_NOTE and "pair" in ml.VERBS
