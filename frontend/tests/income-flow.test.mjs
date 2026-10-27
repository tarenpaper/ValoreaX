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

for (const options of [{}, {taxBenefit: true}, {loss: true}]) {
  test(`every Sankey node balances, and losses enter as red flows: ${JSON.stringify(options)}`, () => {
    const graph = layout.incomeSankey(period(options));
    const inflow = new Map(), outflow = new Map();
    for (const link of graph.links) {
      assert.ok(link.value > 0);
      outflow.set(link.source, (outflow.get(link.source) ?? 0) + link.value);
      inflow.set(link.target, (inflow.get(link.target) ?? 0) + link.value);
    }
    for (const node of graph.nodes) {
      const into = inflow.get(node.id) ?? 0, out = outflow.get(node.id) ?? 0;
      // A pass-through node keeps every dollar; an end node's flows add up to its own value.
      if (into && out) assert.ok(Math.abs(into - out) < 1, `${node.id} passes through`);
      assert.ok(Math.abs(Math.max(into, out) - node.value) < 1, `${node.id} matches its value`);
    }
    assert.equal(graph.nodes[0].id, 'stage:revenue');
    assert.equal(graph.nodes.some(node => node.kind === 'loss'), !!options.loss);
    const net = graph.nodes.find(node => node.item.id === 'net_income');
    assert.equal(net.kind, options.loss ? 'loss' : 'stage');
    const placed = layout.layoutSankey(graph, 720, 420);
    for (const node of placed.nodes) assert.ok(node.y >= 0 && node.y + node.height <= 420 + 1e-6, `${node.id} fits`);
    for (const link of placed.links) assert.ok(!/NaN|Infinity/.test(link.path));
  });
}

test('a loss that turns back into a profit still balances, ending at net income', () => {
  const p = period({loss: true});
  p.stages[4].value = 5e7;
  p.transitions[3].adjustments = [item('tax', 'Income tax benefit', -1.7e8)];
  const graph = layout.incomeSankey(p);
  assert.ok(!graph.nodes.some(node => node.kind === 'loss'));
  assert.equal(graph.nodes.find(node => node.item.id === 'net_income').kind, 'stage');
  const into = graph.links.filter(l => l.target === 'stage:net_income').reduce((sum, l) => sum + l.value, 0);
  assert.ok(Math.abs(into - 5e7) < 1);
});

test('the default view is a selectable Sankey, with Waterfall and Breakdown alongside', () => {
  const html = renderToStaticMarkup(createElement(components.IncomeFlowContent, { data: { ticker: 'TEST', periods: [period(), {...period(), fiscal_year: 2024}] } }));
  for (const text of ['From revenue to net income', 'FY 2025', 'FY 2024', 'income-sankey', '>Sankey<', '>Waterfall<', '>Breakdown<',
    'Revenue: $1,000,000,000', 'Cost of revenue: costs $400,000,000', '$1B', '29.0%', 'aria-live="polite"', 'arrow keys']) assert.ok(html.includes(text), text);
  // One node is selected, net income, besides the pressed view toggle.
  assert.equal(html.match(/aria-pressed="true"/g).length, 2);
  assert.ok(html.includes('aria-pressed="true" class="income-sankey-node is-stage" aria-label="Net income: $290,000,000"'));
});

test('a loss-making year draws its losses as red Sankey flows with a loss key', () => {
  const p = period({loss: true});
  assert.equal(layout.incomeBridgeRows(p).at(-1).end, -1.5e8);
  const html = renderToStaticMarkup(createElement(components.IncomeFlowContent, {data: {ticker: 'LOSS', periods: [p]}}));
  for (const text of ['income-sankey', 'is-loss', '>Loss<', 'Net loss: a loss of $150,000,000', '−$150M', '-15.0%', 'net loss enters in red']) assert.ok(html.includes(text), text);
});

test('missing data has an honest empty state and never draws a zero-dollar company', () => {
  const html = renderToStaticMarkup(createElement(components.IncomeFlowContent, {data: {ticker: 'MISS', periods: [{status: 'unavailable', fiscal_year: 2025, reason: 'Reported net income is unavailable.'}]}}));
  assert.ok(html.includes('Reported net income is unavailable.'));
  assert.ok(!html.includes('income-waterfall'));
  assert.ok(!html.includes('$0'));
});
