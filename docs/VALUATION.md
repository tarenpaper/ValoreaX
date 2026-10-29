# Valuation — drug rNPV with whole-company DCF fallback

A biotech's value sits in a handful of discrete drugs, each with a launch ramp, a peak, and a
cliff when exclusivity ends. A single company growth rate and a perpetual terminal value
describe none of that, so this platform values **each drug as its own mini-company** — a
risk-adjusted NPV — and aggregates the drugs into one company value.

**Drug rNPV has no terminal value.** The separate operating-business DCF below does.

Everything is built automatically from the company's own SEC filings. Nothing needs entering,
and every value can be overridden or a drug excluded.

## Applicability and business coverage

This is a **drug model**, not a general valuation engine for every healthcare company.
Abbott's diagnostics, devices and nutrition businesses cannot be valued as drugs with
patent erosion. Explicit testing, device and nutrition product lines are classified as
`non_drug` and excluded from drug assembly and analogs. The same check applies to legacy
stored assets at valuation time, so a re-sync is not needed to stop valuing them as drugs.
Unrecognized brand names are not positively verified as pharmaceuticals by this label check.

Before producing a company value, `valuation/valuation_coverage.py` reconciles included,
valued marketed and royalty assets against consolidated revenue for the **same fiscal year**:

- At least **95%** of reported revenue must be represented. This is an explicit model
  coverage policy, not an accounting materiality rule or proof of a complete future pipeline.
- Coverage uses original extracted revenue, never user revenue overrides or projected sales.
  Retired, unvalued, excluded, stale-year and unverified geographic totals do not count.
- Duplicate revenue members or totals above 100.5% fail reconciliation. The 0.5% tolerance
  accommodates filing rounding; the returned fraction is not clamped to hide excess coverage.
- Missing consolidated revenue is unknown, not zero. Explicit zero-revenue companies can
  retain pipeline valuations; positive marketed sales against zero revenue fail reconciliation.
- **Pre-commercial** companies (status `pre_commercial`) are also eligible: positive revenue,
  no marketed or royalty line at all (excluded rows count, so excluding a drug cannot unlock
  this), and reported R&D above revenue. Their grant, service or milestone income is not a
  drug line and is not valued separately. Missing R&D does not qualify, and a large business
  that does not break revenue down by product (revenue above R&D) stays incomplete.
- **Gap filled on comparables** (status `gap_filled`): when included drugs cover at least
  **50%** but less than 95% of revenue, the uncovered revenue is valued at the median
  value-to-sales multiple (rNPV ÷ base revenue) of the company's own established (3+ years),
  valued, current marketed products, and the SOTP company value is produced. The result is
  returned as `comparables_value` (`revenue`, `multiple`, `value`, `comparables`) and shown
  on its own line, never folded into drug value. Because those multiples are net of selling
  costs, gap revenue that no current product already carries is credited against SG&A
  when computing overhead (an unvalued current product is credited once, as a product).
  The sensitivity grid re-derives the multiple in each scenario. Below 50% coverage, or with
  no established marketed product to compare against, coverage stays `incomplete`.

If coverage fails, individual drug estimates remain available, but company equity, per-share
value, price/SOTP, corporate overhead deductions and company sensitivity are unavailable.
In particular, SG&A belonging to missing operating businesses is **not** treated as residual
corporate overhead. Valuation and structural-concentration signals receive no inputs from
this partial model; Plutus receives the coverage explanation with its evidence.

The API's `coverage` object and the valuation overview show the fiscal year, reported and
covered revenue, the unmodeled difference, omitted lines and the reason for withholding a
company estimate. Model-versioned cache keys invalidate results calculated before this guard.

A diversified business uses the consolidated DCF fallback below when its financials support
it. The two models are alternatives: drug values are never added to consolidated DCF.

## Whole-company DCF fallback

When drug rNPV cannot produce a per-share estimate, `valuation/dcf.py` attempts a DCF of the
entire operating business. This handles diversified businesses such as Abbott without
requiring every device or nutrition product to be modeled as a drug.

