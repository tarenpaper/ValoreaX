// Shared API response types (mirrors the backend serializers).

export interface Company {
  id: number;
  ticker: string;
  cik: string | null;
  name: string;
  sector: string | null;
  industry: string | null;
  exchange: string | null;
  currency: string;
  is_example: boolean;
  source: string;
  /** Pinned to the top of the sidebar. */
  pinned: boolean;
  updated_at: string | null;
  counts?: {
    filings: number;
    metrics: number;
    catalysts: number;
    signal_runs: number;
  };
}

export interface Metric {
  id: number;
  concept: string;
  value: number | null;
  unit: string;
  fiscal_year: number | null;
  fiscal_period: string | null;
  period_start: string | null;
  period_end: string | null;
  source: string;
  provenance: {
    xbrl_concept: string | null;
    taxonomy: string | null;
    accession_number: string | null;
    form: string | null;
  };
  quality: {
    status: string;
    confidence: number;
    note: string | null;
  };
}

export interface CompanySummary {
  company: Company;
  latest_fiscal_year: number | null;
  key_metrics: Record<string, Metric>;
  /** Stage-aware biotech figures; null when the company has no stored metrics. */
  biotech_profile: BiotechProfile | null;
  data_quality_warnings: string[];
}

export type BiotechStage = "pre_revenue" | "cash_burning" | "cash_generative";

/** A headline figure computed from stored SEC metrics (see biotech_profile.py). */
export interface BiotechFigure {
  value: number | null;
  unit: "USD" | "ratio" | "quarters";
  status: "reported" | "derived" | "missing" | "not_meaningful" | "inconsistent" | "estimated";
  source: string;
  confidence: number;
  note: string | null;
  inputs: string[];
}

export interface BiotechProfile {
  fiscal_year: number | null;
  stage: BiotechStage;
  stage_label: string;
  stage_reason: string;
  headline: string[];
  figures: Record<string, BiotechFigure>;
  thresholds: { pre_revenue_spend_ratio: number };
}

export interface Filing {
  id: number;
  accession_number: string;
  form: string;
  fiscal_year: number | null;
  fiscal_period: string | null;
  period_end: string | null;
  filed_date: string | null;
  source: string;
}

export interface Catalyst {
  id: number;
  company_id: number;
  drug_program: string;
  indication: string | null;
  event_type: string;
  trial_phase: string | null;
  expected_date: string | null;
  actual_date: string | null;
  outcome: string;
  source_url: string | null;
  notes: string | null;
  source: string;
  external_id: string | null;
  updated_at: string | null;
}

export interface CatalystIngestResponse {
  company_id: number;
  ticker: string;
  ingestion: {
    provider: string;
    fetched: number;
    added: number;
    updated: number;
    skipped: number;
    was_cached: boolean;
    warnings: string[];
  };
  catalysts: Catalyst[];
  disclaimer: string;
}

export interface AnalystConsensus {
  distribution: { strong_buy: number; buy: number; hold: number; sell: number; strong_sell: number };
  analyst_count: number;
  consensus_label: string | null;
  targets: { high: number | null; low: number | null; consensus: number | null; median: number | null };
  current_price: number | null;
  implied_upside: number | null;
  as_of_date: string | null;
  source: string;
}

export interface AnalystRating {
  institution: string;
  grade: string | null;
  action: string | null;
  price_target: number | null;
  rating_date: string | null;
  source: string;
}

export interface AnalystResponse {
  company_id: number;
  ticker: string;
  consensus: AnalystConsensus | null;
  ratings: AnalystRating[];
  disclaimer: string;
}

export interface AnalystIngestResponse {
  company_id: number;
  ticker: string;
  ingestion: {
    provider: string;
    analyst_count: number;
    rating_rows: number;
    consensus_label: string | null;
    target_consensus: number | null;
    implied_upside: number | null;
    was_cached: boolean;
    warnings: string[];
  };
  consensus: AnalystConsensus | null;
  ratings: AnalystRating[];
  disclaimer: string;
}

