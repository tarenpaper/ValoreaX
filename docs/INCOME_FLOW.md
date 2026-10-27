# Revenue to net income

The dashboard and valuation page show an annual income statement as an interactive
Sankey diagram. Users can choose among the latest four available fiscal years, inspect
nodes with a mouse, keyboard or touch, and switch to an exact-dollar breakdown table.
The diagram uses compact M/B/T amounts; details and tables use comma-separated dollars.
It supports light and dark themes.

The card sits beside the financials card on the dashboard (a full-width row under the
valuation and research panels) and on the valuation tab (under the valuation panel); the
two stack below the `xl` breakpoint. When the card is narrower than the wide diagram needs,
the flow switches to a compact top-to-bottom layout at the card's measured width: each
subtotal is a horizontal bar, each cost drops straight down from its own slice into a
labelled row, and widths stay exact. Loss-making periods likewise put each bridge label
above a full-width bar. Neither view scrolls sideways.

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
