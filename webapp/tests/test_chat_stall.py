"""v4.10.3: a silent assistant engine ends the turn with a visible error; repeated stalls ask a supervised server
to restart; the supervisor restarts on exit code 75.

The chat module checks run in a child process with a temporary session cache, so importing app.chat here cannot
change what other tests (test_usage_grounding.py) see.  Run directly (python tests/test_chat_stall.py) or with pytest.
"""
import asyncio
import os
import subprocess
import sys
import tempfile
import textwrap
import time

HERE = os.path.dirname(os.path.abspath(__file__))


def _child():
    sys.path.insert(0, os.path.join(HERE, ".."))
    from app import chat
    chat.CHAT_FIRST_EVENT_S, chat.CHAT_IDLE_S, chat.CHAT_RESTART_AFTER_STALLS = 0.4, 0.6, 2
    os.environ.pop("DISATLAS_SUPERVISED", None)
    orig = chat._chat_turn_async_inner

    def reset():
        chat._STALL.update(consecutive=0, total=0, last=None)

    # 1. a silent engine is cut off, and the stall is counted
    reset()

    async def silent(*a, **k):
        await asyncio.sleep(30)
    chat._chat_turn_async_inner = silent
    t0 = time.time()
    try:
        asyncio.run(chat._chat_turn_async())
        raise AssertionError("silent engine was not cut off")
    except chat.ChatStalled:
        pass
    assert time.time() - t0 < 5
    assert chat._stall_info()["consecutive"] == 1

    # 2. an engine that keeps talking is never cut off, even when the turn is longer than both limits
    reset()

    async def chatty(*a, **k):
        for _ in range(8):
            await asyncio.sleep(0.25)
            chat._WD.get().touch()
        return {"ok": True}
    chat._chat_turn_async_inner = chatty
    assert asyncio.run(chat._chat_turn_async()) == {"ok": True}

    # 3. a good turn resets the consecutive count
    reset()
    chat._note_stall()

    async def fine(*a, **k):
        return {}
    chat._chat_turn_async_inner = fine
    asyncio.run(chat._chat_turn_async())
    assert chat._stall_info()["consecutive"] == 0 and chat._stall_info()["total"] == 1
    chat._chat_turn_async_inner = orig

    # 4. a restart is requested only when supervised and after repeated stalls
    fired = []
    chat._hard_exit = lambda: fired.append(1)

    class _Now:
        def __init__(self, delay, fn):
            self.fn, self.daemon = fn, True

        def start(self):
            self.fn()
    chat.threading.Timer = _Now
    reset()
    chat._note_stall()
    chat._note_stall()
    assert fired == [], "unsupervised server must never exit"
    os.environ["DISATLAS_SUPERVISED"] = "1"
    reset()
    chat._note_stall()
    assert fired == [], "one stall is not enough"
    chat._note_stall()
    assert fired == [1]
    print("child ok")


def test_chat_watchdog_and_restart_request():
    env = dict(os.environ, DISATLAS_WEBAPP_CACHE=tempfile.mkdtemp(prefix="disatlas_stall_test_"),
               DISATLAS_USAGE_LOG=os.path.join(tempfile.mkdtemp(prefix="disatlas_stall_log_"), "usage.jsonl"))
    r = subprocess.run([sys.executable, os.path.abspath(__file__), "--child"], env=env, capture_output=True, text=True,
                       timeout=120)
    assert r.returncode == 0 and "child ok" in r.stdout, r.stdout[-800:] + r.stderr[-1500:]


def test_supervisor_restarts_on_75_and_stops_on_sigterm():
    tmp = tempfile.mkdtemp(prefix="disatlas_sup_test_")
    sup = os.path.join(HERE, "..", "scripts", "supervise.py")
    app = os.path.join(tmp, "app")
    os.makedirs(app)
    # a stand-in for uvicorn: exits 75 the first time, then runs until terminated
    with open(os.path.join(tmp, "uvicorn.py"), "w") as f:
        f.write(textwrap.dedent("""
            import os, sys, time
            d = os.path.dirname(os.path.abspath(__file__))
            assert os.environ.get("DISATLAS_SUPERVISED") == "1"
            if not os.path.exists(os.path.join(d, "ran_once")):
                open(os.path.join(d, "ran_once"), "w").close(); sys.exit(75)
            open(os.path.join(d, "second_run"), "w").close()
            time.sleep(60)
        """))
    env = dict(os.environ, PYTHONPATH=tmp)
    p = subprocess.Popen([sys.executable, sup, "--port", "1", "--app-dir", app, "--pid-file", os.path.join(tmp, "pid")],
                         env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    for _ in range(150):
        if os.path.exists(os.path.join(tmp, "second_run")):
            break
        time.sleep(0.1)
    assert os.path.exists(os.path.join(tmp, "second_run")), "supervisor did not restart the server after exit code 75"
    p.terminate()
    out, _ = p.communicate(timeout=20)
    assert p.returncode == 0 and "restart requested" in out, out


if __name__ == "__main__":
    if "--child" in sys.argv:
        _child()
    else:
        fails = 0
        for name, fn in list(globals().items()):
            if name.startswith("test_") and callable(fn):
                try:
                    fn(); print("ok  ", name)
                except Exception as e:  # noqa: BLE001
                    fails += 1; print("FAIL", name, repr(e))
        print("test_chat_stall:", "ok" if not fails else f"{fails} failed")
        sys.exit(1 if fails else 0)