/** One projected year of a single drug's mini-company model. */
export interface AssetYear {
  year: number;
  revenue: number;
  gross_profit: number;
  commercial_cost: number;
  development_cost: number;
  pretax: number;
  tax: number;
  cash_flow: number;
  risked_cash_flow: number;
  discount_factor: number;
  present_value: number;
}

/** Where a modelled input came from, so nothing derived can pass as reported. */
export type Provenance = "sec" | "sec_quoted" | "derived" | "benchmark" | "override";

export interface AssetProvenance {
  id: number;
  key: string;
  indication: string | null;
  phase: string | null;
  origin: string;
  included: boolean;
  xbrl_member: string | null;
  overrides: string[];
  values: Record<string, unknown>;
  extracted: Record<string, unknown>;
  sources: Record<string, Provenance>;
  loe_note?: string;
}

export interface ValuedAsset {
  name: string;
  kind: "marketed" | "pipeline" | "royalty";
  probability: number;
  rnpv: number | null;
  unrisked_npv: number | null;
  peak_revenue: number | null;
  loe_year: number | null;
  years: AssetYear[];
  unvalued_reason: string | null;
  provenance?: AssetProvenance;
}

export interface WaccEstimate {
  rate: number; calculated_rate: number | null; status: "estimated" | "fallback";
  beta: number; beta_source: string; beta_observations: number; benchmark: string;
  risk_free_rate: number; risk_free_source: string; risk_free_as_of: string | null;
  equity_risk_premium: number; cost_of_equity: number; cost_of_debt: number;
  debt_source: string; tax_rate: number; market_equity: number | null; book_debt: number | null;
  equity_weight: number | null; debt_weight: number | null; warnings: string[];
  fiscal_year: number | null; price_as_of: string | null;
}

export interface DcfAssumptions {
  dcf_growth_rate?: number | null;
  dcf_terminal_growth_rate?: number;
}

export interface DcfHistory {
  fiscal_year: number; period_end: string; revenue: number;
  operating_cash_flow: number; capex: number; interest: number;
  interest_basis: string; interest_income: number; tax_rate: number;
  tax_basis: string; fcff: number; fcff_margin: number;
  sources: Record<string, { value: number | null; source: string; concept: string | null;
    fiscal_year: number; period_end: string; accession_number: string | null }>;
}

export interface DcfAvailable {
  status: "available"; reason: null; warnings: string[]; history: DcfHistory[]; method: string;
  forecast_years: number; base_fcff: number; normalized_fcff_margin: number;
  growth_rate: number; growth_basis: string; historical_revenue_growth: number | null;
  terminal_growth_rate: number; discount_rate: number; fiscal_year: number;
  net_cash: number; liquidity: number; total_debt: number; shares_outstanding: number;
  years: Array<{ period: number; growth_rate: number; fcff: number; present_value: number }>;
  forecast_present_value: number; terminal_value: number; terminal_present_value: number;
  enterprise_value: number; terminal_value_share: number; equity_value: number; value_per_share: number;
  sensitivity: { discount_rates: number[]; terminal_growth_rates: number[]; value_per_share: (number | null)[][] } | null;
}

export type DcfValuation = (DcfAvailable | {
  status: "unavailable"; reason: string; warnings: string[]; history: DcfHistory[]; method: string;
}) & { growth_driver?: GrowthDriver | null };

/** A subgroup's own read on next year's growth, used in place of trailing revenue growth. */
export type GrowthDriver = {
  status: "available" | "unavailable"; reason: string | null; growth?: number;
  explanation?: string; warnings?: string[];
} & ({
  basis: "backlog"; conversion?: number; book_to_bill?: number; backlog?: number; backlog_to_revenue?: number;
  history: Array<{ fiscal_year: number; revenue: number; opening_backlog: number; closing_backlog: number;
    conversion: number; book_to_bill: number }>;
} | {
  basis: "installed_base"; platform?: string; metric?: "procedures" | "installed_base";
  rows: Array<{ platform: string; metric: "procedures" | "installed_base"; current: number; prior: number;
    fiscal_year: number | null; quote: string }>;
});

export interface CatalystRef {
  drug_program: string; event_type: string; expected_date: string; trial_phase: string | null;
  source: string; source_url: string | null; external_id: string | null;
}

