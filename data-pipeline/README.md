# Clinical ML data pipeline

The model in `backend/app/ml/` is a complete training/serving pipeline with no
dataset. **This workspace builds that dataset**: historical registry snapshots,
reviewed transition labels, and the tooling to curate them.

## The contract (read this first)

Everything this workspace produces must satisfy the contract in
`backend/app/ml/data.py` — it is the single source of truth and is validated
strictly on both the training and serving paths:

- **Snapshot rows** come from `snapshot(study, retrieved_at, query=...)`: the
  `study` dict must look like a ClinicalTrials.gov v2 API record
  (`protocolSection` / `resultsSection`), carry a valid `NCT\d{8}` id, a
  timezone-aware `retrieved_at`, and a sha256 `content_hash` over the study
  payload. `retrieved_at` is *evidence availability* — it is never backdated
  to a registry event.
- **Labels** follow `validate_label()`: one JSON object per line, outcome as
  integer 0/1, positives need a distinct verified next-phase NCT id (same drug,
  same indication), negatives need `documented_discontinuation` or
  `reviewed_no_transition` with ≥3 years of follow-up, and the chronology
  `prediction_at < outcome_at <= known_at <= reviewed_at` must hold.
- The importer loads these modules **directly by file path** (see
  `importers/contract.py`) so the pipeline stays dependency-light — it must
  never import the Flask `app` package.

## Quick start: one command

```sh
cd data-pipeline
pip install -r requirements.txt            # plus ../backend/requirements-ml.txt for training
python pipeline.py                          # download → label → snapshot → train → validate
cat data/pipeline-report.md
```

`pipeline.py` runs nine stages: download, index, candidates, adjudicate,
holdout, snapshots, train, evaluate and report (see its docstring).
`--from candidates` re-runs from labelling onwards, `--refresh` rebuilds the
index, and `--limit N` drafts a sample instead of every eligible trial.

Every ClinicalTrials.gov response is cached in `data/cache/ctgov.sqlite`
(index pages per page, study records per trial), so an interrupted run
resumes where it stopped and a re-run makes no repeat requests. Requests are
throttled to about 46 a minute: the index takes about 240 requests (five
minutes), and snapshots about one request per 100 labelled trials.

## Public data sources

