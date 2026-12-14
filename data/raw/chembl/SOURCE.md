# ChEMBL compound names for the web interface

Read only by the web interface drug layer (`webapp/app/drugs.py` through `webapp/app/release_data.py`); no manuscript, SI or response item uses it.

| field | value |
|---|---|
| source | ChEMBL web services, https://www.ebi.ac.uk/chembl/api/data (molecule: molecule_chembl_id, pref_name, max_phase) |
| upstream version | ChEMBL_37 (released 2026-05-01) |
| downloaded | 2026-12-13 |
| licence | CC BY-SA 3.0 (ChEMBL) |
| shipped file | `compound_names.tsv.gz` (4,187 rows; chembl_id, pref_name, max_phase, matched_by) |
| rows kept | the 4,189 CHEMBL compound ids of `zenodo/event_time/event_percentiles.parquet` (event_time) and ChEMBL molecules named like an SI mechanism-timeline drug (si_name) |
| note | max_phase is ChEMBL's highest phase over all indications (4 = approved somewhere), not a per-disease status |
| built by | `scripts/maintainer/stage_webapp_drug_names.py` |
