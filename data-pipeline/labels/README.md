# Label adjudication protocol

The schema is enforced by `backend/app/ml/data.py::validate_label()` — the
builder rejects anything that doesn't conform, so this document is the
*human* protocol around it. Read `docs/CLINICAL_ML.md` ("Reviewed transition
labels") for the full rules; this is the operational checklist.

## Per-trial checklist

1. **Confirm the landmark.** The snapshot used for this trial must have
   `retrieved_at <= prediction_at` and describe the same `from_phase`.
   Choose the cohort's landmark policy once (e.g. primary-completion date),
   before looking at outcomes.
2. **Positive (`outcome: 1`).** Find the *distinct* next-phase trial:
   - same drug/biologic (check aliases; unify under one `drug_group`),
   - same indication,
   - sponsor continuity (note transfers explicitly),
   - record its NCT id as `next_trial_nct`.
3. **Negative (`outcome: 0`).** One of:
   - `documented_discontinuation` — cite the evidence, or
   - `reviewed_no_transition` — ≥3 years from `prediction_at` to `outcome_at`,
     a documented search, and expert review. A missing newer trial,
     `COMPLETED`, or `TERMINATED` status alone is **not** a label.
4. **Chronology.** `prediction_at < outcome_at <= known_at <= reviewed_at`.
   `known_at` is when the outcome became public; `reviewed_at` is when you
   adjudicated it.
5. **Evidence.** `source_url` points at the evidence (registry record, press
   release, filing); `rationale` explains the intervention/indication match or
   the negative decision in a sentence or two. Name the reviewer.

## Ambiguity policy

Unresolved or poorly linked cases **stay unlabeled**. Do not use Kaggle
completion status or a paper's mixed endpoint/approval label without
re-adjudication. The trainer reports exclusions; a growing exclusion count is
a signal to widen the cohort, not to relax the rules.

## File format

`data/reviewed-transitions.jsonl` — one JSON object per line, exactly the
schema in `docs/CLINICAL_ML.md`. An annotated example lives in
`reviewed-transitions.jsonl.example` (schema illustration only, not real data).

## Review sheet workflow

`python -m labels.adjudicate` labels the clear-cut candidates automatically
(rules in its docstring). Use the review sheet for the rest, and to audit a
sample of the automated labels: a human decision on a trial overrides the
automated one when `pipeline.py` merges them.

`python -m importers.candidates` drafts a label for every eligible trial
from the local registry index and CTO's phase linkage, each link checked for
same product, same indication, next phase, sponsor and registration after
the landmark. `python -m labels.review export` writes
`data/review-sheet.csv`: every case the rules left open, with the reason in
`open_because`, plus a random 5% audit sample of automated labels (marked
`automated (audit sample)`). Cases one check short of a label come first.

For each row, fill in:

- `decision`: `accept`, `reject` or `unresolved` (blank also means unresolved).
- `reviewer` and `rationale`: who decided, and the evidence in a sentence.
- Any draft field that is wrong. Most often that's `drug_group` (unify aliases
  and code names), `indication`, or `next_trial_nct` when a lead in
  `other_leads` is the real successor.

Then `python -m labels.review promote` appends accepted rows to
`data/reviewed-transitions.jsonl`. Every row goes through `validate_label`.
If any accepted row fails, nothing is written and the errors name the rows.
The sheet's order is triage, not approval: every draft comes from registry
matching and weak supervision.

Before the first training run, `python -m labels.holdout` (run by `pipeline.py`) locks away about
20% of drug families as the validation holdout. Keep `--salt` and
`--fraction` fixed after that.

A hand audit of 30 random automated labels is in `audit-2026-12.md`: 26 were
correct, which puts automated label precision at roughly 70–95%.
