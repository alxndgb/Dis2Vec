"""Drug search + drug -> disease annotation for the map (GET /api/drugs, GET /api/drug), from the release data.

Sources (through release_data):
  * first-trial events  zenodo/event_time/event_percentiles.parquet: every (compound, disease) pair with a recorded
    first trial, 1996-2021, and its first-trial year. 8,064 compounds (ChEMBL, Pharmaprojects, RxNorm, PubChem and
    Orphanet substance ids), 74,345 pairs, 767 diseases. No phase, trial count or approval is recorded there.
  * SI mechanism timelines (derived/si_mechanism_timelines/): the drug classes of the SI timeline analysis.
      mechanism_timeline_approved_indications.tsv        -> status 'approved' (FDA approval date, first trial NCT)
      mechanism_timeline_failed_ongoing_indications.tsv  -> 'phase3' if a phase 3 trial is recorded (n_ph3 > 0),
                                                            'phase2' if a failed or active phase 2+ trial is listed,
                                                            else 'other'; status_class failed / ongoing kept as is
  * drug names          raw/chembl/compound_names.tsv.gz (ChEMBL 37 preferred names); SI drugs are matched to a ChEMBL id
    by name, and a SI drug without a ChEMBL match keeps its SI name under the id SI:<name>.
Status per pair: approved > phase4 > phase3 > phase2 > phase1 > other ('other' = trial recorded, phase not in the release).
Ids without a ChEMBL name (Pharmaprojects and other ids) are shown as their id.
"""
from __future__ import annotations

import logging
import re
import threading

import pandas as pd
from fastapi import APIRouter, HTTPException, Query, Request

from . import release_data as rd

log = logging.getLogger("disatlas.drugs")
router = APIRouter(tags=["drugs"])

STATUSES = ["approved", "phase4", "phase3", "phase2", "phase1", "other"]
STATUS_LABEL = {"approved": "Approved", "phase4": "Phase 4 trial", "phase3": "Phase 3", "phase2": "Phase 2",
                "phase1": "Phase 1", "other": "Trial, phase n/a"}
_lock = threading.Lock()
_idx: dict | None = None


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(s).lower()).strip()


def _clean(v):
    """None for missing values (NaN from the tables), so a card is always valid JSON."""
    return None if v is None or (isinstance(v, float) and v != v) else v


def _nonempty(x) -> bool:
    return isinstance(x, str) and bool(x.strip())


def _si_rows(names: dict) -> pd.DataFrame:
    """One row per SI drug-disease pair: compound_id, disease_id, status, n_trials, status_class, nct, approval_source."""
    by_name = {_norm(n): i for i, n in names.items() if n}
    cid = lambda d: by_name.get(_norm(d)) or ("SI:" + _norm(d).replace(" ", "_"))   # noqa: E731
    a = rd.drug_si_approved()
    ra = pd.DataFrame(dict(compound_id=[cid(d) for d in a["drug"]], si_name=a["drug"], disease_id=a["disease_id"],
                           status="approved", n_trials=a["n_trials"].fillna(0).astype(int), status_class="approved",
                           nct=a["first_trial_nct"], approval_date=a["fda_date"],
                           approval_source="FDA approval (SI mechanism timelines)"))
    f = rd.drug_si_failed_ongoing()
    ph = ["phase3" if (n or 0) > 0 else "phase2" if (_nonempty(x) or _nonempty(y)) else "other"
          for n, x, y in zip(f["n_ph3"], f["ph2p_failed_ncts"], f["ph2p_active_ncts"])]
    rf = pd.DataFrame(dict(compound_id=[cid(d) for d in f["drug"]], si_name=f["drug"], disease_id=f["disease_id"], status=ph,
                           n_trials=f["n_trials"].fillna(0).astype(int), status_class=f["status_class"], nct=f["first_trial_nct"],
                           approval_date=None, approval_source=None))
    return pd.concat([ra, rf], ignore_index=True)


