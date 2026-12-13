"""Data store of the DisAtlas web interface: one release, the final (gene-anchored) DisAtlas model of the manuscript.

A pair score is the 5-seed mean cosine of the two unit-norm disease embeddings (release ``disatlas.model.Ensemble``); there
is no decoder. For compatibility with the page, score fields keep their historical names: ``probability`` is the 5-seed
mean cosine, ``probability_sd`` its SD across the 5 seeds, ``cosine_mean`` the same mean cosine. ``score_kind`` says so.
Ranking by="probability" and by="cosine" give the same order.

Disease names come from the Figure 5 map table and rare/common/cancer flags from raw/benchmarks/disease_labels.tsv (both
through release_data). Nothing here writes outside the run folder (cosine histogram cache).
"""
from __future__ import annotations

import difflib
import os
import threading

import numpy as np
import pandas as pd

import disatlas_config as cfg

from . import release_data as rd

SCORE_KIND = "cosine"
SCORE_NOTE = ("DisAtlas pair score: 5-seed mean cosine of the disease embeddings (final gene-anchored model). "
              "Fields named probability / probability_sd hold this cosine and its SD across seeds; it is not a probability.")


def _na(x):
    return None if x is None or x is pd.NA or (np.isscalar(x) and pd.isna(x)) else x