/** The equity raise a cash-burning drug developer needs, and value per share after it. */
export interface Financing {
  status: "available" | "not_needed" | "unavailable"; reason: string | null;
  policy: { target_runway_quarters: number; quarters_after_catalyst: number; raise_discount: number };
  runway_quarters?: number; target_quarters?: number; quarters_to_catalyst?: number | null;
  next_catalyst?: CatalystRef | null; raise_amount?: number; raise_price?: number;
  new_shares?: number; dilution?: number; value_per_share?: number; value_per_share_before?: number;
  burn_note?: string;
}

/** The lead programme's next readout as a success and a failure value per share. */
export interface CatalystTree {
  programme: string; indication: string | null; phase: string; next_phase: string;
  pass_probability: number; peak_sales_basis: "disclosed_population" | "company_median_product";
  rnpv: number; success_rnpv: number; catalyst: CatalystRef | null;
  value_per_share: number; success_value_per_share: number; failure_value_per_share: number; note: string;
}

type MetricSources = Record<string, { value: number | null; source: string; concept: string | null;
  fiscal_year: number; period_end: string; accession_number: string | null }>;

export interface MedicalLossRatio { fiscal_year: number; premiums: number; medical_costs: number; ratio: number }

/** Managed care: book equity plus earnings above the cost of equity. */
export interface ResidualIncomeAvailable {
  status: "available"; reason: null; warnings: string[]; method: string;
  history: Array<{ fiscal_year: number; net_income: number; opening_equity: number;
    closing_equity: number; roe: number; sources: MetricSources }>;
  medical_loss_ratio: MedicalLossRatio[];
  fiscal_year: number; book_value: number; normalized_roe: number; latest_roe: number;
  cost_of_equity: number; cost_of_equity_basis: "capm" | "override"; growth_rate: number;
  implied_payout: number; shares_outstanding: number; earnings_per_share: number;
  implied_pe: number | null; income_basis: string;
  excess_return_value: number; equity_value: number; value_per_share: number;
  justified_price_to_book: number;
  sensitivity: { discount_rates: number[]; terminal_growth_rates: number[]; value_per_share: (number | null)[][] } | null;
}

export type ResidualIncomeValuation = ResidualIncomeAvailable | {
  status: "unavailable"; reason: string; warnings: string[]; method: string;
  history: ResidualIncomeAvailable["history"]; medical_loss_ratio: MedicalLossRatio[];
};

/** Revenue the drug models do not cover, valued at the company's own products' multiple. */
export interface ComparablesValue {
  revenue: number; multiple: number; value: number; basis: string;
  comparables: Array<{ name: string; multiple: number }>;
}

/** The industry subgroup a company is placed in, and the valuation method it routes to. */
export interface ValuationClassification {
  subgroup: "clinical_biotech" | "commercial_biotech" | "pharma" | "medtech" | "life_science_tools" | "healthcare_services" | "managed_care" | "contract_research" | null;
  label: string;
  family: "drug" | "medtech" | "tools" | "services" | "insurance" | null;
  method: "drug_rnpv" | "dcf" | "residual_income";
  terminal_value: boolean;
  method_rationale: string;
  basis: "economics" | "industry" | "override" | "default";
  reason: string;
}

