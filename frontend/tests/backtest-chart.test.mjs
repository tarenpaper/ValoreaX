import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function loadModule(path) {
  const source = fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const exports = {};
  new Function('exports', compiled)(exports);
  return exports;
}
const { drawdownSpan, sessionForDate, gapAreas } = loadModule('../src/components/backtestChart.ts');

const curve = values => {
  let peak = -Infinity;
  return values.map(value => { peak = Math.max(peak, value); return { value, drawdown: value / peak - 1 }; });
};

test('the drawdown span runs from the last peak to recovery at the deepest fall', () => {
  const span = drawdownSpan(curve([100, 110, 90, 80, 95, 111, 105]));
  assert.equal(span.peak, 1);
  assert.equal(span.trough, 3);
  assert.equal(span.recovery, 5);
  assert.ok(Math.abs(span.depth - (80 / 110 - 1)) < 1e-12);
});

test('an unrecovered fall has no recovery, and a curve that never falls has no span', () => {
  assert.equal(drawdownSpan(curve([100, 120, 70, 90])).recovery, null);
  assert.equal(drawdownSpan(curve([100, 101, 102])), null);
});

test('Plutus dates map to the first session on or after them, or not at all when vague', () => {
  const dates = ['2025-01-02', '2025-01-15', '2025-02-03', '2025-02-20'];
  assert.equal(sessionForDate(dates, '2025-01-10'), 1);
  assert.equal(sessionForDate(dates, '2025-02'), 3);
  assert.equal(sessionForDate(dates, 'early 2025'), null);
  assert.equal(sessionForDate(dates, '2024-12-01'), null);
});

test('gap areas split where the lines cross and say which one was ahead', () => {
  const areas = gapAreas([1, 2, 3, 2, 1], [2, 2, 2, 2, 2], i => i, v => v);
  assert.deepEqual(areas.map(area => area.ahead), [false, true, false]);
  assert.ok(areas.every(area => area.d.startsWith('M') && area.d.endsWith('Z')));
});
