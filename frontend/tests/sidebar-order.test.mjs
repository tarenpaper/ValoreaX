import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/components/sidebarOrder.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const order = {}; new Function('exports', compiled)(order);

const list = () => [
  { ticker: 'LLY', pinned: true }, { ticker: 'VRTX', pinned: true },
  { ticker: 'AMGN', pinned: false }, { ticker: 'BIIB', pinned: false }, { ticker: 'GILD', pinned: false },
];
const tickers = l => l.map(c => c.ticker);

test('keyboard moves stay inside the pinned or unpinned group', () => {
  assert.deepEqual(tickers(order.moveWithinGroup(list(), 'BIIB', -1)), ['LLY', 'VRTX', 'BIIB', 'AMGN', 'GILD']);
  assert.deepEqual(tickers(order.moveWithinGroup(list(), 'LLY', 1)), ['VRTX', 'LLY', 'AMGN', 'BIIB', 'GILD']);
  // At a group edge nothing moves, and the same array comes back so no save is sent.
  const l = list();
  for (const [t, d] of [['AMGN', -1], ['VRTX', 1], ['LLY', -1], ['GILD', 1], ['NOPE', 1]]) assert.equal(order.moveWithinGroup(l, t, d), l);
});

test('dragging reorders within a group and never across the pinned boundary', () => {
  assert.deepEqual(tickers(order.dragOnto(list(), 'GILD', 'AMGN')), ['LLY', 'VRTX', 'GILD', 'AMGN', 'BIIB']);
  assert.deepEqual(tickers(order.dragOnto(list(), 'AMGN', 'GILD')), ['LLY', 'VRTX', 'BIIB', 'GILD', 'AMGN']);
  const l = list();
  assert.equal(order.dragOnto(l, 'AMGN', 'LLY'), l);
  assert.equal(order.dragOnto(l, 'AMGN', 'AMGN'), l);
  assert.ok(order.sameOrder(list(), list()) && !order.sameOrder(list(), order.dragOnto(list(), 'GILD', 'AMGN')));
});
