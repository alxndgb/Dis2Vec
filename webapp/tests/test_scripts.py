"""Runs each script-style test file (see conftest.SCRIPTS) in a fresh interpreter, and every page-logic test
(test_*.js) with node when a node of version 18 or later is on PATH."""
import glob
import os
import shutil
import subprocess
import sys

import pytest

from conftest import SCRIPTS

HERE = os.path.dirname(os.path.abspath(__file__))


@pytest.mark.parametrize("script", SCRIPTS)
def test_script(script):
    r = subprocess.run([sys.executable, os.path.join(HERE, script)], capture_output=True, text=True, timeout=900)
    assert r.returncode == 0, (r.stdout[-2000:], r.stderr[-4000:])


def _node():
    n = shutil.which("node")
    if not n:
        return None
    v = subprocess.run([n, "--version"], capture_output=True, text=True).stdout.strip().lstrip("v")
    return n if v and int(v.split(".")[0]) >= 18 else None


@pytest.mark.parametrize("js", sorted(os.path.basename(p) for p in glob.glob(os.path.join(HERE, "test_*.js"))))
def test_js(js):
    n = _node()
    if not n:
        pytest.skip("node >= 18 not on PATH")
    r = subprocess.run([n, os.path.join(HERE, js)], capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, (r.stdout[-2000:], r.stderr[-2000:])
