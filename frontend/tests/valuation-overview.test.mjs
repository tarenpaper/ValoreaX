import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const require = createRequire(import.meta.url);
function loadModule(path, imports = {}) {
  const source = fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const exports = {};
  new Function('require', 'exports', compiled)(id => imports[id] ?? require(id), exports);
  return exports;
}
const format = loadModule('../src/format.ts');
const ProgrammeEstimate = loadModule('../src/components/ProgrammeEstimate.tsx', { '../format': format });
const clinical = loadModule('../src/features/valuation/ClinicalOutcomes.tsx', { '../../format': format, '../../components/ProgrammeEstimate': ProgrammeEstimate });
const Overview = loadModule('../src/features/valuation/ValuationOverview.tsx', { '../../format': format, './ClinicalOutcomes': clinical }).default;
const dcfComponents = loadModule('../src/features/valuation/DcfDetails.tsx', { '../../format': format });
const ui = loadModule('../src/components/ui.tsx');
const FinancialTable = loadModule('../src/components/FinancialTable.tsx', { '../format': format, './ui': ui }).default;
const baseline = {
  asset_value: 500_000_000, overhead_present_value: 100_000_000, net_cash: 200_000_000,
  equity_value: 600_000_000, value_per_share: 60, current_price: 75,
  price_to_sotp: 1.25, shares_outstanding: 10_000_000, price_as_of: '2026-10-02',
  price_source: 'twelve_data', discount_rate: 0.1, continuing_value: { value: 0 },
};
const render = changes => renderToStaticMarkup(createElement(Overview, { result: { ...baseline, ...changes }, busy: false }));

test('separates observed price from modeled value and preserves the price multiple', () => {
  const html = render({});
  for (const expected of ['$60.00', '$75.00', '1.25×', '2026-10-02', 'Price is above', '>$600M</span>', 'title="$600,000,000"', '10,000,000']) assert.ok(html.includes(expected));
});

test('missing company valuation is unavailable rather than a zero-dollar estimate', () => {
  const html = render({ asset_value: null, equity_value: null, value_per_share: null, price_to_sotp: null });
  assert.ok(html.includes('Insufficient drug inputs'));
  assert.ok(html.includes('N/A'));
  assert.ok(!html.includes('$0.00'));
  assert.ok(!html.includes('Price is above'));
});

test('a coverage gap filled on comparables shows its own line in the equity bridge', () => {
  const gap = { revenue: 645_000_000, multiple: 4.2, value: 2_709_000_000, basis: 'own_marketed_median',
    comparables: [{ name: 'Main', multiple: 4.2 }] };
  const html = render({ comparables_value: gap, coverage: {
    status: 'gap_filled', company_value_allowed: true, fiscal_year: 2025,
    reported_revenue: 12_000_000_000, modeled_revenue: 11_355_000_000, unmodeled_revenue: 645_000_000,
    revenue_fraction: 0.946, minimum_revenue_fraction: 0.95, minimum_drug_fraction: 0.5,
    gap_fill: gap, omitted: [], note: 'The remaining 5.4% is valued at 4.20× sales.',
  } });
  for (const text of ['Revenue valued on comparables', '$645M of sales at 4.20×', 'median of 1 own product',
    '$2.71B', 'gap filled on comparables', 'Valued on comparables', 'Total equity value', '$60.00'])
    assert.ok(html.includes(text), text);
  for (const text of ['Company valuation unavailable', 'Incomplete business coverage'])
    assert.ok(!html.includes(text), text);
});

test('incomplete business coverage explains missing value without a misleading equity bridge', () => {
  const html = render({ asset_value: 509_000_000, equity_value: null, value_per_share: null,
    price_to_sotp: null, overhead_present_value: null, coverage: {
      status: 'incomplete', company_value_allowed: false, fiscal_year: 2025,
      reported_revenue: 44_328_000_000, modeled_revenue: 297_000_000,
      unmodeled_revenue: 44_031_000_000, revenue_fraction: 297 / 44328,
      minimum_revenue_fraction: 0.95, omitted: [],
      note: 'The drug model does not cover the remaining businesses.',
    } });
  for (const text of ['Company valuation unavailable', 'Incomplete business coverage',
    'FY2025', '$44.33B', '$297M', '0.7%', '95%', 'Included drug value', '$509M',
    'Missing business value is unknown, not zero']) assert.ok(html.includes(text), text);
  for (const text of ['Total equity value', 'How the total is built', '−$100M',
    'Divided by', 'Price is above', '$0.00']) assert.ok(!html.includes(text), text);
});