| Source | Used for | Licence / access | Notes |
| ------ | -------- | ---------------- | ----- |
| [CTO phase linkage](https://huggingface.co/datasets/chufangao/CTO) (Gao et al., [arXiv 2406.10292](https://arxiv.org/abs/2406.10292)) | **Labels**: the later-phase trial a Phase 1/2 trial links to | MIT | ~142k trials; weak supervision, so labels come only through the adjudication rules or a person |
| [CTO human labels 2020-2024](https://huggingface.co/datasets/chufangao/CTO/tree/main/human_labels_2020_2024) | **Benchmark cohort** | MIT | Re-labelled under our target; CTO's own success label kept only for an agreement check |
| [ClinicalTrials.gov API v2](https://clinicaltrials.gov/data-api/api) | **Registry index** of every interventional drug/biological trial (~225k), and reconstructed snapshots | Public | `importers/ctgov.py`; one query per registration year |
| [AACT monthly archives](https://aact.ctti-clinicaltrials.org/) | **Observed** historical snapshots | Free account required (the old public archive URLs now return 410) | `importers/aact_flatfiles.py`; save output as `data/snapshots-aact-*.jsonl` and the runner prefers it |

Evaluated and not used: the TOP/HINT benchmark (non-commercial licence and an
endpoint/approval label), ChEMBL `drug_indication.max_phase_for_ind` (no
dates, so it cannot place a transition in time), ClinicalTrials.gov record
histories (the endpoint refuses automated clients), and commercial pipelines.

## The registry index

`python -m importers.ctgov index` writes `data/registry-index.jsonl.gz`: a
compact record of every interventional drug or biological trial on
ClinicalTrials.gov (phases, dates, sponsor, products with their other names,
conditions and MeSH terms). `backend/app/ml/registry.py` reads it and gives:

- **Product identity.** Names a trial lists as one product (generic, code and
  brand names, and the intervention MeSH code when there is only one) join
  into an alias group when they are listed together in at least two trials
  and in at least a fifth of the rarer name's entries. Only one-word names
  count, so "trastuzumab deruxtecan" can't link trastuzumab to other
  deruxtecan conjugates. Names that trials list as separate interventions
  (venetoclax with azacitidine) never join, and class words that sit beside
  many products ("parp", "isis") can't bridge two groups.
- **Indication matching.** Shared condition MeSH, one trial's condition
  nested under the other's in MeSH (triple-negative breast cancer under breast
  neoplasms), or condition word overlap of at least a third. Sharing only a
  broad ancestor such as "Carcinoma" does not count.
- **Programme context.** For a trial and a date: earlier trials of the same
  product and their highest phase, years since the first, the sponsor's
  earlier trials and late-phase trials, and broad therapeutic area. Only
  trials registered before the date count. These are model features
  (`trial_design_text_context_v3`).

## Labels: automated where clear-cut, human everywhere else

`importers/candidates.py` drafts a candidate for **every** standalone Phase 1
or Phase 2 trial with an actual primary completion date (or, failing that, an
actual completion date), which is the prediction landmark. Later-phase trials
of the same product come from the index and from CTO's linkage, and each link
is checked for product, indication, phase, sponsor and timing. Phase 1 trials
in healthy volunteers advance if the product enters Phase 2 in any
indication; their label says `any (healthy-volunteer Phase 1)`.

The outcome has a fixed horizon: **did the programme register its next-phase
trial within three years of the landmark?** Without one, follow-up time
decides the label. A trial completed last year can only be positive so far,
one completed in 1995 had decades to advance, and prevalence drifts with
calendar time. So a trial is a candidate only once its three years have
passed (`horizon_not_elapsed` otherwise), a next-phase trial registered after
the horizon makes it a negative, and every label becomes known
(`known_at`) when its horizon closes, positive or negative. Trials registered
after their own landmark are skipped (`registered_after_landmark`).
Retrospective registration is mostly of programmes that continued: in the
registry those trials advanced 71% of the time, against 31% for trials
registered beforehand. No snapshot of them existed at the landmark either.

`labels/adjudicate.py` then applies fixed, precision-first rules (see its
docstring). A positive needs a link to a trial in exactly the next phase
(a Phase 2/3 trial counts for a Phase 1 source, not a Phase 2 one), registered
after the landmark and within the horizon, containing every source
component, in the same indication. The next trial must share the lead
sponsor, a code name, or a product no more than five sponsors had used by
then. That admits licensing deals and NCI-run trials of a company's drug,
while a shared generic backbone can never make a positive. A link only CTO's
weak tier suggests is not enough. A negative needs products the index can
resolve (trials naming only comparators are skipped as `no_named_product`)
and, within the horizon, either no trial of the product beyond its phase
anywhere in the registry (and no strong CTO link), or such trials only in
other therapeutic areas (an asthma Phase 2 followed only by oncology trials).
CTO calling the trial a success blocks a negative unless the programme
advanced after the horizon, which explains it. A product that moved on in the
same area but a different indication stays with the reviewer. Everything else stays
unlabelled. Every automated label carries `adjudication: "automated"`, the
rule version and its evidence. A human label in
`data/reviewed-transitions.jsonl` overrides the automated one for that
trial, and the model artifact counts both kinds in `provenance`.

`python -m labels.review export` writes a review sheet of every case the
rules left open, with the reason (`open_because`), plus a random 5% audit of
automated labels (`--audit-share`). Cases one check short of a label come
first.

Drug families join trials that share a product alias key used by fewer than
0.5% of trials, so code names and brand names of one drug can't sit on both
sides of a split, while common backbones like carboplatin don't merge
everything.

## Snapshots: observed when available, reconstructed otherwise

The trainer joins each label to a record as it stood **before** the
prediction date. Observed snapshots (AACT archives) are best. Where none
exist, `importers/reconstruct.py` builds a stand-in from the current record:
later-posted results are removed, `retrieved_at` stays the true retrieval
time, and `effective_at` names the landmark. The contract marks these rows
`provenance: reconstructed`. `train` and `evaluate` accept them only with
`--allow-reconstructed`, and observed rows always win. Later edits to
descriptions and eligibility can't be removed. The manifest counts how many
records changed after their landmark, and the artifact lists the risk under
`limitations`.

## Splits, the hazard model, tuning and intervals

The trainer simulates deploying the model at `calibrate_until`. A three-year
outcome is only known three years after a trial completes, so a plain
classifier at the cut-off can learn nothing from the last three years, which
are exactly the years closest to what it will predict. Instead the model is a
**discrete-time hazard model**: the horizon is split into six half-year
periods, and it learns the chance of advancing in each period given the
programme had not advanced before. A trial still inside its horizon at the
cut-off contributes the periods it had completed by then. A period still open
at the cut-off is dropped, event or not, so open periods can't inflate the
rate. The three-year probability is one minus the chance of surviving every
period.

The training pool must be what could be known at the cut-off, so the
`followup` stage re-drafts it **as of that day**: only trials registered by
then are visible (aliases are rebuilt from them), CTO links to later trials
and CTO's outcome calls are withheld, and every record is reviewed as of the
cut-off (`reviewed_at`). The trainer refuses pool records reviewed later.
Labelling the recent trials with today's registry instead would leak the
future through which cases look clear-cut. All cohorts are adjudicated
together so drug families keep one name, and holdout and benchmark families
are removed from the pool.

Trials up to `train_until` fit the model. Later ones before the cut-off
recalibrate its slope and each period's baseline on their observed periods,
which carries the most recent advancement rate forward. Trials after the
cut-off are the test, scored on their complete three-year outcome. Drug
families are purged from later partitions. `pipeline.py` picks the latest
cut-off that leaves 15% of trials for testing (which keeps the 2021–23 test
cohort of earlier runs, so they compare), and ends training where about a
quarter of the history is left for calibration, from label dates only.

The regularisation strength and the weight of the text block are chosen on
the last quarter of the training period, never on calibration or test
trials. Every reported metric carries a 95% interval from resampling whole
drug families. The model passes only if, on the test, it beats four
baselines on Brier score and log loss: the training base rate, the training
rate by phase, the **recent** rate by phase (calibration period), and the
same hazard model without text. It must also have ROC-AUC ≥ 0.55 and beat the
base rate's Brier score with 95% confidence. The locked holdout is reported
twice: all years, and only trials after the cut-off, which is out of family
*and* out of time and so the figure closest to deployment.

## The hard rule about history

A *current* ClinicalTrials.gov record is not a pre-event snapshot: it may
contain descriptions, amendments and results added years after the landmark.
Observed snapshots come from a **monthly AACT archive dated on or before the
landmark**, with the archive date as `retrieved_at`. Reconstructed snapshots
(above) never pretend otherwise: they carry the true retrieval time plus a
separate `effective_at`, and the artifact says how many were used.
`importers/ctgov_history.py` documents the record-history route, which is
blocked for automated clients today.

## Layout

| Path | Purpose |
| ---- | ------- |
| `pipeline.py` | One-command runner for every stage below |
| `importers/ctgov.py` | Cached, throttled ClinicalTrials.gov client and the registry index build |
| `importers/candidates.py` | Candidate transitions for every eligible trial, with checked links |
| `importers/cto.py` | CTO linkage and human-label downloads and readers |
| `importers/reconstruct.py` | Reconstructed landmark snapshots from current records |
| `importers/aact_flatfiles.py` | AACT archive → observed snapshot JSONL |
| `importers/contract.py` | Loads `backend/app/ml/data.py` by path, no Flask dependency |
| `importers/ctgov_history.py` | Design notes for the record-history importer |
| `labels/adjudicate.py` | Automated, precision-first labels and drug-family grouping |
| `labels/review.py` | Review spreadsheet for everything the rules leave open; promotes accepted rows |
| `labels/holdout.py` | Lock a drug-family-disjoint validation cohort before training |
| `workbench/` | Plan for the labeling UI |
| `tests/` | Offline tests with small fixtures |
| `data/` | Local, git-ignored: downloads, labels, snapshots, model and reports |

## Running stages by hand

```sh
python -m importers.cto download                # CTO linkage and human labels
python -m importers.ctgov index                 # → data/registry-index.jsonl.gz
python -m importers.candidates                  # → candidates-{development,benchmark}.jsonl
python -m labels.adjudicate                     # → auto-labels-{development,benchmark}.jsonl
python -m labels.review export                  # open cases plus an audit sample
#   fill decision, reviewer and rationale for rows you check; then
python -m labels.review promote                 # → data/reviewed-transitions.jsonl (overrides auto)
python pipeline.py --from adjudicate            # merge, holdout, snapshots, train, evaluate, report
```

Observed snapshots from AACT, once you have an account:

```sh
python -m importers.aact_flatfiles download --url <archive-zip> --dest data/aact-2019-01
python -m importers.aact_flatfiles build --tables-dir data/aact-2019-01 \
    --as-of 2019-01-01T00:00:00Z --query aact-monthly-2019-01 \
    --output data/snapshots-aact-2019-01.jsonl
python pipeline.py --from snapshots             # picks up data/snapshots-aact-*.jsonl
```

To serve the model, point the backend at the model and the index it was
trained with: `CLINICAL_ML_MODEL_PATH=<repo>/data-pipeline/data/phase-transition-model.json`
and `CLINICAL_ML_REGISTRY_INDEX=<repo>/data-pipeline/data/registry-index.jsonl.gz`.
Without the index, ingested trials have no programme context and predictions
abstain.

## Scale target

Minimum software gates: 100 train / 40 calibration / 40 test trials with ≥10
per class in each — after exclusions (drug-group purge, snapshot-before-landmark
rule, phase mismatch). Realistically this means reviewing several hundred
trials. Track coverage in the workbench before training.
