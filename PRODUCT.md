# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Self-directed investors researching biotech and healthcare stocks for their own portfolios, without an analyst team behind them. They come to understand one company in depth: what its drugs are worth, what the next clinical catalyst is, how long the cash lasts, and whether the price already reflects it. They read carefully and want to check the reasoning, not just get a verdict.

## Product Purpose

ValoreaX brings clinical evidence and company economics into one research workspace so an investor can build a thesis they can explain. For a selected public company it ingests SEC financials, values each drug and sums the parts, tracks clinical and FDA catalysts, gathers analyst and news coverage, and produces transparent, explainable research signals.

It is currently a personal / portfolio project, deployed on Vercel. Success means the research it produces is inspectable end to end: every figure traces to its source, and a user can see why a signal says what it says.

## Positioning

Biotech-specific and provenance-first. The valuation is a sum-of-the-parts rNPV in which every drug is modeled as its own small company (ramp, peak, patent cliff, no terminal value), built automatically from the 10-K with no data entry. Inputs quoted from filing text carry verified verbatim quotes, and every input is labeled by source (SEC, quoted, derived, benchmark, override) and stays editable. Where the filing cannot support a number, the product says so and gives the reason instead of filling the gap.

## Operating Context

- Accounts are personal (Supabase email/password). Each account has its own research universe and watchlist; new accounts start empty.
- Main workflow: load a ticker, read the dashboard summary, then go deeper on Clinical Pipeline, Valuation & Financials, News Intelligence, Watchlist, and Backtest.
- Users check figures against primary SEC filings; the app links filings, accession numbers, and trial registry IDs to support that.
- Plutus is the in-app AI research assistant (Gemini). It explains valuations, clinical evidence, and backtest results, cites its evidence, and marks unsourced claims as unverified.

## Capabilities and Constraints

- Data sources: SEC EDGAR XBRL (keyless), ClinicalTrials.gov (keyless), Twelve Data (prices), Financial Modeling Prep (analysts), Finnhub (news), Gemini (Plutus). Each has a deterministic mock for offline use; sample data is always labeled as sample.
- Signals: Long / Short / Watchlist from seven weighted components, each showing its contribution and a plain-English reason. A missing input yields no component and a stated reason, never a zero.
- Backtest: buy-and-hold simulation against SPY and XLV, up to 15 years per run, on completed daily closes, excluding dividends, fees, and taxes.
- Clinical ML: an experimental phase-advancement model (research candidate) ships with the backend. It estimates each Phase 1/2 drug's chance of reaching its next phase, shown beside the published rate and never folded into the valuation. Its view of upcoming Phase 1/2 readouts, weighted by drug value, can move the signal's catalyst factor by up to 10 points when no outcome has resolved in six months. It abstains when a model or evidence is missing.
- Terminology: rNPV, sum of the parts (SOTP), price-to-value, catalyst, runway, drawdown, signal, Plutus.
- Stack: React 18 + TypeScript + Vite + Tailwind frontend; Flask + SQLAlchemy backend; Supabase for auth and Postgres; Vercel deployment.

## Brand Commitments

- Name: ValoreaX, with the descriptor "Biotech Intelligence". The AI assistant is named Plutus.
- Voice: plain, careful, and evidence-led. States uncertainty and limits openly and never overstates what a model or AI knows.
- Every surface that shows research carries the stance "Educational research, not investment advice." Outputs are illustrative, never guaranteed returns.

## Evidence on Hand

- Real product capabilities and methodology are documented in `README.md` and `docs/` (valuation, signals, backtesting, data sources, clinical ML).
- The landing page uses an illustrative workspace explicitly labeled "no live company data shown".
- There are no testimonials, customers, user counts, performance track record, press, or pricing. Future work must not invent any of these.

## Product Principles

1. **Show the source.** Every number traces to a filing, registry, provider, or a labeled assumption the user can inspect and edit.
2. **A gap is not a zero.** When data or a model is missing, say so and why rather than imputing a value.
3. **Explain, never advise.** Signals and AI output describe the evidence and their own uncertainty; they are research aids, not recommendations.
4. **Biotech first.** Model drugs, trials, catalysts, and runway as the economics of the business, not as a generic stock screen.
5. **Depth on demand.** Give the self-directed investor a clear summary first and full provenance one step away.

## Accessibility & Inclusion

Target WCAG 2.2 AA: contrast, keyboard access to every control (including chart markers and interactive cards), screen reader labels for charts and figures, and respect for reduced-motion settings.
