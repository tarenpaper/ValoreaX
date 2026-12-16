# Clinical phase-advancement NLP

The model's target is **whether a drug program advances from Phase 1 to Phase 2,
or from Phase 2 to Phase 3, for the same indication**. It estimates the chance
from language in a timestamped ClinicalTrials.gov study snapshot, alongside a
small set of study-design fields. It does not predict Phase 3 approval, meeting
a particular endpoint, or stock performance. A 70% score means a calibrated
estimated 70% chance of the specified next-phase transition in the reviewed
cohort; it is not a confidence interval or a guarantee.

No real transition-label dataset or trained model ships with the application.
Until an independently reviewed dataset is prepared, the page shows trial
coverage and withholds percentages.

## Data collection

From `backend/`, install `requirements-ml.txt`, then collect full registry
snapshots:

```sh
python -m pip install -r requirements-ml.txt
python -m app.ml ingest --query 'AREA[StudyType]INTERVENTIONAL' --limit 1000 --output ml-data/registry-snapshots.jsonl
```

On Windows, use `.venv\Scripts\python.exe` instead of `python` if the virtual
environment is not activated. The command creates a JSONL file and adjacent
`.manifest.json` showing the query, retrieval time, count, and whether results
were truncated. The same content version keeps its earliest observed retrieval
time on repeated pulls. `backend/ml-data/` is ignored by Git; copy it separately
between computers. Run one writer at a time per output path.

The broad example query is a coverage check, not a representative cohort. Define
the cohort before selecting labels. Collect both advancing and non-advancing
programs. The initial 100-record local smoke-check dataset is too small and too
recent to train this model.

Historical snapshots are essential. A current registry record cannot be
backdated to the study start date: it may include descriptions, amendments, and
posted results added years later. Use independently verifiable earlier versions
or prospectively captured files with their true availability time. AACT's archived
snapshots and ClinicalTrials.gov record histories are starting points, but the
current CLI does not import them automatically. Reconstructing historical v2-like
records with faithful provenance requires a separate importer and audit.

## What the NLP model reads

The feature extractor reads the following **as they appeared in the snapshot**:

- Registered brief and detailed descriptions; eligibility criteria; primary
  outcome names, descriptions, timeframes; and condition names.
- If posted before the prediction date, primary-result titles, descriptions,
  statistical comments, p-values, and measure values.
- Phase and design; enrollment, start-to-primary-completion duration, sites
  and countries as registered at the snapshot (actual at completion,
  anticipated while a trial is active); arm types, endpoint, condition,
  product and collaborator counts; eligible ages and healthy volunteers; and whether results were posted.
  Oversight fields are left out because the registry only added them in 2017.

It excludes trial IDs, registry status text, termination reasons, news,
company statements, and later-phase trial records from the language model.
A completed Phase 1 or 2 study can be scored if its snapshot predates the
next-phase transition and its protocol language is present. Current study
status is used only for eligibility. The word vectorizer learns its vocabulary
and inverse-document frequencies from the training partition only. Training
uses unigram/bigram TF-IDF plus design fields in a regularized logistic
regression, with separate sigmoid probability calibration. The regularisation
strength and the text block's weight are chosen on the last quarter of the
training period. The model is a discrete-time hazard model over six half-year
periods of the three-year horizon, so trials still inside their horizon at
the cut-off contribute the periods already observed (see
`data-pipeline/README.md`). The artifact (version 3) stores per-period
baselines and calibration intercepts under `hazard`; the served probability
is one minus the chance of surviving every period.

## Reviewed transition labels

Put **one JSON object per line** in `ml-data/reviewed-transitions.jsonl`.
The following object is only a schema example, not a real trial outcome:

```json
{"nct_id":"NCT00000001","target":"next_phase_transition","outcome":1,"from_phase":"PHASE2","to_phase":"PHASE3","indication":"Example condition","drug_group":"curated-example-drug-family","prediction_at":"2020-02-01T00:00:00Z","outcome_at":"2021-03-01T00:00:00Z","known_at":"2021-03-02T00:00:00Z","reviewed_at":"2026-01-01T00:00:00Z","next_trial_nct":"NCT00000002","reviewer":"Named reviewer","source_url":"https://example.com/replace-with-evidence","rationale":"Replace with evidence that the same program advanced in the same indication."}
```

