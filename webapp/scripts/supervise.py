#!/usr/bin/env python3
"""Keep the DisAtlas web app running: start uvicorn and start it again when the app asks for a restart.

The chat watchdog (app/chat.py, v4.10.3) makes the server exit with code 75 after repeated stalled turns when
DISATLAS_SUPERVISED=1.  This script sets that variable, restarts on code 75 (and on a crash, with a back-off) and
passes SIGTERM / SIGINT on to the server and then stops.

    python scripts/supervise.py --port 8020 --pid-file /tmp/disatlas.pid --log /tmp/disatlas.log

The server's environment is inherited from this process.  The pid file holds the server's pid.
"""
from __future__ import annotations

import argparse
import os
import signal
import subprocess
import sys
import time

RESTART_EXIT_CODE = 75


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--app-dir", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
    ap.add_argument("--pid-file", default=None)
    ap.add_argument("--log", default=None)
    ap.add_argument("--ssl-certfile", default=None, help="serve HTTPS with this certificate (needs --ssl-keyfile)")
    ap.add_argument("--ssl-keyfile", default=None)
    ap.add_argument("--max-crash-restarts", type=int, default=5, help="give up after this many crashes in a row")
    a = ap.parse_args(argv)

    env = dict(os.environ, DISATLAS_SUPERVISED="1")
    app_dir = os.path.abspath(a.app_dir)
    cmd = [sys.executable, "-m", "uvicorn", "app.main:app", "--host", a.host, "--port", str(a.port),
           "--app-dir", app_dir, "--log-level", "info", "--no-access-log"]
    if a.ssl_certfile and a.ssl_keyfile:
        cmd += ["--ssl-certfile", a.ssl_certfile, "--ssl-keyfile", a.ssl_keyfile]
    state = {"child": None, "stop": False}

    def _stop(signum, frame):
        state["stop"] = True
        if state["child"] is not None and state["child"].poll() is None:
            state["child"].terminate()

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    crashes = 0
    while not state["stop"]:
        out = open(a.log, "a") if a.log else None
        t0 = time.time()
        child = subprocess.Popen(cmd, cwd=app_dir, env=env, stdin=subprocess.DEVNULL,
                                 stdout=out or None, stderr=subprocess.STDOUT if out else None)
        state["child"] = child
        if a.pid_file:
            with open(a.pid_file, "w") as f:
                f.write(str(child.pid))
        print(f"supervise: server started pid={child.pid}", flush=True)
        rc = child.wait()
        if out:
            out.close()
        if state["stop"]:
            return 0
        if rc == RESTART_EXIT_CODE:
            print("supervise: restart requested by the app", flush=True)
            crashes = 0
            time.sleep(1)
            continue
        crashes = crashes + 1 if time.time() - t0 < 60 else 1
        print(f"supervise: server exited with code {rc} (crash {crashes}/{a.max_crash_restarts})", flush=True)
        if crashes >= a.max_crash_restarts:
            return rc or 1
        time.sleep(min(30, 2 ** crashes))
    return 0


if __name__ == "__main__":
    sys.exit(main())
