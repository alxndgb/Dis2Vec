"""Session replay (v4.5.7): reopened conversations show the stored, processed turns and drop agent-runtime notices.
Functions are extracted from app/chat.py so the test needs neither the SDK nor the atlas.  Run: python3 webapp/tests/test_session_replay.py"""
import ast, re, sys, types
from pathlib import Path

SRC = (Path(__file__).resolve().parents[1] / "app" / "chat.py").read_text()
WANT = {"_ATTACH_NOTE", "_strip_attach_note", "_strip_ui_context", "_NOTICE_RE", "_TURN_FIELDS", "_transcript_pairs", "_inherited_count", "session_messages"}
mod = ast.parse(SRC)
nodes = [n for n in mod.body if (isinstance(n, ast.FunctionDef) and n.name in WANT) or
         (isinstance(n, (ast.Assign, ast.AnnAssign)) and any(getattr(t, "id", None) in WANT for t in (n.targets if isinstance(n, ast.Assign) else [n.target])))]
NS = {"re": re, "AGENT_CWD": "/tmp"}
exec(compile(ast.Module(body=nodes, type_ignores=[]), "chat_extract", "exec"), NS)
assert WANT <= NS.keys(), WANT - NS.keys()


class M:
    def __init__(self, type, content, parent=None):
        self.type, self.message, self.parent_tool_use_id = type, {"content": content}, parent


UI = "[Page the user is looking at right now (live UI state)\n- release on page: v3.2.0\n]\n"
NOTICE = ("<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<result>raw sub-agent result</result>\n"
          "</task-notification>")
RAW = [M("user", UI + "Explain why the top neighbours of the selected disease are related"),
       M("assistant", [{"type": "text", "text": "I'm still working on this. I'll report back when it finishes."}]),
       M("user", NOTICE),
       M("assistant", [{"type": "text", "text": "sub-agent text"}], parent="toolu_x"),
       M("assistant", [{"type": "text", "text": "Iron metabolism disease is an umbrella category."}])]
TURN = {"user": "Explain why the top neighbours of the selected disease are related",
        "reply": "[Iron metabolism disease](map:disease/MONDO:0000001) is an umbrella category.",
        "steps": [{"id": 1, "label": "Searching", "status": "done"}], "followups": ["What next?"],
        "actions": [{"type": "highlight", "ids": ["MONDO:0000002"], "label": "leads"}], "tools": [], "files": [],
        "model": "m1", "models": ["m1", "m2"]}


def run(raw, turns):
    NS["INDEX"] = types.SimpleNamespace(get=lambda sid: {"turns": turns, "cwd": "/tmp"})
    sdk = types.ModuleType("claude_agent_sdk"); sdk.get_session_messages = lambda sid, directory=None: raw
    sys.modules["claude_agent_sdk"] = sdk
    try:
        return NS["session_messages"]("s1")
    finally:
        sys.modules.pop("claude_agent_sdk", None)


def test_notice_is_not_a_user_message_and_interim_text_is_replaced():
    p = NS["_transcript_pairs"](RAW)
    assert len(p) == 1, p
    assert p[0]["user"].startswith("Explain why") and "Page the user" not in p[0]["user"]
    assert p[0]["reply"] == "Iron metabolism disease is an umbrella category.", p


def test_stored_turn_is_the_source_of_truth():
    out = run(RAW, [TURN])
    assert [m["role"] for m in out] == ["user", "assistant"], out
    a = out[1]
    assert a["content"] == TURN["reply"] and "](map:disease/" in a["content"]          # processed reply keeps map links
    assert a["followups"] == ["What next?"] and a["actions"] == TURN["actions"] and a["steps"] == TURN["steps"]
    assert a["models"] == ["m1", "m2"] and a["turn_index"] == 0
    assert not any("task-notification" in m["content"] or "still working" in m["content"] for m in out)


def test_fork_history_comes_from_transcript_without_notices():
    raw = [M("user", "first question"), M("assistant", [{"type": "text", "text": "first answer"}]),
           M("user", NOTICE), M("user", [{"type": "text", "text": "<system-reminder>x</system-reminder>"}])] + RAW
    out = run(raw, [TURN])
    assert [m["content"] for m in out[:2]] == ["first question", "first answer"], out
    assert len(out) == 4 and out[1].get("restored_from") == "transcript" and out[3]["content"] == TURN["reply"]


def test_legacy_session_without_index_uses_clean_transcript():
    out = run(RAW, [])
    assert [m["role"] for m in out] == ["user", "assistant"]
    assert out[1]["content"].startswith("Iron metabolism disease")


def test_missing_transcript_still_replays_index():
    out = run([], [TURN, dict(TURN, user="second", reply="two", attachments=[{"name": "a.png"}])])
    assert [m["content"] for m in out] == [TURN["user"], TURN["reply"], "second", "two"]
    assert out[2]["attachments"] == [{"name": "a.png"}]


def test_extra_transcript_pair_does_not_replay_the_first_turn_raw():
    # v4.10.17: a cancelled turn and a resent question leave 4 transcript pairs for 3 stored turns
    raw = []
    for q, a in [("Which diseases sit near CMT2B1?", "raw answer without links"), ("1+1", "x"), ("1+3", "y"), ("1+3", "z")]:
        raw += [M("user", q), M("assistant", [{"type": "text", "text": a}])]
    turns = [dict(TURN, user="Which diseases sit near CMT2B1?", reply="[CMT2B1](map:disease/MONDO:0011569) linked"),
             dict(TURN, user="1+1", reply="_(Cancelled.)_"), dict(TURN, user="1+3", reply="4")]
    out = run(raw, turns)
    assert [m["content"] for m in out if m["role"] == "user"] == ["Which diseases sit near CMT2B1?", "1+1", "1+3"], out
    assert not any(m.get("restored_from") == "transcript" for m in out), out
    assert out[1]["content"].startswith("[CMT2B1](map:disease/")


def test_alignment_falls_back_to_the_tail_when_texts_differ():
    raw = []
    for q, a in [("a", "1"), ("b", "2"), ("c", "3")]:
        raw += [M("user", q), M("assistant", [{"type": "text", "text": a}])]
    out = run(raw, [dict(TURN, user="typed differently", reply="r")])
    assert [m["content"] for m in out[:4]] == ["a", "1", "b", "2"] and len(out) == 6, out


if __name__ == "__main__":
    for k, f in list(globals().items()):
        if k.startswith("test_"):
            f()
    print("test_session_replay: ok")
