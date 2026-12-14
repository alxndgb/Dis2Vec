# Trial phase per drug-disease pair, for the web interface

Read only by the web interface drug layer (`webapp/app/drugs.py` through `webapp/app/release_data.py`); no manuscript, SI or response item uses it.

| field | value |
|---|---|
| source | the authors' standardised drug-disease trial summary built from BIKG trial records (`04S_DD_BIKG_standardized_summary.parquet.gz`) |
| source sha256 | `d941abf53bf4d1b7f308b192bc9be5edfb206e0bddbde9dc13239381d2f50574` |
| shipped file | `trial_phase.tsv.gz` (69,328 rows; compound_id, disease_id, max_phase) |
| rows kept | drug-disease pairs of `zenodo/event_time/event_percentiles.parquet` (74,345 pairs) with a trial phase on record |
| max_phase | highest phase over the pair's trial records, 1-4 (4 = phase IV / post-marketing); mixed phases count as the higher |
| not exported | approval status, trial counts, trial ids, dates, labels and every other source column |
| decision | phase only, author decision 2026-12-13 (public trial information); web interface exception |
| built by | a maintainer script that reads the authors' internal trial summary; not shipped (author decision 2026-12-13) |