export interface ValuationResponse {
  comparables_value?: ComparablesValue | null;
  valuation_method: "drug_rnpv" | "dcf" | "residual_income" | "unavailable";
  classification?: ValuationClassification;
  dcf: DcfValuation | null;
  residual_income?: ResidualIncomeValuation | null;
  financing?: Financing | null;
  catalyst_tree?: CatalystTree | null;
  price_to_value: number | null;
  coverage: {
    status: "covered" | "pre_revenue" | "pre_commercial" | "gap_filled" | "incomplete" | "inconsistent" | "unknown";
    company_value_allowed: boolean;
    fiscal_year: number | null;
    reported_revenue: number | null;
    modeled_revenue: number;
    unmodeled_revenue: number | null;
    revenue_fraction: number | null;
    minimum_revenue_fraction: number;
    minimum_drug_fraction?: number;
    gap_fill?: ComparablesValue | null;
    omitted: Array<{ name: string; reason: string }>;
    note: string;
  };
  discount_rate_mode: "automatic" | "manual";
  /** The rates the backend accepts; the rate input enforces the same range. */
  discount_rate_bounds: { min: number; max: number };
  wacc: WaccEstimate;
  current_price: number | null;
  price_as_of: string | null;
  price_source: string | null;
  price_to_sotp: number | null;
  company: { id: number; ticker: string; name: string };
  discount_rate: number;
  start_year: number;
  horizon_years: number;
  assets: ValuedAsset[];
  unvalued: ValuedAsset[];
  excluded: string[];
  asset_value: number | null;
  /** Programmes the filing gives no patient population for, on a weaker analog. */
  continuing_value: {
    value: number;
    programmes: Array<{
      name: string;
      phase: string | null;
      probability: number;
      rnpv: number;
      assumed_peak_sales: number;
    }>;
    abandoned?: number;
    analog_peak_sales?: number | null;
    basis?: string;
    haircut?: number;
    note?: string;
  };
  overhead_present_value: number | null;
  overhead_per_year: number | null;
  net_cash: number;
  equity_value: number | null;
  value_per_share: number | null;
  shares_outstanding: number | null;
  note: string | null;
  method: string;
  economics: {
    sources: Record<string, Provenance>;
    gross_margin: number;
    commercial_cost_rate: number;
    tax_rate: number;
    development_cost_per_year: number;
    revenue: number;
    sga: number | null;
    research_development: number;
  };
  sensitivity: {
    discount_rates: number[];
    revenue_multipliers: number[];
    value_per_share: (number | null)[][];
  } | null;
}

/** A drug as stored: what the filing said, plus the user's edits kept separately. */
export interface DrugAsset {
  id: number;
  key: string;
  name: string;
  kind: "marketed" | "pipeline" | "royalty";
  origin: string;
  indication: string | null;
  phase: string | null;
  modality: string | null;
  included: boolean;
  xbrl_member: string | null;
  extracted: Record<string, unknown>;
  overrides: Record<string, number | string>;
}

export interface ProductRevenueLine {
  member: string;
  label: string;
  fiscal_year: number;
  value: number;
  us_value: number | null;
  classification: string;
  reason: string | null;
  geography_basis: string | null;
  accession_number: string | null;
}

export interface DrugsResponse {
  company_id: number;
  ticker: string;
  drugs: DrugAsset[];
  product_revenues: ProductRevenueLine[];
}

export interface DrugSyncResponse {
  company_id: number;
  ticker: string;
  accession_number: string | null;
  skipped: boolean;
  product_lines: number;
  drugs: number;
  unvalued: number;
  warnings: string[];
}

export interface SignalComponent {
  name: string;
  input_value: unknown;
  weight: number;
  contribution: number;
  explanation: string;
  /** Which reference the valuation was read against: peer_median, own_range, manual_upside. */
  basis?: string | null;
}

/** A factor the engine could not compute, and why. A gap is not a neutral reading. */
export interface SkippedComponent {
  name: string;
  reason: string;
}

export interface SignalResponse {
  company: { id: number; ticker: string };
  signal: "long" | "short" | "watchlist";
  score: number;
  confidence: number;
  components: SignalComponent[];
  skipped: SkippedComponent[];
  rationale: string;
  warnings: string[];
  inputs_used: Record<string, unknown>;
  auto_derived: Record<string, string>;
  persisted_run_id: number | null;
  disclaimer: string;
}

export interface SignalRun {
  id: number;
  company_id: number;
  signal: string;
  score: number;
  confidence: number;
  as_of_date: string | null;
  engine_version: string;
  inputs_snapshot: Record<string, unknown> | null;
  rationale: { text: string; components: SignalComponent[]; warnings: string[]; skipped?: SkippedComponent[] } | null;
  created_at: string | null;
}

export interface BacktestResponse {
  company_id: number;
  ticker: string;
  methodology: string;
  signals_total: number;
  evaluated: number;
  directional_agreement_rate: number | null;
  note: string;
  details: Array<{
    signal_run_id: number;
    signal: string;
    as_of_date: string;
    next_resolved_outcome: string;
    resolved_on: string;
    agreement: boolean;
  }>;
}

