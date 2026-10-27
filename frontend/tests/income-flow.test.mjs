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

for (const options of [{}, {taxBenefit: true}, {zero: true}]) {
  test(`vertical flow conserves value, reads top to bottom and stays in its columns: ${JSON.stringify(options)}`, () => {
    for (const width of [343, 545, 788]) {
      const graph = layout.verticalIncomeFlowLayout(period(options), width);
      const rows = graph.rows;
      // Revenue first, net income last, every row strictly below the one before.
      assert.equal(rows[0].id, 'revenue');
      assert.equal(rows.at(-1).id, 'net_income');
      rows.slice(1).forEach((row, i) => assert.ok(row.top >= rows[i].top + rows[i].rowHeight - 1e-6, row.id));
      for (const row of rows) {
        assert.ok(Number.isFinite(row.barLength) && row.barLength >= 2);
        // Marks live in the flow column, never under the text column.
        assert.ok(row.barX >= graph.text + 20 - 1e-6 && row.barX + row.barLength <= width + 1e-6, `${row.id} @ ${width}`);
        assert.ok(Math.abs(row.barLength - Math.max(2, row.value * graph.scale)) < 1e-6);
        const incoming = graph.links.filter(l => l.target === row.id);
        const outgoing = graph.links.filter(l => l.source === row.id);
        if (incoming.length && row.value) assert.ok(Math.abs(incoming.reduce((s, l) => s + l.value, 0) - row.value) < 1, `in ${row.id}`);
        if (outgoing.length && row.value) assert.ok(Math.abs(outgoing.reduce((s, l) => s + l.value, 0) - row.value) < 1, `out ${row.id}`);
      }
      for (const link of graph.links) {
        assert.ok(link.value > 0 && !/NaN|Infinity/.test(link.path));
        const xs = [...link.path.matchAll(/[ML] ([\d.]+) /g)].map(m => Number(m[1]));
        assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - link.value * graph.scale) < 1e-6);
      }
      if (options.taxBenefit) assert.ok(rows.some(r => r.role === 'income' && r.label === 'Income tax benefit'));
    }
  });
}

test('offsetting non-operating income is netted only in the graph', () => {
  const p = period();
  const graph = layout.verticalIncomeFlowLayout(p, 545);
  assert.equal(graph.rows.find(n => n.label === 'Net other income').value, 5e7);
  assert.equal(p.transitions[2].adjustments[0].value, 3e7);
  const html = renderToStaticMarkup(createElement(components.IncomeBreakdown, { period: p }));
  for (const text of ['Interest expense', '-$30,000,000', '+$80,000,000', 'test-2025']) assert.ok(html.includes(text), text);
});

test('the default view includes year selection, keyboard controls, margins and compact dollars', () => {
  const html = renderToStaticMarkup(createElement(components.IncomeFlowContent, { data: { ticker: 'TEST', periods: [period(), {...period(), fiscal_year: 2024}] } }));
  for (const text of ['From revenue to net income', 'FY 2025', 'FY 2024', 'aria-pressed="true"', 'Revenue: $1,000,000,000', '$1B', '29.0%', 'tabindex="0"', 'Select for details', 'aria-live="polite"', 'income-flow-ledger', 'top to bottom']) assert.ok(html.includes(text), text);
});

test('loss-making periods use a signed bridge that reconciles to net loss', () => {
  const p = period({loss: true});
  const rows = layout.incomeBridgeRows(p);
  assert.equal(rows.at(-1).end, -1.5e8);
  rows.forEach((r, i) => { if (!r.subtotal) assert.equal(r.start, rows[i - 1].end); });
  const html = renderToStaticMarkup(createElement(components.IncomeFlowContent, {data: {ticker: 'LOSS', periods: [p]}}));
  for (const text of ['Loss-making period', 'Net loss', '-$150M', '-15.0%', 'max-h-[480px]']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('Ribbon width'));
});

test('missing data has an honest empty state and never draws a zero-dollar company', () => {
  const html = renderToStaticMarkup(createElement(components.IncomeFlowContent, {data: {ticker: 'MISS', periods: [{status: 'unavailable', fiscal_year: 2025, reason: 'Reported net income is unavailable.'}]}}));
  assert.ok(html.includes('Reported net income is unavailable.'));
  assert.ok(!html.includes('<svg'));
  assert.ok(!html.includes('$0'));
});

test('labels and amounts sit in the text column and never under a mark', () => {
  for (const width of [343, 545]) {
    const graph = layout.verticalIncomeFlowLayout(period(), width);
    const amount = 9 * layout.LEDGER.char;
    for (const row of graph.rows) {
      const indent = row.role === 'subtotal' ? 0 : 12;
      for (const line of row.lines) assert.ok(indent + line.length * layout.LEDGER.char <= graph.text - amount + 1, `${row.label} @ ${width}`);
    }
  }
  const html = renderToStaticMarkup(createElement(components.IncomeFlowLedger, { period: period(), width: 545, onInspect() {} }));
  for (const text of ['Revenue', '$1B', 'Cost of revenue', '−$400M', 'Net income', '$290M', 'width="545"']) assert.ok(html.includes(text), text);
  assert.ok(html.indexOf('Revenue') < html.indexOf('Gross profit') && html.indexOf('Pretax income') < html.indexOf('Net income'));
  const bridge = renderToStaticMarkup(createElement(components.SignedIncomeBridge, { period: period({ loss: true }), width: 420, onInspect() {} }));
  assert.ok(bridge.includes('viewBox="0 0 420') && !bridge.includes('min-w-[850px]'));
});
