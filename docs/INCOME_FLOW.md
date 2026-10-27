# Revenue to net income

The dashboard and valuation page show an annual income statement as an interactive
Sankey diagram. Users can choose among the latest four available fiscal years, inspect
nodes with a mouse, keyboard or touch, and switch to an exact-dollar breakdown table.
The diagram uses compact M/B/T amounts; details and tables use comma-separated dollars.
It supports light and dark themes.

The card sits beside the financials card in a full-width row below everything else, on
both the dashboard and the valuation tab; the two stack below the `xl` breakpoint.

The flow reads top to bottom like the statement: revenue first, net income last, one row
per line. A text column holds each label and its amount (tabular numerals, never over a
mark); a flow column beside it draws each value as a bar on a shared zero baseline, laid
out at the card's measured width. Costs drop straight down from their own slice of the
subtotal above, income joins the slice it adds below, and the continuing earnings run
down the baseline, so every length is its value at one scale and nothing scrolls sideways.
Loss-making periods use the signed bridge, which also runs top to bottom.

## Accounting rules

- Revenue → gross profit → operating income → pretax income → net income.
- Gross profit can be calculated as revenue less reported cost of revenue. Conflicting
  gross-profit / cost disclosures cause that subtotal to be omitted with a warning.
- R&D and SG&A are separated only when they fit inside the cost total. The remaining
  cost is explicitly calculated. A G&A-only disclosure is labeled as such.
- Interest expense is an income-statement adjustment, not cash interest paid.
- Taxes may be an expense or a benefit. Below-tax differences are labeled as calculated
  adjustments; they are not automatically attributed to discontinued operations or NCI.
- Each transition satisfies `next subtotal = previous subtotal − sum(adjustments)`.
  Positive adjustments are costs; negative adjustments increase earnings.
- Offsetting expenses and income are netted only in the Sankey geometry, so every node
  width equals its actual subtotal. The table preserves all separate signed adjustments.
- Negative subtotals use a signed earnings bridge with a zero axis. Negative earnings
  are never drawn as positive-width profit ribbons. Zero revenue has no margin ratio.

Reported net income is required. `ProfitLoss` is preferred (consolidated including NCI);
`NetIncomeLoss` is the fallback (parent-attributable), with the selected basis displayed.
Missing earnings are never inferred as pretax less tax or converted to zero. Optional
subtotals can be skipped, with aggregate reconciliation and an explanation.

All combined values must be finite, reported/derived annual USD metrics from a 10-K or
10-K/A with the same start/end dates and fiscal year. Annual durations must be 300–400
days. The view is historical accounting, not a cash-flow statement or forecast.

## Data and refresh

Normalization version 4 persists gross profit and net income as optional metrics. No
schema migration is needed. Previously ingested companies can recover missing fields
from their own saved SEC company-facts response in memory, without rewriting the database.
The chart follows existing navigation/ingestion refresh rules and makes no additional
SEC or market-data calls. Year and display switches are local. Small parsed results use
a bounded process cache keyed by payload content hash and normalization version; refreshed
filings naturally invalidate that cache. Every request resolves the current account's
company before reading its financials or saved filing.

Accounting background: [SEC beginner's guide to financial statements](https://www.sec.gov/about/reports-publications/beginners-guide-financial-statements).