export interface ClinicalStatus {
  state: "upcoming" | "overdue" | "recent" | "none";
  label: string;
  catalyst_id: number | null;
}

export interface WatchlistRow {
  id: number;
  ticker: string;
  name: string;
  source: string;
  is_example: boolean;
  watched: boolean;
  price: number | null;
  change_pct: number | null;
  change_7d: number | null;
  series: number[];
  clinical_status: ClinicalStatus;
  signal: string | null;
}

export interface WatchlistResponse {
  count: number;
  /** Cap on watched companies — each needs its own daily price request. */
  limit: number;
  remaining: number;
  as_of: string;
  companies: WatchlistRow[];
  disclaimer: string;
}

export interface BasketMember {
  ticker: string;
  name: string | null;
  company_id: number | null;
  watched: boolean;
  /** False when the basket names a company the account no longer holds. */
  available: boolean;
}

/** A named group whose name is an anagram of its members' initials — MANGO, FAANG. */
export interface Basket {
  id: number;
  name: string;
  members: BasketMember[];
  size: number;
  /** Every member is currently watched, i.e. this basket is the live watchlist. */
  active: boolean;
}

export interface BasketsResponse {
  count: number;
  limit: number;
  baskets: Basket[];
}

export interface NewsSentiment {
  label: string;
  score: number;
  method: string;
}

export interface NewsArticle {
  id: number;
  external_id: string;
  headline: string;
  summary: string | null;
  source: string | null;
  url: string | null;
  published_at: string | null;
  related: string | null;
  sentiment: NewsSentiment;
  impact: string;
  tags: string[];
  provider: string;
  clinical_relevance: number;
  is_clinical: boolean;
}

export interface CatalystMatrixRow {
  asset: string;
  indication: string | null;
  news_volume: number;
  sentiment_score: number;
  confidence: string;
  trial_count: number;
  match_terms: string[];
}

export interface TrendingTopic {
  topic: string;
  count: number;
}

export interface SectorSentiment {
  sector: string;
  avg_score: number;
  count: number;
}

export interface NewsMarker {
  date: string;
  label: string;
  kind: string;
  sentiment: string | null;
  relevance: number | null;
}

export interface NewsView {
  company: { id: number; ticker: string; name: string; sector: string | null };
  as_of: string;
  summary: { total: number; bullish: number; bearish: number; neutral: number; clinical: number };
  articles: NewsArticle[];
  catalyst_matrix: CatalystMatrixRow[];
  trending_topics: TrendingTopic[];
  sector_sentiment: SectorSentiment[];
  price_series: Array<{ date: string; close: number }>;
  markers: NewsMarker[];
  disclaimer: string;
}

export interface NewsIngestResponse extends NewsView {
  company_id: number;
  ticker: string;
  ingestion: {
    provider: string;
    fetched: number;
    added: number;
    skipped: number;
    was_cached: boolean;
    warnings: string[];
  };
}

export interface Meta {
  sources?: Record<string, { provider: string; state: "configured" | "needs_setup" | "sample" | "manual" | "unknown"; missing_setting: string | null }>;
  provider: string;
  market_provider: string;
  catalyst_provider: string;
  analyst_provider: string;
  news_provider: string;
  disclaimer: string;
  available_mock_tickers: string[];
  /** What a backtest is compared against, in order; the first is the headline benchmark. */
  comparison_benchmarks?: Array<{ symbol: string; role: string }>;
  cache_ttl_company_facts_s: number;
}

export interface InvestmentBacktest {
  benchmarks: Array<{ symbol: string; final_value: number; profit_loss: number;
    total_return: number; annualized_return: number | null; max_drawdown: number; excess_return: number }>;

