# DisAtlas web interface

An interactive map of the DisAtlas disease atlas: search a disease, read its nearest neighbours, open the pair view to see
why two diseases are close, browse genes, Reactome pathways and GO processes, and (optionally) ask an assistant that
uses the same data through tools.

It serves the final DisAtlas model of the manuscript (gene-anchored, five seeds 4707-4711) and reads **only** the
release data folder of this repository (`data/`, with `data/zenodo` unpacked from the Zenodo record). Every file it reads
is listed in [`app/release_data.py`](app/release_data.py); `tests/test_release_data.py` fails if any other module reads a
data file or names a path outside the repository. It writes only to `webapp/run/` (git-ignored).

## Quick start

```bash
# from the repository root, with the release environment (README.md, "Installation") and data/zenodo unpacked
.venv/bin/pip install -r requirements.txt -r webapp/requirements.txt
webapp/run_webapp.sh                    # http://127.0.0.1:8000/   (chat off)
```

`webapp/run_webapp.sh --host 0.0.0.0 --port 8080` serves other machines; `sbatch webapp/sbatch_webapp.sh` runs it as a
Slurm batch job. The server answers within a few seconds of starting (3-4 s in the release tests); in the background it then
computes caches into `webapp/run/cache/` (cosine histogram of all 84,766,710 pairs, per-disease confidence), and the first
annotation request takes a few seconds. `/api/data_status` lists the release files found.

Pages: `/` (map, neighbour table, pair view, guide, chat panel) and `/nochat/` (the same map and table without any
language-model call).

## Chat assistant (optional)

The assistant answers questions with the same data, through tools (search, neighbours, pair scores, genes, pathways, the
pair trace, the page controls) and public literature APIs (PubMed, Europe PMC, mygene.info, Reactome, KEGG,
ClinicalTrials.gov). It runs Claude through the Claude Agent SDK. A claude.ai subscription cannot be used; it needs an
Anthropic API key or AWS Bedrock access. Three modes, set with `DISATLAS_CHAT`:

| mode | what the server needs | what each user gives |
|---|---|---|
| `off` (default) | nothing; `/` opens the no-chat page and the SDK need not be installed | nothing |
| `anthropic` | `pip install -r webapp/requirements-chat.txt` | their Anthropic API key (console.anthropic.com) |
| `bedrock` | `pip install -r webapp/requirements-chat.txt`; optionally `ANTHROPIC_BEDROCK_BASE_URL` for a custom Bedrock endpoint | a Bedrock API key and an AWS region |

```bash
.venv/bin/pip install -r webapp/requirements-chat.txt
DISATLAS_CHAT=anthropic webapp/run_webapp.sh          # or DISATLAS_CHAT=bedrock
```

**Bring your own key.** Each user opens *Key* in the chat panel and pastes their key (and, for Bedrock, the region). The
page keeps it in the tab's `sessionStorage` (gone when the tab closes) and sends it with each chat request
(`X-DisAtlas-Anthropic-Key`, or `X-DisAtlas-AWS-Bearer-Token` and `X-DisAtlas-AWS-Region`). The server uses it for that
one turn only: it is passed to the Claude process of the turn, removed from any text that is stored or returned, and never
logged or written. Any credentials in the server's own environment are blanked for that process, so a user turn spends only
the user's key. The key reaches the server, so remote users should use the server only over HTTPS (behind a TLS reverse
proxy) or an SSH tunnel.

**Server credentials (optional).** With `DISATLAS_CHAT_ALLOW_SERVER_KEY=1` the server's own `ANTHROPIC_API_KEY`, or
`AWS_REGION` with `AWS_BEARER_TOKEN_BEDROCK`, an access key pair or `AWS_PROFILE`, is used when a request carries no key.
Set `DISATLAS_ACCESS_KEY` as well, so that only browsers that opened `/?key=<value>` once can spend it.

Settings go in the environment or in `webapp/.env` (mode 600, git-ignored; template: [`.env.example`](.env.example)).
Model defaults: `claude-sonnet-5-5` (answers) and `claude-opus-5-5` (deeper research step), with the `us.anthropic.`
prefix on Bedrock; override with `DISATLAS_CHAT_MODEL` / `DISATLAS_DEEP_MODEL`.

**Privacy.** Conversations are kept per browser (an owner cookie); other browsers cannot list or open them. Nothing is
logged unless the operator sets `DISATLAS_USAGE_LOG` (usage events) or `DISATLAS_LEARNINGS_DIR` (notes the assistant may
leave for curators; it refuses notes that name both diseases of an FDA repurposing benchmark pair); an operator who
switches either on should tell the users. The assistant has no shell or file tools.

