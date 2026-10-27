import { scaleLinear } from "d3-scale";
import type { IncomeFlowItem, IncomeFlowPeriod } from "../types";

/** The statement in order: each subtotal, then the adjustments that lead to the next one. */
export function incomeBridgeRows(period: IncomeFlowPeriod) {
  const rows: { item: IncomeFlowItem; subtotal: boolean; start: number; end: number }[] = [
    { item: period.stages[0], subtotal: true, start: 0, end: period.stages[0].value },
  ];
  period.transitions.forEach((transition, i) => {
    let running = period.stages[i].value;
    for (const item of transition.adjustments) {
      rows.push({ item, subtotal: false, start: running, end: running - item.value });
      running -= item.value;
    }
    rows.push({ item: period.stages[i + 1], subtotal: true, start: 0, end: period.stages[i + 1].value });
  });
  return rows;
}

export type WaterfallKind = "subtotal" | "cost" | "income";

export interface WaterfallRow {
  item: IncomeFlowItem;
  kind: WaterfallKind;
  /** Running earnings before and after this line, in USD. */
  start: number;
  end: number;
  /** The bar's left edge and width as percentages of the track. */
  left: number;
  width: number;
  /** Where the running total enters and leaves this row, as percentages, for the connectors. */
  carryIn: number;
  carryOut: number;
  /** A subtotal below zero: an operating, pretax or net loss. */
  loss: boolean;
}

/** Bars never shrink below this share of the track, so a tiny line stays visible. */
const MIN_WIDTH = 0.6;

/**
 * The income statement as a waterfall on one shared scale. Subtotals run from zero to their
 * value; each cost or income line spans from the running total before it to the one after, so
 * every bar starts where the previous one ended. Losses extend left of a zero line. Profitable
 * and loss-making years read the same way.
 */
export function incomeWaterfall(period: IncomeFlowPeriod) {
  const rows = incomeBridgeRows(period);
  const values = rows.flatMap(row => [row.start, row.end]);
  const low = Math.min(0, ...values), high = Math.max(0, ...values);
  const x = scaleLinear().domain([low, high > low ? high : low + 1]).range([0, 100]);
  return {
    zero: x(0),
    hasLoss: low < 0,
    rows: rows.map((row): WaterfallRow => {
      const from = x(Math.min(row.start, row.end)), to = x(Math.max(row.start, row.end));
      return {
        item: row.item,
        kind: row.subtotal ? "subtotal" : row.item.value >= 0 ? "cost" : "income",
        start: row.start,
        end: row.end,
        left: Math.min(from, 100 - MIN_WIDTH),
        width: Math.max(MIN_WIDTH, to - from),
        carryIn: row.subtotal ? x(row.end) : x(row.start),
        carryOut: x(row.end),
        loss: row.subtotal && row.end < 0,
      };
    }),
  };
}

export type SankeyKind = "stage" | "loss" | "cost" | "income";

export interface SankeyNode {
  id: string;
  item: IncomeFlowItem;
  kind: SankeyKind;
  column: number;
  /** Size of the node in USD; always positive. */
  value: number;
  /** Placed by layoutSankey. */
  x: number;
  y: number;
  height: number;
  lines: string[];
}

export interface SankeyLink { source: string; target: string; value: number; kind: SankeyKind; path: string; width: number }

/** Values below this are treated as nothing, so rounding never draws a hairline flow. */
const EPSILON = 0.5;

/**
 * The income statement as flows that always balance, with positive amounts only. While earnings
 * stay positive, each subtotal (plus any income) pays for its costs and the next subtotal. From
 * the first step whose costs outrun what flows in, the remaining steps are combined: the subtotal,
 * every later income and, in a loss year, the net loss (drawn in red) together pay for every
 * later cost, ending at net income or net loss. The intermediate losses stay in the waterfall.
 * Returns null only when there is no positive revenue to draw.
 */
