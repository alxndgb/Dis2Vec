"""Make webapp/ (app package, disatlas_config) and the release package (src/) importable for the web interface tests."""
import os
import sys

WEBAPP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for p in (WEBAPP, os.path.join(WEBAPP, "app"), os.path.join(os.path.dirname(WEBAPP), "src")):
    if p not in sys.path:
        sys.path.insert(0, p)
os.environ.setdefault("DISATLAS_RUN_DIR", os.path.join("/tmp", "disatlas_webapp_test_run_%d" % os.getuid()))
os.environ.setdefault("DISATLAS_CHAT", "off")

# Script-style test files run their checks at import and set process-wide state (environment, module globals); pytest runs
# each of them in its own interpreter through test_scripts.py instead of importing them here.
SCRIPTS = ["test_learnings_insight.py", "test_usage_grounding.py", "test_v41515_conf_cache.py",
           "test_v41516_cos_percentile.py", "test_v41522_nochat.py"]
collect_ignore = list(SCRIPTS)
