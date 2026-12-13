"""Maintainer: stage the two small public gene tables read by the web interface (webapp/app/release_data.py).

Built from upstream downloads, restricted to the genes of the released annotation tables (disease-gene edges of
src/disatlas/graph/raw_build.gene_edges and data/raw/specific_channels/gene2go.parquet):

  data/raw/ncbi_gene/gene_symbols.tsv.gz        ensembl, symbol, name, synonyms, ncbi_gene_id
      from NCBI Gene Homo_sapiens.gene_info.gz (Ensembl cross-references in dbXrefs)
  data/raw/reactome/ensembl_pathway_leaf.tsv.gz  ensembl, pathway_id, pathway_name
      from Reactome Ensembl2Reactome.txt (lowest-level pathways), Homo sapiens rows only

Used only by the web interface: gene symbols for display and gene search, Reactome pathway search and enrichment.
No manuscript, SI or response item is computed from them (author exception for the web interface, 2026-12-13).

    python scripts/maintainer/stage_webapp_gene_tables.py --gene-info <Homo_sapiens.gene_info.gz> \
        --reactome <Ensembl2Reactome.txt> --reactome-version <N> --downloaded <YYYY-MM-DD>
"""
import argparse
import gzip
import hashlib
import os
import sys
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))
from disatlas.graph.raw_build import gene_edges  # noqa: E402

RAW = ROOT / "data" / "raw"
GENE_INFO_URL = "https://ftp.ncbi.nlm.nih.gov/gene/DATA/GENE_INFO/Mammalia/Homo_sapiens.gene_info.gz"
REACTOME_URL = "https://reactome.org/download/current/Ensembl2Reactome.txt"


def sha256(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def universe():
    g = gene_edges(str(RAW))["gene_symbol"].astype(str)
    go = pd.read_parquet(RAW / "specific_channels" / "gene2go.parquet", columns=["gene"])["gene"].astype(str)
    return set(pd.concat([g, go]).str.replace("ENSEMBL:", "", regex=False))


def gene_symbols(path, U):
    gi = pd.read_csv(path, sep="\t", usecols=["#tax_id", "GeneID", "Symbol", "Synonyms", "dbXrefs", "description"], dtype=str)
    gi = gi[gi["#tax_id"] == "9606"]
    rows = []
    for gid, sym, syn, xr, desc in zip(gi["GeneID"], gi["Symbol"], gi["Synonyms"], gi["dbXrefs"], gi["description"]):
        if not isinstance(xr, str):
            continue
        for x in xr.split("|"):
            if x.startswith("Ensembl:ENSG") and x[8:] in U:
                rows.append((x[8:], sym, desc if isinstance(desc, str) and desc != "-" else "",
                             "" if not isinstance(syn, str) or syn == "-" else syn, gid))
    t = pd.DataFrame(rows, columns=["ensembl", "symbol", "name", "synonyms", "ncbi_gene_id"])
    # one row per Ensembl id: an Ensembl id cross-referenced by several NCBI genes keeps the lowest GeneID
    t["_g"] = t["ncbi_gene_id"].astype(int)
    return t.sort_values(["ensembl", "_g"]).drop_duplicates("ensembl").drop(columns="_g").reset_index(drop=True)


def reactome(path, U):
    r = pd.read_csv(path, sep="\t", header=None, usecols=[0, 1, 3, 5],
                    names=["ensembl", "pathway_id", "pathway_name", "species"], dtype=str)
    r = r[(r["species"] == "Homo sapiens") & r["ensembl"].isin(U)]
    return (r.drop(columns="species").drop_duplicates(["ensembl", "pathway_id"])
            .sort_values(["pathway_id", "ensembl"]).reset_index(drop=True))


def write(df, out):
    out.parent.mkdir(parents=True, exist_ok=True)
    with gzip.GzipFile(out, "wb", mtime=0) as f:          # mtime=0: byte-identical on rebuild
        f.write(df.to_csv(sep="\t", index=False).encode())


def source_md(folder, title, url, upstream, sha, version, downloaded, out, n, licence, columns):
    (folder / "SOURCE.md").write_text(
        f"# {title}\n\n"
        f"Read only by the web interface (`webapp/app/release_data.py`); no manuscript, SI or response item uses it.\n\n"
        f"| field | value |\n|---|---|\n"
        f"| upstream file | `{upstream}` |\n| url | {url} |\n| upstream version | {version} |\n"
        f"| downloaded | {downloaded} |\n| upstream sha256 | `{sha}` |\n| licence | {licence} |\n"
        f"| shipped file | `{out.name}` ({n:,} rows; {columns}) |\n"
        f"| rows kept | genes of the released disease-gene edges and gene2go table |\n"
        f"| built by | `scripts/maintainer/stage_webapp_gene_tables.py` |\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gene-info", required=True)
    ap.add_argument("--reactome", required=True)
    ap.add_argument("--reactome-version", required=True)
    ap.add_argument("--downloaded", required=True)
    a = ap.parse_args()
    U = universe()
    gs = gene_symbols(a.gene_info, U)
    rx = reactome(a.reactome, U)
    o1 = RAW / "ncbi_gene" / "gene_symbols.tsv.gz"
    o2 = RAW / "reactome" / "ensembl_pathway_leaf.tsv.gz"
    write(gs, o1)
    write(rx, o2)
    source_md(o1.parent, "NCBI Gene symbols for the web interface", GENE_INFO_URL, "Homo_sapiens.gene_info.gz",
              sha256(a.gene_info), "NCBI Gene release of the download date", a.downloaded, o1, len(gs),
              "public domain (NCBI places no restrictions on use or distribution; https://www.ncbi.nlm.nih.gov/home/about/policies/, checked 2026-12-13)", "ensembl, symbol, name, synonyms, ncbi_gene_id")
    source_md(o2.parent, "Reactome lowest-level pathways for the web interface", REACTOME_URL, "Ensembl2Reactome.txt",
              sha256(a.reactome), f"Reactome v{a.reactome_version}", a.downloaded, o2, len(rx),
              "CC0 (Reactome data; https://reactome.org/license, checked 2026-12-13)", "ensembl, pathway_id, pathway_name")
    print(f"universe {len(U)} genes; gene_symbols {len(gs)} rows; reactome {len(rx)} rows, "
          f"{rx['pathway_id'].nunique()} pathways, {rx['ensembl'].nunique()} genes")


if __name__ == "__main__":
    main()