- `outcome: 1` requires a distinct, verified `next_trial_nct` in the specified
  next phase. Confirm the drug or biologic, aliases, sponsor transfer, and
  indication match. A Phase 1→2 and Phase 2→3 transition are the two supported
  events. A new trial for a different drug or indication is not a positive.
- `outcome: 0` requires `negative_reason` to be either
  `documented_discontinuation` or `reviewed_no_transition`. The latter needs
  at least three years of follow-up from `prediction_at` to `outcome_at`, a
  documented search, and expert review. A missing newer trial, `COMPLETED`,
  or `TERMINATED` status alone is **not** a negative label.
- `source_url` must point to the evidence; `rationale` should document the
  intervention and indication match or the negative decision. `drug_group`
  must unify aliases and combinations that could otherwise leak across splits.
- Require `prediction_at < outcome_at <= known_at <= reviewed_at <= as_of`.
  The source snapshot must have been retrieved no later than `prediction_at`
  and must describe the same `from_phase`. Choose one prediction landmark
  policy for the cohort, such as enrollment or shortly after the trial readout;
  do not choose dates after seeing which programs advanced.
- The automated labels (data-pipeline) use a three-year horizon: a positive is
  a next-phase trial registered within three years of `prediction_at`, and
  `known_at` is when the horizon closes, so positives and negatives become
  available at the same delay. Human labels for the same cohort should follow
  the same definition and record `horizon_years: 3`.
- Program advancement can be delayed. Unresolved or poorly linked cases
  remain unlabeled. Do not use Kaggle completion status or a paper's mixed
  endpoint/approval label as a transition label without re-adjudication.

The training builder validates schema, chronology, snapshot hashes and phase.
It cannot verify scientific adjudication or whether an archived timestamp is
truthful. Review a sample independently before fitting a model.

## Fit and evaluate

Given genuine historical snapshots and reviewed labels, choose period boundaries
**before** examining held-out performance:

```sh
python -m app.ml train \
  --snapshots ml-data/historical-snapshots.jsonl \
  --labels ml-data/reviewed-transitions.jsonl \
  --train-until 2021-12-31T23:59:59Z \
  --calibrate-until 2023-12-31T23:59:59Z \
  --as-of 2026-09-01T00:00:00Z \
  --output ml-data/phase-transition-model.json
```

The dates are examples. The actual `as_of` cannot be in the future. At least
100 training, 40 calibration, and 40 test trials survive filtering, with at
least 10 examples of each class in each partition. These are minimum software
gates, not a sufficient dataset size. The split simulates deploying the model
at `--calibrate-until`: training and calibration outcomes must be public by
then (training trials up to `--train-until`, calibration trials after it), and
test trials come afterward, scored only once their outcome is public by
`--as-of`. Drug families seen in an earlier partition are removed from later
partitions. Every metric carries a 95% interval from resampling whole drug
families, and a `research_candidate` must also beat the prevalence baseline's
Brier score with 95% confidence. With `--follow-up`, the pool comes from
follow-up records reviewed as of `--calibrate-until` (including trials still
inside their horizon), and `--labels` supply only the test.

The JSON artifact reports Brier score, log loss, ROC-AUC, average precision,
calibration bins, phase breakdowns, exclusions, and comparisons with the overall
prevalence, phase-specific, recent phase-specific (calibration period) **and
design-only** baselines. A `research_candidate` must improve Brier and log loss
over all four baselines,
have test ROC-AUC at least 0.55, and a positive calibration slope. Otherwise it
is `evaluation_failed` and inference abstains. These heuristic gates do not
prove clinical utility or prospective accuracy. Reserve a new untouched cohort
for future model selection.

The artifact includes the fitted text vocabulary and IDF weights, design
scaling, coefficients, calibration, split membership and evaluation. Serving
uses plain JSON and standard-library math; it does not load a pickle or require
scikit-learn in the web backend.

## Building the dataset and validating

`data-pipeline/pipeline.py` builds labels and snapshots from public data,
trains, and validates in one command; see `data-pipeline/README.md`. Two
additions to the contract make that possible without hiding how the evidence
was obtained:

- **Reconstructed snapshots.** `snapshot(..., effective_at=...)` marks a
  record retrieved later, stripped of later-posted results, as a stand-in for
  an earlier date (`provenance: "reconstructed"`). `build_dataset` uses one
  only with `allow_reconstructed=True` (`--allow-reconstructed`), and only when
  no observed snapshot precedes the prediction date.
- **Automated labels.** `labels/adjudicate.py` labels clear-cut cases by
  fixed rules and marks them `adjudication: "automated"`. A human label for
  the same trial replaces it.

- **Programme context.** Each snapshot row carries a `context` block computed
  from the registry index (`app/ml/registry.py`) as of the row's date: earlier
  trials of the same product and their highest phase, the sponsor's earlier
  trials, and therapeutic area. Only trials registered before that date count.
  Training requires the block; `predict` abstains without it.

The artifact's `provenance` counts snapshot and label kinds per split, and
its `limitations` name both risks when they apply.

Beyond the trainer's temporal test, two cohorts never feed training:

```sh
python -m app.ml evaluate --model <model.json> --snapshots <snapshots.jsonl> \
  --holdout-labels <labels-holdout.jsonl> --as-of <as_of> --allow-reconstructed \
  --kind locked_holdout --output holdout-report.json
```

- **Locked holdout.** About 20% of drug families, split off by
  `labels/holdout.py` before training.
- **Benchmark.** CTO's expert-annotated 2020-2024 trials, re-labelled under
  this target by the same rules and kept out of the development cohort (run
  `evaluate` with `--kind benchmark_relabelled`). CTO's own success label is
  reported only as `cto_human_label_agreement`.

Trials or drug families the artifact already used are refused and counted
under `exclusions`. `--benchmark` still accepts any external file in the
`{nct_id, from_phase, outcome, completion_date}` format.

## Score fresh trials and connect the app

```sh
python -m app.ml predict \
  --snapshots ml-data/fresh-snapshots.jsonl \
  --model ml-data/phase-transition-model.json \
  --output ml-data/phase-predictions.jsonl
```

A prediction includes a calibrated next-phase probability, the model and
snapshot IDs, the proportion of trial terms covered by the learned vocabulary,
and influential words and design features. Text features are associations,
not causal explanations. Inference abstains for an ineligible stage, unseen
design category, insufficient vocabulary overlap, failed or missing model,
known development/test trial, or snapshot at/before the model evaluation cutoff.

`evidence_reliability` is `moderate` only when the relevant phase has at least
40 held-out examples and vocabulary coverage is at least 50%; otherwise it is
`limited`. It is a coarse coverage indicator, not a second probability or a
confidence interval. There is no `high` designation without prospective work.

### Ship the model

The deployed backend loads two files from `backend/clinical_model/`, which ship
with the code:

* `phase-transition-model.json`, the evaluated artifact (0.8 MB). It must match
  the deployed feature code (`feature_version`), which shipping them together
  guarantees.
* `registry-serving.json.gz`, the serving slice of the registry index (7.7 MB).
  The full index keeps every trial's conditions, names and statuses for labelling
  and takes 5 s and about 1.4 GB to load, too much for a serverless function.
  Programme context needs only the alias map and each product's and sponsor's
  earlier registration dates and phases, so the slice holds just those. It loads
  in under half a second, at about 400 MB for the whole process, and gives
  exactly the context the full index gives: the same `context()` code runs over
  both.

`manifest.json` records the model ID, the index build date and both files'
SHA-256. Package a new release after the pipeline passes:

```sh
cd backend
python -m app.ml bundle \
  --model ../data-pipeline/data/phase-transition-model.json \
  --registry-index ../data-pipeline/data/registry-index.jsonl.gz
```

It refuses a model that did not pass held-out evaluation. Commit the three files
and deploy. Only ingest reads the index; viewing reads the context stored with
each ingested trial.

Rebuild the registry index at least every six months (pipeline stage `index`,
then `bundle` again, no retraining needed). Programme history is counted from
that copy, so trials registered after it are missing. Predictions abstain once
a snapshot is more than six months newer than the copy behind its context.

`CLINICAL_ML_MODEL_PATH` and `CLINICAL_ML_REGISTRY_INDEX` override the bundled
files, and either one set to empty turns that part off. Both accept the full
index too. `CATALYST_PROVIDER=clinicaltrials`, the default, enables ingest.
After a deploy, `GET /api/v1/companies/<ticker>/clinical-ml` should report
`model_status: research_candidate`.