export function incomeSankey(period: IncomeFlowPeriod) {
  const stages = period.stages.map(stage => stage.value);
  if (!(stages[0] > 0)) return null;
  const nodes = new Map<string, SankeyNode>();
  const links: Array<Pick<SankeyLink, "source" | "target" | "value">> = [];
  const add = (key: string, item: IncomeFlowItem, kind: SankeyKind, column: number, value: number) => {
    if (!nodes.has(key)) nodes.set(key, { id: key, item, kind, column, value, x: 0, y: 0, height: 0, lines: [] });
    return key;
  };
  /** Pairs sources with uses in stacking order, so ribbons never cross within a step. */
  const fill = (sources: string[], targets: string[]) => {
    const live = (key: string) => nodes.get(key)!.value > EPSILON;
    sources = sources.filter(live); targets = targets.filter(live);
    const remaining = new Map([...sources, ...targets].map(key => [key, nodes.get(key)!.value]));
    let s = 0, t = 0;
    while (s < sources.length && t < targets.length) {
      const amount = Math.min(remaining.get(sources[s])!, remaining.get(targets[t])!);
      if (amount > EPSILON) links.push({ source: sources[s], target: targets[t], value: amount });
      remaining.set(sources[s], remaining.get(sources[s])! - amount);
      remaining.set(targets[t], remaining.get(targets[t])! - amount);
      if (remaining.get(sources[s])! <= EPSILON) s++;
      if (remaining.get(targets[t])! <= EPSILON) t++;
    }
  };
  const stage = (j: number, column: number) => add(`stage:${period.stages[j].id}`, period.stages[j], "stage", column, stages[j]);
  const last = stages.length - 1;
  stage(0, 0);
  for (let i = 0; i < period.transitions.length; i++) {
    // From the first step that ends below zero, every remaining step is combined into this one.
    const combine = stages[i + 1] < 0;
    const steps = combine ? period.transitions.slice(i) : [period.transitions[i]];
    const items = steps.flatMap(step => step.adjustments).filter(item => Math.abs(item.value) > EPSILON);
    const end = combine ? last : i + 1;
    // Nodes stack in the order they are created, so the next subtotal goes first: the main flow
    // runs along the top of each column and costs peel off below it without crossing.
    const next = stages[end] >= 0 ? [stage(end, i + 1)] : [];
    const incomes = items.filter(item => item.value < 0).map(item => add(`income:${item.id}`, item, "income", i, -item.value));
    const loss = stages[end] < 0 ? [add(`loss:${period.stages[end].id}`, period.stages[end], "loss", i, -stages[end])] : [];
    const costs = items.filter(item => item.value > 0).map(item => add(`cost:${item.id}`, item, "cost", i + 1, item.value));
    const sources = [stage(i, i), ...incomes, ...loss];
    const targets = [...next, ...costs];
    fill(sources, targets);
    if (combine) break;
  }
  return { nodes: [...nodes.values()], links };
}

const SANKEY = { nodeWidth: 12, gap: 30, top: 8, padLeft: 4, labelSpace: 132, minHeight: 2, lineChars: 20 };

function wrap(label: string) {
  const lines = [""];
  for (const word of label.split(" ")) {
    const line = lines[lines.length - 1];
    if (line && line.length + word.length + 1 > SANKEY.lineChars) lines.push(word);
    else lines[lines.length - 1] = line ? `${line} ${word}` : word;
  }
  return lines.length > 2 ? [lines[0], `${lines.slice(1).join(" ").slice(0, SANKEY.lineChars - 1)}…`] : lines;
}

/** Places the Sankey's nodes in columns and draws each flow as a ribbon of its value's width. */
export function layoutSankey(graph: NonNullable<ReturnType<typeof incomeSankey>>, width: number, height: number) {
  const columns = Math.max(...graph.nodes.map(node => node.column)) + 1;
  const step = columns > 1 ? (width - SANKEY.padLeft - SANKEY.nodeWidth - SANKEY.labelSpace) / (columns - 1) : 0;
  const byColumn = Array.from({ length: columns }, (_, c) => graph.nodes.filter(node => node.column === c));
  const scale = Math.min(...byColumn.filter(list => list.length).map(list =>
    (height - SANKEY.top * 2 - (list.length - 1) * SANKEY.gap) / list.reduce((sum, node) => sum + node.value, 0)));
  const nodes = new Map<string, SankeyNode>();
  byColumn.forEach((list, c) => {
    let y = SANKEY.top;
    for (const node of list) {
      const h = Math.max(SANKEY.minHeight, node.value * scale);
      nodes.set(node.id, { ...node, x: SANKEY.padLeft + c * step, y, height: h, lines: wrap(node.item.label) });
      y += h + SANKEY.gap;
    }
  });
  const out = new Map<string, number>(), into = new Map<string, number>();
  const links: SankeyLink[] = graph.links.map(link => {
    const source = nodes.get(link.source)!, target = nodes.get(link.target)!;
    const w = link.value * scale;
    const y0 = source.y + (out.get(source.id) ?? 0), y1 = target.y + (into.get(target.id) ?? 0);
    out.set(source.id, (out.get(source.id) ?? 0) + w);
    into.set(target.id, (into.get(target.id) ?? 0) + w);
    const x0 = source.x + SANKEY.nodeWidth, x1 = target.x, mid = (x0 + x1) / 2;
    const kind: SankeyKind = source.kind === "loss" || target.kind === "loss" ? "loss"
      : source.kind === "income" || target.kind === "income" ? "income" : target.kind === "cost" || source.kind === "cost" ? "cost" : "stage";
    return { ...link, kind, width: w,
      path: `M${x0},${y0}C${mid},${y0} ${mid},${y1} ${x1},${y1}L${x1},${y1 + w}C${mid},${y1 + w} ${mid},${y0 + w} ${x0},${y0 + w}Z` };
  });
  const ordered = [...nodes.values()].sort((a, b) => a.column - b.column || a.y - b.y);
  return { nodes: ordered, links, width, height, nodeWidth: SANKEY.nodeWidth, scale };
}
