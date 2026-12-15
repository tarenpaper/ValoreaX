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
const { ReadoutChance } = loadModule('../src/components/CatalystTimeline.tsx', {
  '../format': format, '../api/client': {}, './ui': {},
});
const estimate = {
  nct_id: 'NCT00000001', phase: 'phase_2', next_phase: 'phase_3', status: 'available', reason: null,
  benchmark_pass_probability: 0.288, model_probability: 0.11, reference_probability: 0.17, odds_factor: 0.6,
  capped: false, max_odds_factor: 2, pass_probability: 0.195,
};
const render = (props) => renderToStaticMarkup(createElement(ReadoutChance, props));

test('a readout shows the model chance beside the published rate and how it was shifted', () => {
  const html = render({ estimate, trialPhase: 'Phase 2' });
  for (const expected of ['20%', 'chance of reaching Phase 3', 'published 29%', 'experimental model', 'lowers the published odds 1.7×', 'catalyst factor'])
    assert.ok(html.includes(expected), expected);
});

test('an unavailable estimate explains itself only where the model could apply', () => {
  const missing = { ...estimate, status: 'unavailable', pass_probability: null, odds_factor: null, reason: 'Not ingested yet.' };
  assert.ok(render({ estimate: missing, trialPhase: 'Phase 1' }).includes('No model estimate: Not ingested yet.'));
  assert.equal(render({ estimate: missing, trialPhase: 'Phase 3' }), '');
});