1. Read up to three annual US-GAAP periods. Compute FCFF as operating cash flow − reported
   capex + after-tax interest paid − after-tax investment interest income. Cash interest
   excluding capitalized interest is preferred; reported expense is an explicitly labeled
   proxy. CFO already includes SG&A, R&D, cash taxes and working-capital changes, so these
   are not deducted again. The standard CFO-to-FCFF relationship is described by
   [CFA Institute](https://www.cfainstitute.org/insights/professional-learning/refresher-readings/2026/free-cash-flow-valuation).
2. Apply the median available annual FCFF/revenue margin to latest revenue. Each year's
   interest adjustment uses its effective tax rate when between 0% and 35%; otherwise the
   assumption is 21% with positive pretax income, or 0% without it. One-year baselines and
   missing investment-income adjustments are explicitly flagged.
3. Project five annual periods from that normalized base. Initial growth defaults to
   historical revenue CAGR, capped at ±10%, and fades linearly to 2% terminal growth by year
   five. Both growth assumptions are editable. This assumes historical cash conversion and
   reinvestment intensity remain representative; it is not a detailed operating forecast.
4. Discount each projected FCFF at the selected WACC. Terminal value is year-five FCFF ×
   (1 + terminal growth) / (WACC − terminal growth), discounted five periods. WACC must
   exceed terminal growth. Stable growth is highly influential, as discussed by
   [Damodaran](https://pages.stern.nyu.edu/~adamodar/New_Home_Page/valquestions/stablegrowthrate.htm).
5. Add reported liquidity, subtract book debt and divide by reported shares. Display a
   distinct **Price to DCF** multiple; do not combine this with a terminal-free SOTP multiple.

Eligibility requires positive latest and normalized FCFF; matching annual revenue, CFO and
capex; usable interest, liquidity, debt and shares; consistent currencies; and a latest
annual period no more than 550 days old. Missing capex or interest is not zero. Cash-burning
companies need an explicit turnaround forecast and remain unavailable here. This model
does not support banks/insurers or IFRS cash-flow classification.

Cash is treated as non-operating liquidity and debt uses book value. Preferred equity and
noncontrolling claims are not separately modeled. Historical one-offs, acquisitions,
stock compensation, dilution and future changes in reinvestment remain limitations. The UI
shows terminal-value dependence and warns above 70%; sensitivity varies WACC and terminal
growth, with invalid cells unavailable.

SEC normalization now includes `InterestExpenseNonoperating`, `InterestPaidNet` and
`InvestmentIncomeInterest`. Existing accounts recover missing interest fields in memory
from their own stored raw filing snapshot, without another provider call or database write.
A normal company re-ingest persists the new fields. DCF cache keys include historical metrics,
the raw snapshot, model version, date and scenario assumptions.

Plutus receives the active model and scenario. Signal engine v5 uses price/DCF against 1×
as a separate basis, never against terminal-free drug multiples. Drug concentration and
patent-cliff scores remain suppressed when the drug model lacks coverage.

## Where each number comes from

Every input carries one of five provenance labels, shown in the UI and returned by the API:

| Label        | Meaning                                                  |
| ------------ | -------------------------------------------------------- |
| `sec`        | Reported in the filing's XBRL.                            |
| `sec_quoted` | Quoted verbatim from the filing's text, quote verified.   |
| `derived`    | Computed from the company's own reported figures.         |
| `benchmark`  | A published industry figure (`rnpv_benchmarks.py`).        |
| `override`   | The user's edit.                                          |

### Per-drug revenue — `valuation/product_revenue.py`

Company-facts (the API behind every other metric) has no product detail, so revenue per drug
comes from the 10-K's **XBRL instance document**, on `srt:ProductOrServiceAxis`. The parser
handles what real filings actually do:

- both revenue tags (`RevenueFromContractWithCustomerExcludingAssessedTax`, `Revenues`);
- a worldwide figure from a product-only context, or the sum of a geography partition when the
  filer only reports US / non-US; the basis travels with the value;
- products reported inside a segment or reporting unit (Pfizer) as well as standalone (Vertex);
- **no double counting** — a therapeutic-area parent that contains its own products (Lilly's
  Cardiometabolic Health contains Mounjaro) is dropped, using the definition linkbase's
  domain-member arcs;
- **overlapping detail views** — when the linkbase lists a subtotal or breakout as a flat
  sibling (Alnylam's TTR = AMVUTTRA + ONPATTRO; Biogen's OCREVUS royalty inside its anti-CD20
  revenue), the lines are reconciled against the filing's undimensioned consolidated revenue.
  This runs only when the valued lines (products and royalties) alone exceed it by more than
  0.1%. Lines with no segment or geography breakdown of their own are the candidates, and
  the one set whose removal reconciles to within 0.1% becomes `aggregate`. If no set fits, or
  more than one does, nothing changes and coverage reports the overlap. An overlap only with
  an unvalued `other` bucket (Vertex's CASGEVY inside "Other product revenue") never drops a drug;
- classification of each line as `product`, `royalty_collaboration`, `aggregate`, `non_drug` or `other`,
  with a stated reason. Aggregates ("Product revenues, net", "Excluding Comirnaty and Paxlovid")
  and the registrant's own subsidiaries are not drugs.

### Pipeline, populations and exclusivity — `valuation/llm_filing.py`

These exist only in the 10-K's prose, so Plutus (Gemini) extracts them under a strict contract.
A deterministic locator cuts the relevant section, splits it into cited chunks, and bounds the
size. It reserves passage space for products reported in XBRL, so their indications and drug
types are not lost among repeated pipeline descriptions. Two calls per filing are cached per
accession and extraction version.

Every extracted item must carry a **verbatim quote**, and the validator drops anything that
fails rather than repairing it:

- the quote must appear in the cited chunk, whitespace-normalized;
- the numbers, names and phase text must appear inside the quote;
- enums must hold (phase, territory, geography).

A pipeline phase comes from the cited quote, never from the model's phase field alone.
Explicitly quoted small-molecule or biologic descriptions can select that drug's erosion
curve; vaccines, cell therapies, gene therapies and ambiguous descriptions retain the
conservative default. The quote and source label travel with the valuation model.

Deterministic post-processing then runs in Python, not the model: the effective LOE per
territory is the **latest** protection listed (Mounjaro US 2036, not the 2027 data-protection
date); "Phase 2/3" maps to Phase 2, the conservative reading; a programme that is really a
marketed drug in the same indication is deduplicated away.

A patent table often names two brands at once ("Mounjaro/ Zepbound") where XBRL reports them
separately, so combined names are split before matching.

Three more naming hazards are handled so one molecule does not become several programmes:

- **FDA biologic suffixes.** Every biologic generic name carries a meaningless four-letter
  suffix, so Trodelvy appears as "Trodelvy" in the product table and
  "sacituzumab govitecan-hziy" in the pipeline. Alias lookup falls back to the unsuffixed
  form — exactly four letters, so three-letter stems like `exa-cel` are untouched.
- **The filing's own shorthand.** Gilead introduces "sacituzumab govitecan-hziy" and later
  writes "SG", which would otherwise become a programme of its own. A name of four
  characters or fewer that is an initialism or prefix of exactly one other programme is
  expanded to it; an ambiguous abbreviation is left alone rather than guessed at.
- **Combinations are not shorthand.** "dom and zim" (domvanalimab + zimberelimab) is a real
  programme distinct from either component, so it is deliberately left as it is.

The same molecule in a *different indication* remains a separate asset — Trodelvy is in four
Phase 3 indications at Gilead, and those are four programmes, not one duplicated.

Without a Gemini key, marketed drugs are still modelled from XBRL; the pipeline and exclusivity
dates are reported as unavailable rather than guessed. If a key is added later, the same filing
is reprocessed for missing business extraction.

### Peak sales for pipeline drugs — `valuation/drug_assets.py`

SEC never states peak sales, so they are derived:

> disclosed patient population × what the company already earns per patient

The **analog rate** is the latest-year revenue of the company's *established* indications
(three years of reported sales) divided by their disclosed populations, pooled. Revenue is
grouped by indication first, so one population serving two drugs is counted once. A US
population is compared with US revenue where the filing allows; a mismatch is flagged.

Four guards keep this honest:

- **Already-served indications are not valued.** A next-generation drug for an indication the
  company already sells into would re-count patients whose revenue the marketed drug's model
  already carries. It is listed with that reason and no value.
- **Overstatement flag.** A derived peak above the company's largest current product is capped
  at it, and both the cap and the uncapped figure are shown with a warning.
- **No population, no value.** A programme without a disclosed population is listed with its
  phase, probability and timing, and no number.
- **No analog, no value.** A company with no established indication — most pre-revenue
  companies — values no pipeline at all.

### Benchmarks — `valuation/rnpv_benchmarks.py`

The only inputs from outside the filings, collected in one module, labelled, and overridable:

- cumulative probability of reaching market by phase, from BIO / Informa / QLS *Clinical
  Development Success Rates 2011–2020* (≈ 7.9% / 15.1% / 52.4% / 90.6%). **Verify against the
  published report before relying on these commercially**; rates vary widely by therapeutic
  area, which this does not model. Preclinical programmes have no published rate here and are
  deliberately left unvalued.
- years to launch and to peak — planning conventions.
- exclusivity for a pipeline drug the filing gives no expiry for: assumed to run 12 years from
  launch. Without it a programme would plateau to the end of the horizon, which is the
  perpetual-value assumption this model exists to avoid.
- post-exclusivity erosion, small molecule vs biologic. A cited filing description can select
  the curve; otherwise the small molecule (faster erosion, lower value) is the default.

## The engine — `valuation/rnpv.py`

Pure, no I/O. Per drug, yearly to a 25-year cap:

- **Revenue** — marketed drugs start from the latest SEC product revenue and grow at their own
  trailing rate (capped), decaying to flat; pipeline drugs ramp from launch to derived peak.
  Both then plateau to LOE and erode.
- **Probability** — 1.0 for marketed and royalty lines; the phase's cumulative probability for
  pipeline programmes.
- **Costs** — cost of goods from the company's SEC gross margin, commercial cost from its SG&A
  share of revenue. Royalty lines carry neither: they arrive net.
- **Development cost** — the published annual cost of running a programme at its phase, per
  programme. It is deliberately *not* the company's R&D budget divided by the programmes its
  10-K happens to name: Lilly's $13.3B funds hundreds of programmes, so splitting it across
  the nine named in Item 1 charged each $1.48B a year and drove their value negative. R&D
  beyond the modelled programmes is not subtracted, because the model also omits the future
  programmes that spending will create — the same symmetry that keeps terminal value out.
- **Risk weighting** — revenue is uncertain, the spending to get there is not:

  ```
  risked = (cash_flow + development) × probability − development
  ```

- **Tax** — the company's SEC effective rate (income tax ÷ pretax income, bounded 0–35%), or
  21% statutory when pretax income is negative. Applied to positive flows only; NOLs are not
  modelled.
- **Discounting** — default 10%, editable. Clinical risk sits in the probabilities, so the rate
  must **not** also carry a risk premium.

### Continuing value — the pipeline the filings cannot support

Most large pharma discloses no patient populations at all. Lilly's 10-K contains none: every
"approximately N people" in it is an employee count, and the only population-shaped figure is
the Orphan Drug Act's own 200,000 threshold. Across seven companies checked, only Vertex (8)
and Moderna (4) disclose any; Lilly, Gilead, Biogen, Amgen and Regeneron disclose none.

Recording those programmes as worth nothing understates those companies systematically. So a
**continuing value** stands in, on the company's own **median established marketed product**,
halved. The median rather than the mean keeps one blockbuster from setting the bar; the
three-year established rule keeps a just-launched drug out (Vertex's median across all four
products is $0.5B, because Casgevy and Journavx have barely started selling — established-only
gives $5.6B); and the haircut reflects that this analog is weaker than a disclosed population.

It is still not a terminal value. Each programme is a finite drug model, risk-weighted by
phase and ending at a patent cliff. It sits on **its own waterfall line** so drug value stays
the number the filings support, and it can be switched off with
`include_continuing_value: false`.

Two exclusions matter:

- Programmes withheld for **cannibalisation** or for having **no published success rate** get
  nothing. Those are real absences of value, not undisclosed ones.
- A programme worth **less than it costs to finish** is treated as discontinued rather than
  counted against the company — management can stop funding it, so its downside is bounded at
  zero. For a company whose median product is small this is common: half of a $565M median
  cannot cover a $300M-a-year Phase 3.

### Aggregation

```
Σ valued drug rNPV + continuing value − PV of corporate overhead + net cash
    = equity value ÷ shares
```

Overhead is SG&A not already charged to a marketed drug, discounted only over the life of the
drugs being valued — never in perpetuity. R&D is not subtracted again at the company level:
each programme carries its own, and an unvalued programme's cost is excluded along with its
value, so a company whose pipeline cannot be valued is not worth less than its cash.

With no valued drug the result is **"no company value shown"** next to net cash, not a number.

## Storage

Migration `0004`:

- `product_revenues` — one row per XBRL member and fiscal year, with accession, tag and
  geography basis. Unique on company + member + year.
- `drug_assets` — the modelled drug. `extracted` (what the filing said, with quotes) and
  `overrides` (your edits) are **separate JSON columns**, so a newer 10-K refreshes the filing's
  values without discarding your work.

Both are account-scoped through the company and carry row-level security on PostgreSQL.

## API

| Method | Path                            | Description                                            |
| ------ | ------------------------------- | ------------------------------------------------------ |
| GET    | `/companies/{id}/drugs`         | Drugs with extracted values, overrides, and product lines. |
| POST   | `/companies/{id}/drugs/sync`    | Rebuild from the latest 10-K. Skips until a new one appears; `{"force": true}` overrides. |
| PATCH  | `/drugs/{id}`                   | Set overrides, `included`, or `reset_overrides`.        |
| POST   | `/companies/{id}/valuation`     | Run drug rNPV or whole-company DCF fallback.             |

```json
{ "discount_rate": null, "horizon_years": 25, "include_sensitivity": false,
  "dcf_growth_rate": null, "dcf_terminal_growth_rate": 0.02 }
```

Pass `"include_sensitivity": true` for the 5×5 discount × sales grid. It re-projects
every drug, so it is off by default. Unchanged inputs reuse the last hour's stored
projection.

In the valuation panel, select **Calculate sensitivity** to request the grid.
Changing valuation inputs clears it; load it again to analyze the updated assumptions.

The response carries the waterfall, each drug's yearly model and provenance, the unvalued
programmes with their reasons, excluded drugs, the economics and their sources, and
(when requested) a sensitivity grid over discount rate × a proportional shift in every
drug's sales (each cell is re-projected, since costs do not scale with revenue).

## What this does not model

Per-drug NOLs, litigation or settlements changing an LOE date, platform or replenishment value
beyond the modelled drugs, quarterly product revenue, or market-implied pipeline value.
The DCF fallback models consolidated cash generation rather than individual programme outcomes.

Not investment advice. The benchmarks are published averages, the peak-sales analog is an
estimate, and neither is a filing fact.

## Lifecycle and scenario consistency

- Growth uses elapsed fiscal years, including gaps in the reported history.
- Post-expiry marketed sales are anchored to the reported fiscal year; only subsequent
  changes in the erosion curve are applied to already-eroded revenue.
- Explicit peak-sales/probability overrides re-evaluate an unvalued pipeline asset's
  eligibility. Resetting overrides restores the extracted-data limitations.
- Missing assets are retired from valuation after their source is successfully processed.
  They remain visible, retain overrides and inclusion preferences, and can be restored if
  they reappear. Failed pipeline extraction does not retire prior pipeline records.
- Company research accepts `discount_rate` (0.01–0.50, default 0.10). The dashboard sends
  its selected rate; the resulting evidence participates in the research cache key.

## Deployment

Apply migration `0004_drug_assets` with `alembic upgrade head` from `backend` against the
intended database before deploying this version. It adds product revenue and drug asset
storage and enables PostgreSQL row-level security. Existing companies build their drug
models on the next valuation sync. Deploy the matching frontend and backend together:
the response now distinguishes drug rNPV, whole-company DCF, and unavailable valuations.

## Automatic company WACC

Omitting `discount_rate` (or sending `null`) now selects automatic WACC. An explicit
1–50% rate remains a manual override. The response includes `discount_rate_mode` and
`wacc`, including the recommended rate, capital weights, input dates, source labels,
and warnings. The panel starts in automatic mode and offers a return to it after edits.
Sensitivity scenarios use the selected rate; Plutus receives the same selected rate
and its WACC evidence. Signals and company valuation multiples default to automatic WACC.

`WACC = E/(E+D) × (Rf + beta × ERP) + D/(E+D) × Kd × (1 − T)`.

- **E:** latest available close times reported shares. **D:** reported book debt as
  a proxy for market debt, without subtracting cash. Missing debt differs from zero debt.
- **Beta:** covariance of issuer/SPY price returns divided by SPY variance, with identical
  return intervals, at least 60 observations, and at most 252. Histories cover 400 calendar
  days; gaps beyond seven days are excluded. This is a price-return beta, not total return.
  Insufficient, constant, or stale history uses an explicitly labeled beta of 1.
- **Rf:** latest valid FRED DGS10 observation, no more than ten calendar days old.
  Treasury-feed failure uses a labeled 4% assumption. Sample/test mode does not call FRED.
- **ERP:** assumed 5%, not a live observed equity premium.
- **Kd:** annual SEC interest expense divided by year-end debt, floored at Rf. This is a
  historical borrowing-cost proxy, not a current bond yield. When interest is missing,
  use the explicitly assumed Rf + 3% credit spread.
- **T:** assumed 21% US federal marginal rate if reported pretax income is positive;
  otherwise no immediate interest tax shield. State, foreign, and deferred taxes are not modeled.

Missing equity/debt inputs, stale equity prices, or a calculated WACC outside 1–50%
produce a labeled 10% fallback rather than a claim of company-specific precision.
Market and macro fetches are cached for 24 hours; failed fetches retry after five minutes.
Shared SPY and Treasury cache entries avoid per-company repeats. Existing SEC filings are
renormalized once after the normalization-version update to extract interest expense.

Method references: [Damodaran, cost of capital](https://pages.stern.nyu.edu/~adamodar/New_Home_Page/wacccentral.html)
and [FRED DGS10](https://fred.stlouisfed.org/series/DGS10).