def _build() -> dict:
    cn = rd.chembl_names()
    names = {"CHEMBL:" + i: n.title() if n.isupper() else n for i, n in zip(cn["chembl_id"], cn["pref_name"]) if n}
    max_phase = {"CHEMBL:" + i: p for i, p in zip(cn["chembl_id"], cn["max_phase"])}
    ev = rd.drug_events().copy()
    tp = rd.trial_phase() if rd.exists("trial_phase") else pd.DataFrame(columns=["compound_id", "disease_id", "max_phase"])
    ev = ev.merge(tp, on=["compound_id", "disease_id"], how="left")
    ev["trial_phase"] = ev.pop("max_phase").fillna(0).astype(int)
    ev["status"] = ["phase%d" % p if p >= 1 else "other" for p in ev["trial_phase"]]
    ev["n_trials"], ev["status_class"], ev["nct"] = 0, "trial recorded", None
    ev["approval_date"], ev["approval_source"], ev["si_name"] = None, None, None
    si = _si_rows(names)
    df = pd.concat([si, ev], ignore_index=True)
    rank = {s: i for i, s in enumerate(STATUSES)}
    df["_r"] = df["status"].map(rank)
    first = ev.set_index(["compound_id", "disease_id"])["first_year"]
    phase = ev.set_index(["compound_id", "disease_id"])["trial_phase"]
    df["first_year"] = [first.get((c, d)) for c, d in zip(df["compound_id"], df["disease_id"])]
    df = df.sort_values(["compound_id", "disease_id", "_r"], kind="stable").drop_duplicates(["compound_id", "disease_id"])
    # an SI row keeps its status class, trial count and trial id even when the trial records give a higher phase
    si_info = si.drop_duplicates(["compound_id", "disease_id"]).set_index(["compound_id", "disease_id"])
    for col in ("status_class", "nct", "n_trials", "approval_date", "approval_source"):
        m = si_info[col].to_dict()
        df[col] = [m.get((c, d), v) for c, d, v in zip(df["compound_id"], df["disease_id"], df[col])]
    si_label = dict(zip(si["compound_id"], si["si_name"]))
    df["compound_label"] = [names.get(c) or si_label.get(c) or c for c in df["compound_id"]]
    df["max_phase"] = [max(int(phase.get((c, d), 0) or 0), 4 if s == "approved" else 3 if s == "phase3" else 2 if s == "phase2" else 0)
                       for c, d, s in zip(df["compound_id"], df["disease_id"], df["status"])]
    df["holdout"] = False
    df = df.reset_index(drop=True)
    by = {c: ix for c, ix in df.groupby("compound_id").indices.items()}
    g = df.groupby("compound_id")
    summ = pd.DataFrame(dict(
        compound_id=list(by), label=g["compound_label"].first().reindex(list(by)).to_numpy(),
        n_diseases=g.size().reindex(list(by)).to_numpy(),
        n_approved=g["status"].apply(lambda s: int((s == "approved").sum())).reindex(list(by)).to_numpy(),
        best=g["_r"].min().reindex(list(by)).map(lambda i: STATUSES[int(i)]).to_numpy(),
        n_trials=g["n_trials"].sum().reindex(list(by)).astype(int).to_numpy()))
    summ["n_aliases"], summ["n_holdout"] = 0, 0
    summ["aliases"] = [[] for _ in range(len(summ))]
    summ["chembl_max_phase"] = [max_phase.get(c) for c in summ["compound_id"]]
    summ["_lc"] = summ["label"].astype(str).str.lower()
    summ["_ic"] = summ["compound_id"].astype(str).str.lower()
    summ["_al"] = ""
    log.info("drug index: %d compounds, %d drug-disease rows", len(summ), len(df))
    return dict(df=df, summ=summ, by=by, alias_of={})


def _load() -> dict:
    global _idx
    if _idx is None:
        with _lock:
            if _idx is None:
                _idx = _build()
    return _idx


def available() -> bool:
    try:
        return all(rd.exists(k) for k in ("drug_events", "drug_si_approved", "drug_si_failed_ongoing", "chembl_names"))
    except Exception:  # noqa: BLE001
        return False


def warm() -> None:
    def run():
        try:
            _load()
        except Exception:                                   # noqa: BLE001 - reported on the first request instead
            log.exception("drug index build failed")
    threading.Thread(target=run, name="drug-index", daemon=True).start()


def resolve_id(id: str) -> str | None:
    """Canonical compound id (None when unknown); a bare ChEMBL id (CHEMBL1006) also resolves."""
    I = _load()
    if id in I["by"]:
        return id
    if ("CHEMBL:" + id) in I["by"]:
        return "CHEMBL:" + id
    return I.get("alias_of", {}).get(id)


