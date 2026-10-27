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
const layout = loadModule('../src/components/incomeFlowLayout.ts');
const components = loadModule('../src/components/IncomeFlowPanel.tsx', {
  '../format': loadModule('../src/format.ts'), './ui': loadModule('../src/components/ui.tsx'),
  './incomeFlowLayout': layout, '../api/client': { api: {} }, './segmented': loadModule('../src/components/segmented.tsx'),
});
const item = (id, label, value) => ({ id, label, value, basis: 'reported', detail: 'Annual SEC filing.',
  evidence: [{ concept: id, source: 'sec_edgar', accession_number: 'test-2025', period_end: '2025-12-31' }] });
function period({ taxBenefit = false, loss = false, zero = false } = {}) {
  const stages = [item('revenue', 'Revenue', 1e9), item('gross_profit', 'Gross profit', 6e8),
    item('operating_income', loss ? 'Operating loss' : 'Operating income', loss ? -1e8 : 3e8),
    item('pretax_income', loss ? 'Pretax loss' : 'Pretax income', loss ? -1.2e8 : 3.5e8),
    item('net_income', loss ? 'Net loss' : 'Net income', loss ? -1.5e8 : taxBenefit ? 4.1e8 : 2.9e8)];
  const adjustments = [
    [item('cogs', 'Cost of revenue', 4e8)],
    [item('rd', 'Research & development', 1e8), item('sga', 'Selling, general & admin', 1.5e8), item('other_op', 'Other operating costs, net', loss ? 4.5e8 : .5e8)],
    [item('interest', 'Interest expense', 3e7), item('other_income', 'Other non-operating costs / income, net', loss ? -1e7 : -8e7)],
    [item('tax', taxBenefit ? 'Income tax benefit' : 'Income tax', loss ? 3e7 : taxBenefit ? -6e7 : 6e7)],
  ];
  if (zero) { stages.forEach(s => s.value = 0); adjustments.flat().forEach(a => a.value = 0); }
  return { status: 'available', fiscal_year: 2025, period_start: '2025-01-01', period_end: '2025-12-31',
    currency: 'USD', mode: loss ? 'bridge' : 'sankey', net_margin: zero ? null : stages[4].value / stages[0].value,
    net_income_basis: 'Net income attributable to the parent company.', warnings: [], stages,
    transitions: stages.slice(0, -1).map((s, i) => ({ source: s.id, target: stages[i + 1].id, adjustments: adjustments[i] })),
  };
}

for (const options of [{}, {taxBenefit: true}, {loss: true}, {zero: true}]) {
  test(`the waterfall chains each line from the one before and stays on its track: ${JSON.stringify(options)}`, () => {
    const p = period(options);
    const { rows, zero, hasLoss } = layout.incomeWaterfall(p);
    assert.equal(rows[0].item.id, 'revenue');
    assert.equal(rows.at(-1).item.id, 'net_income');
    assert.equal(rows.at(-1).end, p.stages.at(-1).value);
    rows.forEach((row, i) => {
      assert.ok(row.left >= -1e-9 && row.left + row.width <= 100 + 1e-9, `${row.item.id} stays on the track`);
      assert.ok(row.width > 0, `${row.item.id} has a visible bar`);
      if (row.kind !== 'subtotal') {
        // An adjustment starts exactly where the running total stood, and its connector says so.
        assert.equal(row.start, rows[i - 1].end);
        assert.ok(Math.abs(row.carryIn - rows[i - 1].carryOut) < 1e-9, `${row.item.id} connects`);
        assert.equal(row.kind, row.item.value >= 0 ? 'cost' : 'income');
      }
    });
    assert.equal(hasLoss, !!options.loss);
    if (options.loss) {
      assert.ok(zero > 0 && zero < 100);
      assert.ok(rows.filter(r => r.loss).every(r => r.left < zero), 'losses sit left of zero');
    } else assert.equal(zero, 0);
  });
}

test('the breakdown keeps every individual adjustment', () => {
  const p = period();
  const html = renderToStaticMarkup(createElement(components.IncomeBreakdown, { period: p }));
  for (const text of ['Interest expense', '-$30,000,000', '+$80,000,000', 'test-2025']) assert.ok(html.includes(text), text);
});

test('the default view is one selectable waterfall with year choice, margin and net income selected', () => {
  const html = renderToStaticMarkup(createElement(components.IncomeFlowContent, { data: { ticker: 'TEST', periods: [period(), {...period(), fiscal_year: 2024}] } }));
  for (const text of ['From revenue to net income', 'FY 2025', 'FY 2024', 'income-waterfall', 'top to bottom', 'Revenue: $1,000,000,000',
    'Cost of revenue: subtracts $400,000,000', '$1B', '−$400M', '29.0%', 'aria-live="polite"', 'arrow keys']) assert.ok(html.includes(text), text);
  // Exactly one line is selected, and it is net income until the reader picks another.
  assert.equal(html.match(/aria-pressed="true"/g).length, 2); // the Flow toggle and the selected line
  assert.ok(html.includes('aria-pressed="true" aria-label="Net income: $290,000,000"'));
  assert.ok(html.indexOf('Revenue') < html.indexOf('Gross profit') && html.indexOf('Pretax income') < html.indexOf('Net income:'));
});

test('a loss-making year uses the same waterfall, with a zero line and a loss key', () => {
  const p = period({loss: true});
  const rows = layout.incomeBridgeRows(p);
  assert.equal(rows.at(-1).end, -1.5e8);
  const html = renderToStaticMarkup(createElement(components.IncomeFlowContent, {data: {ticker: 'LOSS', periods: [p]}}));
  for (const text of ['income-waterfall', 'income-waterfall-zero', '>Loss<', 'Net loss', '-$150M', '-15.0%', 'is-loss', 'losses extend left of the zero line']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('<svg'));
});

test('missing data has an honest empty state and never draws a zero-dollar company', () => {
  const html = renderToStaticMarkup(createElement(components.IncomeFlowContent, {data: {ticker: 'MISS', periods: [{status: 'unavailable', fiscal_year: 2025, reason: 'Reported net income is unavailable.'}]}}));
  assert.ok(html.includes('Reported net income is unavailable.'));
  assert.ok(!html.includes('income-waterfall'));
  assert.ok(!html.includes('$0'));
});