Ingest attaches programme context from the index as of retrieval time
(`python -m app.ml ingest --registry-index ...` does the same on the command
line).

The Clinical Pipeline page can ingest an account-scoped cohort and show trial
estimates or abstention reasons. Ingest searches ClinicalTrials.gov by the
issuer's name and also by the name of each included Phase 1 or Phase 2 drug the
valuation models (at most 25 names, 50 trials each). Registry sponsor names often
differ from the SEC issuer ("ModernaTX, Inc." for Moderna, Inc.), and partners run
trials under their own names. Trials found by drug name are labelled as such.
Matches and comparator drug names must still be verified.

## Use in ValoreaX: one estimate per drug

`app/services/clinical_programmes.py` turns trial scores into an estimate for
each valued drug, in two places:

* **Clinical Pipeline panel, "By drug in the valuation".** Each included Phase 1
  or Phase 2 pipeline drug from the 10-K, with the trials matched to it.
* **Valuation, lead programme readout.** The success/failure card gains the
  model's chance for that drug, and the value per share weighted by the chance
  of passing at the published rate and at the drug's own rate.

Matching: a trial belongs to a drug when one of its drug or biological
interventions contains the drug's name, a filing alias or a known brand/generic
alias (names under four characters are not matched), at the registry phase the
next step depends on (Phase 1 for `phase_1` and `phase_1_2`, Phase 2 for
`phase_2` and `phase_2_3`). Among scored trials the estimate uses, in order: the
trial behind the next dated readout, else the trials whose conditions share a
non-generic word with the filing's indication, else all of them, averaged. If the
drug already has a trial that starts at a later phase in that indication, the
step has been taken and there is no estimate. As in the labels, a combined Phase
1/2 or Phase 2/3 trial does not count as the next phase.

Calibration: the model's labels are stricter than the published rates (about 36%
for Phase 1 and 17% for Phase 2 on recent held-out trials, against published
transitions of 52% and 29%), so its numbers are not used as a pass rate. The
published rate stays the anchor and is moved by the odds ratio between the drug's
score and the model's average held-out prediction for that phase, capped at 2×
either way. A drug the model rates average keeps the published rate. Comparing
against the model's own average also cancels its tendency to over-predict.

What does not change: today's value, the rNPV probabilities and the success and
failure values all still use the published rates. The model line is shown beside
them and computed outside the cached valuation.

## Use in ValoreaX: upcoming readouts and the signal

* **Clinical catalysts tab.** Each pending readout carries a rating beside its status.
  A standalone Phase 1 or Phase 2 readout the model scores shows the chance its own trial
  leads to the next phase, shifted from the published rate as above, with an arrow for
  the direction and the points it adds to the signal. Combined Phase 1/2 and 2/3 trials,
  Phase 3 readouts (to filing) and trials the model abstains on show the published rate
  alone, which leaves the signal unchanged. Phase 4, unphased and Early Phase 1 studies
  are not rated and say why. A line above the list gives the total the ratings add to
  the signal, and the signal re-scores when trials are fetched or an outcome is recorded.
* **Ingest.** "Ingest trial evidence" also fetches every pending registry readout's trial
  by its NCT ID (up to 100), so the readouts on the timeline are covered even when the
  sponsor and drug-name searches miss them.
* **Signal.** Without a resolved catalyst from the last six months, the catalyst factor
  reads the readouts due within a year: each drug's shift weighted by its share of drug
  value, at most ±10 of 20 points. See [SIGNALS.md](SIGNALS.md#upcoming-readouts-and-the-clinical-model).
  A run for a past date uses only trial evidence ingested by then; a run for today uses
  the latest, even though its UTC retrieval date may already read tomorrow.

Primary references: [ClinicalTrials.gov study structure](https://clinicaltrials.gov/data-api/about-api/study-data-structure),
[ClinicalTrials.gov phase definitions](https://clinicaltrials.gov/study-basics),
[scikit-learn TF-IDF](https://scikit-learn.org/stable/modules/generated/sklearn.feature_extraction.text.TfidfVectorizer.html),
and [AACT archived snapshots](https://aact.ctti-clinicaltrials.org/downloads/snapshots?type=flatfiles&year=2024).
