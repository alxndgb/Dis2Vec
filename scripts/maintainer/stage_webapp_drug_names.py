"""Maintainer: stage the ChEMBL compound-name table read by the web interface drug layer (webapp/app/drugs.py).

    data/raw/chembl/compound_names.tsv.gz   chembl_id, pref_name, max_phase, matched_by

Rows: every CHEMBL compound id of data/zenodo/event_time/event_percentiles.parquet (matched_by = event_time), and the
ChEMBL molecule whose preferred name equals a drug name of the SI mechanism-timeline tables (matched_by = si_name).
Fetched from the public ChEMBL web services (pref_name and max_phase only). max_phase is ChEMBL's highest development
phase of the compound over all indications (4 = approved somewhere); it is not an indication-level status.
Licence: ChEMBL data are CC BY-SA 3.0. Used only by the web interface (author exception, 2026-12-13).

    python scripts/maintainer/stage_webapp_drug_names.py [--downloaded YYYY-MM-DD]
"""
import argparse
import datetime
import gzip
import json
import time
import urllib.parse
import urllib.request
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
OUT = DATA / "raw" / "chembl" / "compound_names.tsv.gz"
API = "https://www.ebi.ac.uk/chembl/api/data"
SI = ["derived/si_mechanism_timelines/mechanism_timeline_approved_indications.tsv",
      "derived/si_mechanism_timelines/mechanism_timeline_failed_ongoing_indications.tsv"]


def get(url, tries=5):
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"Accept": "application/json",
                                                                            "User-Agent": "disatlas-release-staging"}),
                                        timeout=120) as r:
                return json.load(r)
        except Exception:                      # noqa: BLE001 - transient network errors: back off and retry
            if k == tries - 1:
                raise
            time.sleep(2 ** k)
    raise RuntimeError("unreachable")


def by_ids(ids):
    rows = []
    for i in range(0, len(ids), 100):
        chunk = ids[i:i + 100]
        q = urllib.parse.urlencode({"molecule_chembl_id__in": ",".join(chunk), "only": "molecule_chembl_id,pref_name,max_phase",
                                    "limit": 1000})
        for m in get(f"{API}/molecule.json?{q}")["molecules"]:
            rows.append((m["molecule_chembl_id"], m.get("pref_name") or "", m.get("max_phase")))
    return rows


def by_name(name):
    q = urllib.parse.urlencode({"pref_name__iexact": name, "only": "molecule_chembl_id,pref_name,max_phase", "limit": 5})
    ms = get(f"{API}/molecule.json?{q}")["molecules"]
    return [(m["molecule_chembl_id"], m.get("pref_name") or "", m.get("max_phase")) for m in ms][:1]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--downloaded", default=datetime.date.today().isoformat())
    a = ap.parse_args()
    ev = pd.read_parquet(DATA / "zenodo/event_time/event_percentiles.parquet", columns=["compound_id"])["compound_id"].astype(str)
    ids = sorted({c.split(":", 1)[1] for c in ev.unique() if c.startswith("CHEMBL:")})
    rows = [(i, n, p, "event_time") for i, n, p in by_ids(ids)]
    have = {r[0] for r in rows}
    names = sorted({str(d).strip() for f in SI for d in pd.read_csv(DATA / f, sep="\t")["drug"].dropna()})
    for n in names:
        for i, pn, p in by_name(n):
            if i not in have:
                rows.append((i, pn, p, "si_name")); have.add(i)
    t = pd.DataFrame(rows, columns=["chembl_id", "pref_name", "max_phase", "matched_by"]).sort_values("chembl_id")
    t["max_phase"] = pd.to_numeric(t["max_phase"], errors="coerce")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with gzip.GzipFile(OUT, "wb", mtime=0) as f:
        f.write(t.to_csv(sep="\t", index=False).encode())
    st = get(f"{API}/status.json")
    (OUT.parent / "SOURCE.md").write_text(
        "# ChEMBL compound names for the web interface\n\n"
        "Read only by the web interface drug layer (`webapp/app/drugs.py` through `webapp/app/release_data.py`); no manuscript, "
        "SI or response item uses it.\n\n| field | value |\n|---|---|\n"
        f"| source | ChEMBL web services, {API} (molecule: molecule_chembl_id, pref_name, max_phase) |\n"
        f"| upstream version | {st.get('chembl_db_version')} (released {st.get('chembl_release_date')}) |\n"
        f"| downloaded | {a.downloaded} |\n| licence | CC BY-SA 3.0 (ChEMBL) |\n"
        f"| shipped file | `{OUT.name}` ({len(t):,} rows; chembl_id, pref_name, max_phase, matched_by) |\n"
        f"| rows kept | the {len(ids):,} CHEMBL compound ids of `zenodo/event_time/event_percentiles.parquet` (event_time) and "
        f"ChEMBL molecules named like an SI mechanism-timeline drug (si_name) |\n"
        "| note | max_phase is ChEMBL's highest phase over all indications (4 = approved somewhere), not a per-disease status |\n"
        "| built by | `scripts/maintainer/stage_webapp_drug_names.py` |\n")
    print(f"{len(ids)} event-time CHEMBL ids; {len(t)} rows; named {int((t.pref_name != '').sum())}; "
          f"SI names {len(names)} -> {int((t.matched_by == 'si_name').sum())} extra ids; {st.get('chembl_db_version')}")


if __name__ == "__main__":
    main()
