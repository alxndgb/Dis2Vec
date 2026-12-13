# Reactome lowest-level pathways for the web interface

Read only by the web interface (`webapp/app/release_data.py`); no manuscript, SI or response item uses it.

| field | value |
|---|---|
| upstream file | `Ensembl2Reactome.txt` |
| url | https://reactome.org/download/current/Ensembl2Reactome.txt |
| upstream version | Reactome v98 |
| downloaded | 2026-12-13 |
| upstream sha256 | `2244396a5aa7e7e16a217cc941cd8dbef68bb1539025eb205590502ac3589b33` |
| licence | CC0 (Reactome data; https://reactome.org/license, checked 2026-12-13) |
| shipped file | `ensembl_pathway_leaf.tsv.gz` (27,204 rows; ensembl, pathway_id, pathway_name) |
| rows kept | genes of the released disease-gene edges and gene2go table |
| built by | `scripts/maintainer/stage_webapp_gene_tables.py` |
