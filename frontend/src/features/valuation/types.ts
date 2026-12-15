/** Valuation API shapes: drug models, the per-drug rNPV, DCF, residual income and WACC. */
import type { ClinicalMLProgramme } from "../../types";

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
  programme: string; aliases?: string[]; indication: string | null; phase: string; next_phase: string;
  pass_probability: number; peak_sales_basis: "disclosed_population" | "company_median_product";
  rnpv: number; success_rnpv: number; catalyst: CatalystRef | null;
  value_per_share: number; success_value_per_share: number; failure_value_per_share: number; note: string;
  /** The clinical model's view of this programme, shown beside the published rate. */
  model?: ClinicalMLProgramme & {
    weighted_value_per_share: number; model_weighted_value_per_share: number | null;
  };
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

/**
 * The headline method and the model it names. A method is only named when its model is
 * available, so narrowing on `valuation_method` is enough to read that model's figures.
 */
type ValuationHeadline =
  | { valuation_method: "dcf"; dcf: Extract<DcfValuation, { status: "available" }>;
      residual_income?: ResidualIncomeValuation | null }
  | { valuation_method: "residual_income"; residual_income: ResidualIncomeAvailable; dcf: DcfValuation | null }
  | { valuation_method: "drug_rnpv" | "unavailable"; dcf: DcfValuation | null;
      residual_income?: ResidualIncomeValuation | null };

export type ValuationResponse = ValuationFields & ValuationHeadline;

interface ValuationFields {
  comparables_value?: ComparablesValue | null;
  classification?: ValuationClassification;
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