const dcf = {
  status: 'available', fiscal_year: 2025, forecast_years: 5, base_fcff: 100_000_000,
  normalized_fcff_margin: .2, growth_rate: .05, terminal_growth_rate: .02, discount_rate: .1,
  forecast_present_value: 500_000_000, terminal_present_value: 800_000_000,
  enterprise_value: 1_300_000_000, terminal_value_share: 8 / 13,
  history: [], warnings: ['Growth is an assumption.'],
  years: Array.from({length: 5}, (_, i) => ({ period: i + 1, growth_rate: .05 - i * .0075,
    fcff: 100_000_000 + i * 5_000_000, present_value: 95_000_000 - i * 5_000_000 })),
  sensitivity: { discount_rates: [.02, .1], terminal_growth_rates: [.02, .03],
    value_per_share: [[null, null], [150, 160]] },
};

test('DCF replaces the equity bridge without adding partial drug value or overhead', () => {
  const html = render({ valuation_method: 'dcf', dcf, asset_value: 999_000_000,
    overhead_present_value: null, continuing_value: { value: 888_000_000, note: 'Drug analog' },
    equity_value: 1_500_000_000, value_per_share: 150, price_to_sotp: null, price_to_value: .5,
    coverage: { company_value_allowed: false } });
  for (const text of ['DCF value per share', 'Price to DCF', '0.50×', 'Five-year cash flows',
    'Terminal value', '$800M', 'Total equity value']) assert.ok(html.includes(text), text);
  for (const text of ['Corporate overhead', 'Drug analog', '$999M', '$888M',
    'Company valuation unavailable', 'Price to SOTP']) assert.ok(!html.includes(text), text);
});

test('DCF projection, assumptions and sensitivity expose the forecast and invalid scenarios', () => {
  const chart = renderToStaticMarkup(createElement(dcfComponents.default, { dcf }));
  for (const text of ['Year 1', 'Year 5', 'FY2025', 'Terminal value contributes',
    'Reported cash flows and adjustments', 'Growth is an assumption.']) assert.ok(chart.includes(text), text);
  const grid = renderToStaticMarkup(createElement(dcfComponents.DcfSensitivity, { dcf }));
  for (const text of ['WACC', 'terminal growth', '$150.00', '—']) assert.ok(grid.includes(text), text);
  const inputs = renderToStaticMarkup(createElement(dcfComponents.DcfAssumptionForm, {
    dcf, assumptions: {}, busy: false, onApply: async () => {},
  }));
  for (const text of ['DCF initial growth', 'DCF terminal growth', 'Apply assumptions',
    'Reset to defaults', 'value="2"']) assert.ok(inputs.includes(text), text);
});

test('net debt is shown as a deduction and analog-based pipeline value is labeled', () => {
  const html = render({ net_cash: -50_000_000, continuing_value: { value: 25_000_000, note: 'Industry analog estimate' } });
  for (const expected of ['Net debt', '−$50M', '−$100M', '+$25M', 'Based on an industry analog', 'Industry analog estimate']) assert.ok(html.includes(expected));
});

test('missing shares and sample prices remain explicit', () => {
  const html = render({ shares_outstanding: null, value_per_share: null, price_to_sotp: null, price_source: 'mock' });
  assert.ok(html.includes('Shares outstanding are needed'));
  assert.ok(html.includes('Sample data'));
  assert.ok(!html.includes('Divided by'));
});

test('financial tables show compact aligned amounts with the exact figure on hover', () => {
  const metrics = [['cash', 1500000000, 'USD'], ['shares_outstanding', 943357420, 'shares'], ['total_debt', -24000000, 'USD'],
    ['capex', 512000, 'USD']].map(([concept, value, unit]) => ({
    concept, value, unit, fiscal_year: 2025, source: 'sec_edgar', quality: { status: 'reported' }, provenance: {},
  }));
  const html = renderToStaticMarkup(createElement(FinancialTable, { metrics }));
  // Fixed two decimals so a right-aligned column lines up.
  for (const text of ['>$1.50B<', '>943.36M<', '>-$24.00M<', '>$512,000<']) assert.ok(html.includes(text), text);
  for (const text of ['title="$1,500,000,000"', 'title="943,357,420 sh"']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('>$1,500,000,000<'));
});

