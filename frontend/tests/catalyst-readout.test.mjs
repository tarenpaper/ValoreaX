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
const { ReadoutChance, ReadoutRating, ReadoutSignalNote, signalPoints } = loadModule('../src/components/CatalystTimeline.tsx', {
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

test('a rated readout says how far it moves the signal, or that it does not yet', () => {
  assert.ok(render({ estimate: { ...estimate, signal_points: -0.43 }, trialPhase: 'Phase 2' }).includes('moves the signal <span class="font-mono tabular-nums">−0.4</span>'));
  assert.ok(render({ estimate: { ...estimate, signal_points: 0.01 }, trialPhase: 'Phase 2' }).includes('less than 0.1'));
  assert.ok(render({ estimate: { ...estimate, signal_points: null }, trialPhase: 'Phase 2' }).includes('not in the signal yet'));
  assert.equal(signalPoints(1.26), '+1.3');
});

test('a readout outside the model shows the published rate and leaves the signal alone', () => {
  const published = { ...estimate, phase: 'phase_3', next_phase: 'filed', status: 'published', model_probability: null,
    reference_probability: null, odds_factor: null, benchmark_pass_probability: 0.578, pass_probability: 0.578,
    reason: 'The model covers standalone Phase 1 and Phase 2 trials only.' };
  const html = render({ estimate: published, trialPhase: 'Phase 3' });
  for (const expected of ['Published rate for Phase 3: 58% reach filing', 'leaves the signal unchanged'])
    assert.ok(html.includes(expected), expected);
  const rating = renderToStaticMarkup(createElement(ReadoutRating, { estimate: published }));
  assert.ok(rating.includes('58%') && rating.includes('published'));
});

test('every pending row is rated or says why not', () => {
  const missing = { ...estimate, status: 'unavailable', pass_probability: null, odds_factor: null,
    reason: 'Phase 4 and unphased studies have no next phase to reach.' };
  assert.ok(render({ estimate: missing, trialPhase: 'Phase 4' }).includes('Not rated: Phase 4 and unphased'));
  assert.equal(renderToStaticMarkup(createElement(ReadoutRating, { estimate: missing })), '');
});

test('the model rating points the way the model moves the published rate', () => {
  const down = renderToStaticMarkup(createElement(ReadoutRating, { estimate }));
  assert.ok(down.includes('20%') && down.includes('▼') && down.includes('below the published 29%'));
  const up = renderToStaticMarkup(createElement(ReadoutRating, { estimate: { ...estimate, odds_factor: 1.6, pass_probability: 0.39 } }));
  assert.ok(up.includes('▲') && up.includes('above the published'));
});

test('the summary gives the total move, or why the ratings do not count', () => {
  const note = (signal) => renderToStaticMarkup(createElement(ReadoutSignalNote, { signal }));
  assert.ok(note({ points: 0.54, max_points: 10, value_at_stake: 0.08, blocked: null }).includes('+0.5</span> of a possible ±10'));
  assert.ok(note({ points: 0, max_points: 10, value_at_stake: 0, blocked: 'A recorded outcome.' }).includes('unchanged: A recorded outcome.'));
});