class ReleaseStore:
    def __init__(self, version: str, meta: pd.DataFrame, verify: bool = True):
        self.version = version
        self.model = rd.model(verify=verify)                 # checks the embedding sha256 sums of the release
        self.pkg_dir = self.model.dir
        self.ids = list(self.model.ids)
        self.pos = {d: i for i, d in enumerate(self.ids)}
        m = meta.reindex(self.ids)
        labs = list(m["label"])
        self.labels = [str(l) if isinstance(l, str) and l else d for d, l in zip(self.ids, labs)]
        self.label_source = ["release" if isinstance(l, str) and l else "id" for l in labs]
        self.disease_class = [_na(v) for v in m["disease_class"]]
        self.is_cancer = [None if pd.isna(v) else int(v) for v in m["is_cancer"]]
        self.n_labelled = sum(x != "id" for x in self.label_source)
        self.n_labelled_meta = self.n_labelled
        # Per-seed unit-norm float32 embedding matrices aligned to self.ids.
        self.X = {s: np.ascontiguousarray(self.model.emb[s][[self.model.idx[s][d] for d in self.ids]], dtype=np.float32)
                  for s in self.model.seeds}
        self._lc = [f"{d} {l}".lower() for d, l in zip(self.ids, self.labels)]
        self._cos = None                      # lazily: histogram of the cosine of every pair (see cosine_hist)
        self._cos_lock = threading.Lock()
        self.matrix_info = dict(used=False, reason="scores are computed from the embeddings on request (cosine only)")

    # ------------------------------------------------------------------ scores
    def _scores(self, q: list[int], cols: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """For query rows q and candidate columns cols: per-seed cosine (n_seeds, len(q), len(cols)), seed-mean cosine
        (len(q), len(cols)) twice (the second is kept for callers that used to get a separate cosine)."""
        seeds = list(self.model.seeds)
        q = np.asarray(q, dtype=int); cols = np.asarray(cols, dtype=int)
        PS = np.stack([self.X[s][q] @ self.X[s][cols].T for s in seeds]).astype(np.float32)
        P = PS.mean(0)
        return PS, P, P

    @property
    def score_source(self) -> str:
        return "embeddings (live cosine)"

    def _pair_cos(self, i: int, j: int) -> np.ndarray:
        return np.array([float(self.X[s][i] @ self.X[s][j]) for s in self.model.seeds])
    # ------------------------------------------------------------------ lookups
    def disease(self, i: int) -> dict:
        return dict(disease_id=self.ids[i], label=self.labels[i], label_source=self.label_source[i],
                    disease_class=self.disease_class[i], is_cancer=self.is_cancer[i])

    def get(self, disease_id: str) -> int:
        if disease_id not in self.pos:
            raise KeyError(f"{disease_id} is not embedded in DisAtlas {self.version}")
        return self.pos[disease_id]

    def search_page(self, q: str, limit: int = 25, offset: int = 0, shuffle: int = 0) -> tuple[list[dict], int]:
        """Paged search for the dropdowns. Empty query: every disease A-Z (browse). One or two characters: label / id
        prefix matches first, then substring matches (no fuzzy matching). Longer: same as search(). Returns (rows, total)."""
        q = (q or "").strip().lower()
        offset = max(0, int(offset))
        if not q:
            order = getattr(self, "_alpha", None)
            if order is None:
                order = self._alpha = sorted(range(len(self.ids)), key=lambda i: (str(self.labels[i]).lower(), self.ids[i]))
            if shuffle:   # v4.4.8: empty box opened -> shuffled browse list; same seed = same order while paging
                import random
                order = list(order); random.Random(int(shuffle)).shuffle(order)
            return [self.disease(i) for i in order[offset:offset + limit]], len(order)
        if len(q) >= 3:
            hits = self._search_idx(q, limit=offset + limit)
            total = len(hits) if len(hits) < offset + limit else len(self._search_idx(q, limit=10 ** 9, fuzzy=False))
            return [self.disease(i) for i in hits[offset:offset + limit]], max(total, len(hits))
        exact, prefix, sub = [], [], []
        for i, (d, s) in enumerate(zip(self.ids, self._lc)):
            lab = str(self.labels[i]).lower()
            if d.lower() == q or lab == q:
                exact.append(i)
            elif lab.startswith(q) or d.lower().startswith(q):
                prefix.append(i)
            elif q in s:
                sub.append(i)
        key = lambda i: (str(self.labels[i]).lower(), self.ids[i])
        hits = exact + sorted(prefix, key=key) + sorted(sub, key=key)
        return [self.disease(i) for i in hits[offset:offset + limit]], len(hits)

    def search(self, q: str, limit: int = 25) -> list[dict]:
        return [self.disease(i) for i in self._search_idx(q, limit)]

    def _search_idx(self, q: str, limit: int = 25, fuzzy: bool = True) -> list[int]:
        q = (q or "").strip().lower()
        if not q:
            return []
        exact, prefix, sub = [], [], []
        for i, (d, s) in enumerate(zip(self.ids, self._lc)):
            if d.lower() == q or self.labels[i].lower() == q:
                exact.append(i)
            elif self.labels[i].lower().startswith(q) or d.lower().startswith(q):
                prefix.append(i)
            elif q in s:
                sub.append(i)
        hits = exact + sorted(prefix, key=lambda i: len(self.labels[i])) + sorted(sub, key=lambda i: len(self.labels[i]))
        if fuzzy and len(hits) < limit and len(q) >= 3:   # typo tolerance: closest labels by difflib ratio
            seen = set(hits)
            lab = {self.labels[i].lower(): i for i in range(len(self.ids))}
            for name in difflib.get_close_matches(q, list(lab), n=limit, cutoff=0.6):
                if lab[name] not in seen:
                    hits.append(lab[name]); seen.add(lab[name])
        return hits[:limit]

    # ------------------------------------------------------------------ scoring
    def pair(self, a: str, b: str) -> dict:
        ia, ib = self.get(a), self.get(b)
        c = self._pair_cos(ia, ib)
        return dict(a=self.disease(ia), b=self.disease(ib), probability=float(c.mean()), probability_sd=float(c.std(ddof=0)),
                    per_seed={str(s): float(v) for s, v in zip(self.model.seeds, c)}, cosine_mean=float(c.mean()),
                    score_kind=SCORE_KIND)

    def pairwise(self, disease_ids: list[str]) -> dict:
        """Closeness of a set of diseases to each other: the seed-mean probability of every member pair
        (the score of the Top-K table). mean / min / max are over the upper triangle, so each pair counts once."""
        seen, idx, unknown = set(), [], []
        for d in disease_ids:
            if d in seen:
                continue
            seen.add(d)
            idx.append(self.pos[d]) if d in self.pos else unknown.append(d)
        got = [self.ids[i] for i in idx]
        if len(idx) < 2:
            return dict(ids=got, unknown=unknown, n=len(idx), mean=None, min=None, max=None, matrix=[])
        _, P, _ = self._scores(idx, np.array(idx))
        iu = np.triu_indices(len(idx), 1)
        v = P[iu]
        return dict(ids=got, unknown=unknown, n=len(idx), mean=float(v.mean()), min=float(v.min()), max=float(v.max()),
                    matrix=[[round(float(x), 4) for x in row] for row in P])

    # ------------------------------------------------------------------ v4.15.16: percentile of a pair among all pairs
    _CB = 200001                                   # cosine histogram: 1e-5 wide bins over [-1, 1]

    def _cos_cache_path(self) -> str:
        d = os.environ.get("DISATLAS_CONF_CACHE_DIR") or cfg.CONF_CACHE_DIR
        return os.path.join(d, "cosine_hist_%s.npz" % self.version)

    def _cos_key(self) -> str:
        import hashlib
        h = hashlib.sha1(("%s|%d|%d" % (self.version, len(self.ids), self._CB)).encode())
        for s in sorted(self.X, key=str):
            a = np.asarray(self.X[s], dtype=np.float32)
            h.update(str(s).encode()); h.update(np.ascontiguousarray(a[:32]).tobytes()); h.update(np.ascontiguousarray(a[-32:]).tobytes())
            h.update(("%.6f" % float(a.sum(dtype=np.float64))).encode())
        return h.hexdigest()

    def cosine_hist(self) -> np.ndarray:
        """Counts of the seed-mean cosine of every pair i < j (n(n-1)/2 pairs) in 1e-5 bins; computed once per release, then read
        from DISATLAS_CONF_CACHE_DIR. Same definition as the manuscript's all-pairs percentile (mean over the seeds of the per-seed cosine)."""
        with self._cos_lock:
            if self._cos is not None:
                return self._cos
            key, p = self._cos_key(), self._cos_cache_path()
            try:
                z = np.load(p)
                if str(z["key"]) == key and z["counts"].shape == (self._CB,):
                    self._cos = z["counts"].astype(np.int64)
                    return self._cos
            except (OSError, ValueError, KeyError):
                pass
            N = len(self.ids); Xs = [np.asarray(self.X[s], dtype=np.float32) for s in self.X]
            counts = np.zeros(self._CB, dtype=np.int64); cols = np.arange(N)
            for i0 in range(0, N, 512):
                i1 = min(N, i0 + 512)
                C = np.zeros((i1 - i0, N), dtype=np.float32)
                for X in Xs:
                    C += X[i0:i1] @ X.T
                C /= len(Xs)
                v = C[cols[None, :] > np.arange(i0, i1)[:, None]]
                counts += np.bincount(np.clip(np.floor((v.astype(np.float64) + 1.0) * 1e5 + 0.5).astype(np.int64), 0, self._CB - 1), minlength=self._CB)
            try:
                os.makedirs(os.path.dirname(p), exist_ok=True)
                tmp = p + ".%d.tmp.npz" % os.getpid()
                np.savez(tmp, key=np.array(key), counts=counts)
                os.replace(tmp, p)
            except OSError:
                pass                                # a missing cache only costs the computation
            self._cos = counts
            return counts

    def warm_cos(self) -> None:
        def run():
            try:
                self.cosine_hist()
            except Exception:                       # noqa: BLE001 - the first request computes it instead
                pass
        threading.Thread(target=run, name="cos-hist-warm", daemon=True).start()

    def cos_percentiles(self, pairs: list) -> list:
        """[(cosine, percentile)] for (id_a, id_b) pairs: the seed-mean cosine and the share (0-100) of all disease pairs whose cosine is at or
        below it."""
        cnt = self.cosine_hist(); cum = np.cumsum(cnt); tot = float(cum[-1]); out = []
        for a, b in pairs:
            i, j = self.pos[a], self.pos[b]
            c = float(np.mean([float(np.dot(self.X[s][i], self.X[s][j])) for s in self.X]))
            k = int(min(max(np.floor((c + 1.0) * 1e5 + 0.5), 0), self._CB - 1))
            out.append((c, 100.0 * float(cum[k]) / tot))
        return out

    def set_pair_scores(self, disease_ids: list[str]) -> dict:
        """v4.15.6: score and rank of every other member in each member's neighbour list, one scoring pass per member
        (pair_rank would score both directions of every pair separately). Same candidate set, scores and tie order as
        pair_rank() and neighbours(), so a rank is the row number in the Top-K table. Keys are (from_id, to_id)."""
        seen, idx = set(), []
        for d in disease_ids:
            if d in self.pos and d not in seen:
                seen.add(d); idx.append(self.pos[d])
        out: dict = {}
        for i in idx:
            others = np.delete(np.arange(len(self.ids)), i)
            PS, _, _ = self._scores([i], others)
            P = PS[:, 0, :]
            key = P.mean(0)
            order = np.argsort(-key, kind="stable")
            rank = np.empty(len(others), dtype=int)
            rank[order] = np.arange(1, len(others) + 1)
            for j in idx:
                if j == i:
                    continue
                o = j - (1 if j > i else 0)
                out[(self.ids[i], self.ids[j])] = dict(rank=int(rank[o]), probability=float(P[:, o].mean()),
                                                      probability_sd=float(P[:, o].std(ddof=0)), n_candidates=len(others))
        return out

    def pair_rank(self, a: str, b: str, by: str = "probability") -> dict:
        """Similarity of b to a (the score of b's row in a's neighbour list) and the rank of b among a's neighbours and of a among b's.
        Same candidate set, scores and tie order as neighbours(), so a rank here is the row number in the Top-K table."""
        ia, ib = self.get(a), self.get(b)
        out: dict = {"by": by, "n_candidates": len(self.ids) - 1}
        for tag, (i, j) in (("ab", (ia, ib)), ("ba", (ib, ia))):
            others = np.delete(np.arange(len(self.ids)), i)
            PS, _, Cq = self._scores([i], others)
            P, cos = PS[:, 0, :], Cq[0]
            key = P.mean(0) if by == "probability" else cos
            order = np.argsort(-key, kind="stable")
            o = int(np.where(others == j)[0][0])
            out["rank_" + tag] = int(np.where(order == o)[0][0]) + 1
            if tag == "ab":
                out.update(probability=float(P[:, o].mean()), probability_sd=float(P[:, o].std(ddof=0)), cosine_mean=float(cos[o]))
        return out

    def neighbours(self, disease_id: str, k: int = 50, by: str = "probability",
                   disease_class: str | None = None) -> dict:
        i = self.get(disease_id)
        others = np.delete(np.arange(len(self.ids)), i)
        B = [self.ids[j] for j in others]
        PS, _, Cq = self._scores([i], others)
        P, cos = PS[:, 0, :], Cq[0]                                                 # (n_seeds, n), (n,)
        key = P.mean(0) if by == "probability" else cos
        order = np.argsort(-key, kind="stable")
        if disease_class in ("rare", "common"):
            order = [o for o in order if self.disease_class[int(others[o])] == disease_class]
        rows = []
        for r, o in enumerate(order[:k], 1):
            j = int(others[o])
            rows.append(dict(rank=r, **self.disease(j), probability=float(P[:, o].mean()),
                             probability_sd=float(P[:, o].std(ddof=0)), cosine_mean=float(cos[o])))
        return dict(query=self.disease(i), by=by, n_candidates=len(B), score_source=self.score_source, rows=rows)

    def neighbours_multi(self, disease_ids: list[str], k: int = 50, by: str = "probability",
                         disease_class: str | None = None) -> dict:
        """Rank every other disease by its MEAN score over several query diseases (selected ones excluded).
        probability = mean over queries of the seed-mean probability; probability_sd = SD across the queries;
        per_query = the per-query score (by `by`) in the order of `queries`."""
        seen, idx, unknown = set(), [], []
        for d in disease_ids:
            if d in seen:
                continue
            seen.add(d)
            if d in self.pos:
                idx.append(self.pos[d])
            else:
                unknown.append(d)
        if not idx:
            raise KeyError("none of the selected diseases is embedded in DisAtlas " + self.version)
        others = np.setdiff1d(np.arange(len(self.ids)), np.array(idx))
        B = [self.ids[j] for j in others]
        _, Pq, Cq = self._scores(idx, others)
        Kq = Pq if by == "probability" else Cq
        key = Kq.mean(0)
        order = np.argsort(-key, kind="stable")
        if disease_class in ("rare", "common"):
            order = [o for o in order if self.disease_class[int(others[o])] == disease_class]
        rows = []
        for r, o in enumerate(order[:k], 1):
            j = int(others[o])
            rows.append(dict(rank=r, **self.disease(j), probability=float(Pq[:, o].mean()),
                             probability_sd=float(Pq[:, o].std(ddof=0)), cosine_mean=float(Cq[:, o].mean()),
                             per_query=[round(float(x), 4) for x in Kq[:, o]]))
        return dict(queries=[self.disease(i) for i in idx], unknown=unknown, by=by, aggregate="mean",
                    n_candidates=len(B), score_source=self.score_source, rows=rows)

    # ------------------------------------------------------------------ provenance
    def info(self) -> dict:
        return dict(version=self.version, name=rd.MODEL_NAME, model_dir=os.path.relpath(self.pkg_dir, cfg.REPO),
                    seeds=list(self.model.seeds), ensemble="mean of the 5 per-seed cosines of the unit-norm embeddings",
                    score_kind=SCORE_KIND, score_note=SCORE_NOTE, n_embedded=len(self.ids), n_labelled=self.n_labelled,
                    data_dir=os.path.relpath(cfg.DATA, cfg.REPO), docs={}, pair_matrix=self.matrix_info,
                    registry=dict(product="DisAtlas", design=rd.MODEL_NAME))


class Registry:
    """The web interface serves one release (the final model). Kept as a registry so the routes' ?release= still works."""

    def __init__(self, default: str | None = None, verify: bool = True):
        if default not in (None, "", rd.RELEASE):
            raise KeyError(f"unknown DisAtlas release {default!r}; this web interface serves {rd.RELEASE}")
        self.default = rd.RELEASE
        self.verify = verify
        self._stores: dict[str, ReleaseStore] = {}
        self._lock = threading.Lock()
        self.meta = rd.disease_meta()
        self.meta_path = os.path.relpath(rd.path(rd.FILES["disease_labels"]), cfg.REPO)

    def releases(self) -> list[dict]:
        return [dict(version=rd.RELEASE, design=rd.MODEL_NAME, frozen_on=None, default=True,
                     available=rd.status()["model"], loaded=rd.RELEASE in self._stores)]

    def get(self, version: str | None = None) -> ReleaseStore:
        v = version or self.default
        if v != rd.RELEASE:
            raise KeyError(f"unknown DisAtlas release {v!r}; this web interface serves {rd.RELEASE}")
        if v not in self._stores:
            with self._lock:
                if v not in self._stores:
                    self._stores[v] = ReleaseStore(v, self.meta, verify=self.verify)
        return self._stores[v]
