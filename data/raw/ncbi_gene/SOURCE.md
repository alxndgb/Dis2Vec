# NCBI Gene symbols for the web interface

Read only by the web interface (`webapp/app/release_data.py`); no manuscript, SI or response item uses it.

| field | value |
|---|---|
| upstream file | `Homo_sapiens.gene_info.gz` |
| url | https://ftp.ncbi.nlm.nih.gov/gene/DATA/GENE_INFO/Mammalia/Homo_sapiens.gene_info.gz |
| upstream version | NCBI Gene release of the download date |
| downloaded | 2026-12-13 |
| upstream sha256 | `bbee9de74edd84dfa0739d4b000b01c973882967b83828a2dd7d220b484cccf7` |
| licence | public domain (NCBI places no restrictions on use or distribution; https://www.ncbi.nlm.nih.gov/home/about/policies/, checked 2026-12-13) |
| shipped file | `gene_symbols.tsv.gz` (6,658 rows; ensembl, symbol, name, synonyms, ncbi_gene_id) |
| rows kept | genes of the released disease-gene edges and gene2go table |
| built by | `scripts/maintainer/stage_webapp_gene_tables.py` |
