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
const { default: DrugValueChart, buildDrugValueBreakdown } = loadModule('../src/features/valuation/DrugValueChart.tsx', { '../../format': format, '../../components/motion': loadModule('../src/components/motion.ts') });
const asset = (name, rnpv) => ({ name, rnpv, kind: 'pipeline' });

test('pie shares use positive rNPV while deductions reconcile to net drug value', () => {
  const assets = [asset('Drug A', 150_000_000), asset('Drug B', 50_000_000), asset('Drug C', -75_000_000)];
  const breakdown = buildDrugValueBreakdown(assets);
  assert.equal(breakdown.positiveTotal, 200_000_000);
  assert.equal(breakdown.deductions, 75_000_000);
  assert.equal(breakdown.net, 125_000_000);
  assert.equal(breakdown.slices.reduce((sum, slice) => sum + slice.value, 0), breakdown.positiveTotal);
  const html = renderToStaticMarkup(createElement(DrugValueChart, { assets, filtered: false, onInspect() {} }));
  for (const expected of ['75.0%', '25.0%', 'Negative rNPV', '−$75M', 'Net drug value', '$125M']) assert.ok(html.includes(expected), expected);
});

test('large portfolios group the tail, and all-negative portfolios have no misleading slices', () => {
  const assets = Array.from({ length: 9 }, (_, index) => asset(`Drug ${index + 1}`, (9 - index) * 1_000_000));
  const breakdown = buildDrugValueBreakdown(assets);
  assert.equal(breakdown.slices.length, 7);
  assert.equal(breakdown.slices[6].label, 'Other 3 drugs');
  assert.equal(breakdown.slices[6].value, 6_000_000);
  const negative = renderToStaticMarkup(createElement(DrugValueChart, { assets: [asset('Drug Z', -1_000_000)], filtered: true, onInspect() {} }));
  assert.ok(negative.includes('No positive drug rNPV to chart'));
  assert.ok(negative.includes('Net drug value · selected filter'));
  assert.ok(negative.includes('-$1M'));
});