NOTE = ("Drugs from the release data: first-trial records 1996-2021 (event-time inputs) for every drug, and approved / "
        "failed / ongoing status with trial counts only for the drug classes of the SI mechanism timelines. 'Trial, phase "
        "n/a' means a trial is recorded but its phase is not in the release. Names are ChEMBL 37 preferred names; other "
        "ids are shown as ids.")


@router.get("/api/drugs")
def search_drugs(q: str = Query("", description="drug name or compound id (substring)"), limit: int = Query(20, ge=1, le=100),
                 offset: int = Query(0, ge=0), shuffle: int = Query(0, ge=0)):
    """Empty q: drugs by number of approvals and diseases (browse), or a seeded random order when shuffle > 0.
    Any characters: substring match on name or id, exact > prefix > other."""
    shuffle = shuffle if isinstance(shuffle, int) else 0
    offset = offset if isinstance(offset, int) else 0
    limit = limit if isinstance(limit, int) else 20
    s = _load()["summ"]
    q = str(q or "").strip().lower()
    if not q:
        res = s.sort_values(["n_approved", "n_diseases", "_lc"], ascending=[False, False, True])
        if shuffle:
            res = res.sample(frac=1.0, random_state=int(shuffle) % (2 ** 32))
    else:
        res = s[s["_lc"].str.contains(q, regex=False) | s["_ic"].str.contains(q, regex=False)].copy()
        res["_t"] = [0 if (l == q or i == q or i == "chembl:" + q) else (1 if l.startswith(q) else 2)
                     for l, i in zip(res["_lc"], res["_ic"])]
        res = res.sort_values(["_t", "n_approved", "n_diseases", "_lc"], ascending=[True, False, False, True])
    total = int(len(res))
    res = res.iloc[offset:offset + limit]
    cols = ["compound_id", "label", "n_diseases", "n_approved", "best", "n_trials", "n_aliases", "n_holdout"]
    out = [{k: (int(v) if k in ("n_diseases", "n_approved", "n_trials", "n_aliases", "n_holdout") else v) for k, v in r.items()}
           for r in res[cols].to_dict("records")]
    return {"available": True, "total": total, "offset": offset, "results": out, "note": NOTE}


@router.get("/api/drug")
def drug_diseases(request: Request, id: str = Query(..., description="compound_id"), release: str | None = Query(None)):
    release = release if isinstance(release, str) else None      # also called directly (page tools)
    I = _load()
    requested = id
    id = resolve_id(id)
    if id is None:
        raise HTTPException(404, f"unknown drug: {requested}")
    try:
        store = request.app.state.reg.get(release)
    except KeyError as e:
        raise HTTPException(404, str(e))
    rows = I["df"].iloc[I["by"][id]].sort_values(["_r", "n_trials", "first_year"], ascending=[True, False, True])
    on, off = [], {s: 0 for s in STATUSES}
    for r in rows.itertuples(index=False):
        i = store.pos.get(r.disease_id)
        if i is None:
            off[r.status] += 1
            continue
        row = dict(disease_id=r.disease_id, label=store.labels[i], status=r.status, max_phase=int(r.max_phase),
                   n_trials=int(r.n_trials), approval_source=_clean(r.approval_source), holdout=False,
                   first_year=None if pd.isna(r.first_year) else int(r.first_year),
                   status_class=_clean(r.status_class), nct=r.nct if isinstance(r.nct, str) else None,
                   approval_date=r.approval_date if isinstance(r.approval_date, str) else None)
        on.append(row)
    counts = {s: sum(1 for x in on if x["status"] == s) for s in STATUSES}
    summ = I["summ"].set_index("compound_id").loc[id]
    mp = summ["chembl_max_phase"]
    return {"compound_id": id, "label": rows["compound_label"].iloc[0], "release": getattr(store, "version", release),
            "on_map": on, "counts": counts, "off_map": off, "n_off_map": int(sum(off.values())), "n_holdout": 0,
            "status_labels": STATUS_LABEL, "aliases": [],
            "chembl_max_phase": None if mp is None or pd.isna(mp) else float(mp), "note": NOTE,
            **({"requested_id": requested} if requested != id else {})}