Tested in this release: `off` and `bedrock` (live, with a per-request key); `anthropic` with unit tests on fake keys
(`tests/test_chat_providers.py`).

## What the scores mean

A DisAtlas pair score is the cosine of the two disease embeddings, averaged over the five seeds; there is no decoder.
API fields keep their historical names: `probability` is this 5-seed mean cosine and `probability_sd` its SD across the
seeds (`score_kind: "cosine"` says so). Link confidence uses the all-pairs quantiles of the score
(`data/zenodo/model_outputs/cosine_matrix/matrix_meta.json`): **high** at 0.88 or more (99.9th percentile) with a seed SD
of 0.05 or less, **medium** at 0.63 or more (99th percentile) with a seed SD of 0.12 or less, otherwise low. A set of
diseases is called coherent when its mean member-pair score is above 0.63 (99th percentile) and heterogeneous below 0.35
(95th percentile).

## Data used

| feature | release file (under `data/`) |
|---|---|
| embeddings, scores | `zenodo/model_outputs/embeddings/gene_anchored/embedding_s<seed>.npz` |
| disease names, map, K = 55 clusters | `derived/fig5_clustering/disease_map_k55.tsv.gz` (Figure 5 layout) |
| cluster names | `zenodo/model_outputs/clusters/cluster_summary_k55.parquet` (Table S10 themes) |
| rare / common / cancer flags | `raw/benchmarks/disease_labels.tsv` |
| disease-gene links | `raw/{gencc,orphanet,public_disease_gene,opentargets,bikg_habcd}/` (as the graph build reads them) |
| phenotypes, gene-GO, GO names | `raw/hpo/`, `raw/specific_channels/gene2go.parquet`, `raw/go/go_bp_terms.tsv.gz` |
| gene symbols, Reactome pathways | `raw/ncbi_gene/gene_symbols.tsv.gz`, `raw/reactome/ensembl_pathway_leaf.tsv.gz` (web interface only) |
| MONDO groups, infectious rule, body systems | `raw/mondo/` |
| hub rule, pair trace | `raw/training_graph/training_graph_edges.parquet` |
| Figure 4 case-pair traces | `derived/fig4_evidence_trace/` |
| drugs: first trials | `zenodo/event_time/event_percentiles.parquet` (8,064 compounds, 74,345 drug-disease pairs, first-trial year 1996-2021) |
| drugs: approved / failed / ongoing | `derived/si_mechanism_timelines/mechanism_timeline_*_indications.tsv` (SI drug classes: 222 approved, 611 failed or ongoing pairs) |
| drug names | `raw/chembl/compound_names.tsv.gz` (ChEMBL 37 preferred names; web interface only) |
| drug trial phase | `raw/drug_trials/trial_phase.tsv.gz` (highest trial phase of 69,328 drug-disease pairs; web interface only) |

## Pair view ("why are these two close?")

For the four case pairs of Figure 4 (aHUS-PNH, NMOSD-PNH, Crohn-UC, RA-polymyositis) the view shows the rows and
evidence-type shares of the manuscript figure. For every other pair it splits the two-step walk mass over the released
training graph exactly by shared neighbour disease and by edge channel (broad only, specific only, both), and lists the
genes, Reactome pathways, GO processes and HPO phenotypes the two diseases share, with the number of diseases annotated
with each (their specificity). Those overlaps carry no share of the walk mass: the module-level attribution of the
manuscript uses tables that are not released.

## Differences from the earlier internal web app

- One model: the final gene-anchored model, cosine scores; no decoder probabilities and no earlier releases.
- The drug layer has two levels of detail. Every drug with a first-trial record (8,064 compounds) can be searched and drawn
  on the map, with the first-trial year of each disease; names are ChEMBL 37 names (other ids, mostly Pharmaprojects, are
  shown as ids), and the highest trial phase (1-4) of 69,328 of the 74,345 drug-disease links. Approved, failed or ongoing
  status, trial counts and trial ids exist only for the drug classes of the SI
  mechanism timelines; links without a recorded phase are shown as "Trial, phase n/a". There is no benchmark-holdout flag.
- No GWAS and prevalence annotations and no standalone HTML page: the release
  has no such tables.
- The pair trace is the release-graph trace above (module-level detail only for the Figure 4 pairs).
- The assistant runs in safe mode only (in-process tools and public literature APIs; no shell or file tools), keeps
  chat sessions per browser, and logs nothing unless logging is switched on.

## Tests

```bash
.venv/bin/python -m pytest -q webapp/tests                 # Python tests (release-data tests skip without data/zenodo)
for t in webapp/tests/test_*.js; do node "$t"; done         # page logic tests (Node 18 or later)
bash webapp/tools/secret_scan.sh webapp                     # no credential or internal name in the code
```
