import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/components/trialList.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const list = {};
new Function('exports', compiled)(list);

const trials = [
  { nct_id: 'A', probability: null }, { nct_id: 'B', probability: 0.2 }, { nct_id: 'C', probability: 0.67 },
  { nct_id: 'D', probability: null }, { nct_id: 'E', probability: 0 }, { nct_id: 'F', probability: 0.2 },
];
const ids = rows => rows.map(row => row.nct_id).join('');

test('studies run from the highest estimated chance down, unscored ones last in registry order', () => {
  assert.equal(ids(list.orderTrials(trials)), 'CBFEAD');
  assert.equal(ids(trials), 'ABCDEF', 'the original list is not reordered in place');
});

test('the filter keeps only studies with, or only studies without, an estimate', () => {
  assert.equal(ids(list.orderTrials(trials, 'estimated')), 'CBFE');
  assert.equal(ids(list.orderTrials(trials, 'unavailable')), 'AD');
  assert.deepEqual(list.countTrials(trials), { all: 6, estimated: 4, unavailable: 2 });
  assert.deepEqual(list.countTrials([]), { all: 0, estimated: 0, unavailable: 0 });
});