  ticker: string; benchmark: string; source: string; currency: string; adjustment: string;
  requested_start: string; requested_end: string; entry_date: string; exit_date: string;
  investment: number; final_value: number; profit_loss: number; total_return: number;
  benchmark_return: number; benchmark_final_value: number; excess_return: number;
  annualized_return: number | null; max_drawdown: number; trading_sessions: number;
  entry_close: number; exit_close: number;
  curve: Array<{ date: string; close: number; value: number; benchmark_value: number;
    return_pct: number; drawdown: number; outlook: string;
    comparisons: Record<string, { value: number; return_pct: number; drawdown: number }> }>;
  entry_outlook: HistoricalOutlook; exit_outlook: HistoricalOutlook;
  warnings: string[]; methodology: string; outlook_methodology: string;
  retrieval: Array<{ symbol: string; cached: boolean; fetched_at: string }>;
  /** Present only when the request set explain: true. */
  explanation?: BacktestExplanation;
}

/** Retrospective Plutus commentary on a finished simulation — never a forecast. */
export type BacktestExplanation =
  | { status: "needs_setup" | "error"; message: string }
  | {
      status: "ready"; model: string; generated_at: string; cached: boolean;
      summary: string;
      observations: Array<{ text: string; evidence_ids: string[] }>;
      cautions: Array<{ text: string; evidence_ids: string[] }>;
      tensions: Array<{ text: string; evidence_ids: string[] }>;
      /**
       * Events explaining the detected inflection points. `sourced` entries cite a
       * supplied news record; unsourced ones are model recollection and must always be
       * rendered as unverified. `confidence` grades the causal link, not the event.
       */
      context: Array<{
        text: string; approximate_date: string; confidence: "high" | "medium" | "low";
        evidence_ids: string[]; sourced: boolean;
      }>;
      limitations: string[];
      evidence: Array<{ id: string; label: string; data: unknown }>;
    };
export interface HistoricalOutlook {
  as_of: string | null; label: string; sma20: number | null; sma60: number | null;
  trailing_return: number | null;
}

export type ResearchResponse = { status: "needs_setup"; message: string } | {
  status: "ready"; ticker: string; model: string; generated_at: string; cached: boolean;
  summary: string; outlook: "positive" | "mixed" | "negative" | "insufficient_data";
  drivers: Array<{ text: string; evidence_ids: string[] }>;
  risks: Array<{ text: string; evidence_ids: string[] }>;
  /** Where the deterministic valuation/signal outputs conflict with the other evidence. */
  tensions: Array<{ text: string; evidence_ids: string[] }>;
  limitations: string[];
  evidence: Array<{ id: string; label: string; data: unknown }>;
};

export interface ClinicalMLTrial {
  nct_id: string;
  title: string | null;
  interventions: string[];
  conditions: string[];
  phase: string;
  next_phase: string | null;
  registry_status: string | null;
  source_url: string;
  snapshot_at: string;
  status: "research_estimate" | "insufficient_evidence";
  probability: number | null;
  evidence_reliability: "moderate" | "limited" | null;
  text_vocabulary_coverage: number;
  reasons: string[];
  drivers: { feature: string; log_odds_contribution: number }[];
}

export interface ClinicalMLView {
  ticker: string;
  target: string;
  model_status: "not_configured" | "research_candidate" | "evaluation_failed";
  model_error: string | null;
  model_id: string | null;
  retrieved_at: string | null;
  truncated: boolean;
  ingestion_enabled: boolean;
  trials: ClinicalMLTrial[];
  limitations: string[];
  evaluation: null | {
    model: { n: number; brier: number; roc_auc: number | null };
    phase_baseline: { brier: number };
  };
}

export interface IncomeFlowItem {
  id: string;
  label: string;
  value: number;
  basis: string;
  detail: string;
  evidence: { concept: string | null; source: string; accession_number: string | null; period_end: string }[];
}
export interface IncomeFlowPeriod {
  status: "available";
  fiscal_year: number;
  period_start: string;
  period_end: string;
  currency: string;
  mode: "sankey" | "bridge";
  stages: IncomeFlowItem[];
  transitions: { source: string; target: string; adjustments: IncomeFlowItem[] }[];
  net_margin: number | null;
  net_income_basis: string;
  warnings: string[];
}
export type IncomeFlowYear = IncomeFlowPeriod | { status: "unavailable"; fiscal_year: number; reason: string };
export interface IncomeFlowResponse { ticker: string; periods: IncomeFlowYear[] }