class FakeApiError extends Error {}
const errorMessage = error => (error instanceof Error ? error.message : String(error));
const syncWith = syncDrugs => loadModule('../src/features/valuation/valuationSync.ts',
  { '../../api/client': { api: { syncDrugs }, errorMessage } }).syncForValuation;

test('a failed drug sync is reported instead of blocking the valuation', async () => {
  assert.deepEqual(await syncWith(async () => ({ warnings: ['Pipeline unavailable'] }))('LLY'),
    { warnings: ['Pipeline unavailable'], problem: null });
  for (const failure of [new FakeApiError('The request timed out.'), new TypeError('Failed to fetch')]) {
    const result = await syncWith(async () => { throw failure; })('LLY');
    assert.deepEqual(result, { warnings: [], problem: failure.message });
  }
});

test('a raise the runway needs is shown with the value before it', () => {
  const html = render({ value_per_share: 50, financing: {
    status: 'available', reason: null, policy: { target_runway_quarters: 8, quarters_after_catalyst: 4, raise_discount: 0.15 },
    runway_quarters: 3, target_quarters: 8, next_catalyst: null, raise_amount: 250_000_000,
    raise_price: 63.75, new_shares: 3_900_000, dilution: 0.39, value_per_share: 50, value_per_share_before: 60 } });
  for (const expected of ['Value per share after financing', 'After the next equity raise', '$63.75', '39.0%', '$60.00']) assert.ok(html.includes(expected), expected);
});

test('the lead readout shows failure, today and success values, and admits a missing date', () => {
  const html = render({ catalyst_tree: {
    programme: 'VX-1', indication: 'pain', phase: 'phase_2', next_phase: 'phase_3', pass_probability: 0.288,
    peak_sales_basis: 'disclosed_population', rnpv: 1, success_rnpv: 2, catalyst: null,
    value_per_share: 60, success_value_per_share: 80, failure_value_per_share: 45, note: 'n.' } });
  for (const expected of ['VX-1 Phase 2', 'No dated readout', '29%', '$45.00', '$80.00']) assert.ok(html.includes(expected), expected);
});

const tree = {
  programme: 'VX-1', indication: 'pain', phase: 'phase_2', next_phase: 'phase_3', pass_probability: 0.288,
  peak_sales_basis: 'disclosed_population', rnpv: 1, success_rnpv: 2, catalyst: null,
  value_per_share: 60, success_value_per_share: 80, failure_value_per_share: 45, note: 'n.' };
const estimate = {
  programme: 'VX-1', indication: 'pain', phase: 'phase_2', next_phase: 'phase_3', status: 'available', reason: null,
  benchmark_pass_probability: 0.288, model_probability: 0.67, reference_probability: 0.17, odds_factor: 2,
  capped: true, max_odds_factor: 2, pass_probability: 0.447, basis: 'indication_trials',
  trials: [{ nct_id: 'NCT00000001', source_url: null, probability: 0.67, conditions: ['Pain'], registry_status: 'COMPLETED',
    indication_match: true, reasons: [], used: true }],
  weighted_value_per_share: 55.08, model_weighted_value_per_share: 51.71 };

test('the lead readout sets the model estimate beside the published rate without changing today’s value', () => {
  const html = render({ catalyst_tree: { ...tree, model: estimate } });
  for (const expected of ['Clinical model · experimental', '29%', '45%', 'raises the published odds 2.0×',
    'the most it is allowed to (2×)', '$55.08', '$51.71', 'still uses the published rate', '$60.00'])
    assert.ok(html.includes(expected), expected);
});

test('an unavailable model estimate says why and gives no weighted value', () => {
  const html = render({ catalyst_tree: { ...tree, model: { ...estimate, status: 'unavailable', pass_probability: null,
    model_probability: null, reference_probability: null, odds_factor: null, basis: null,
    reason: 'This drug already has a later-phase trial in this indication (NCT00000002).',
    model_weighted_value_per_share: null } } });
  assert.ok(html.includes('already has a later-phase trial'));
  assert.ok(!html.includes('Weighted by the chance'));
});
