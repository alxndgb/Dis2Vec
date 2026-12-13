"""Every location the DisAtlas web interface reads or writes.

    DATA   the DisAtlas release data folder (data/ of this repository)        DISATLAS_DATA_DIR  (default <repo>/data)
    RUN    runtime state: caches, chat sessions, optional logs               DISATLAS_RUN_DIR   (default <repo>/webapp/run)

The web interface reads only files under DATA (through app/release_data.py) and the small code-adjacent tables shipped in
webapp/app/. It writes only under RUN, which is git-ignored. Nothing here points outside the repository unless an
environment variable says so.
"""
import os

WEBAPP = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(WEBAPP)
DATA = os.path.realpath(os.environ.get("DISATLAS_DATA_DIR") or os.path.join(REPO, "data"))
RUN = os.path.realpath(os.environ.get("DISATLAS_RUN_DIR") or os.path.join(WEBAPP, "run"))
SRC = os.path.join(REPO, "src")                       # the release's Python package (disatlas.model, disatlas.graph)

CACHE = os.path.join(RUN, "cache")                    # rebuildable caches (cosine histogram, confidence, guide index)
CONF_CACHE_DIR = os.path.join(CACHE, "conf")
WEBAPP_CACHE = os.environ.get("DISATLAS_WEBAPP_CACHE") or os.path.join(CACHE, "webapp")   # chat session index
LOG_DIR = os.path.join(RUN, "logs")
