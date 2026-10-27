import type { IncomeFlowItem, IncomeFlowPeriod } from "../types";

export interface FlowNode extends IncomeFlowItem {
  column: number;
  role: "subtotal" | "expense" | "income";
  x: number;
  y: number;
  height: number;
}
export interface FlowLink { source: string; target: string; value: number; role: FlowNode["role"]; path: string }

export function wrapFlowLabel(label: string) {
  const lines = [""];
  label.split(" ").forEach(word => {
    if (lines[lines.length - 1].length + word.length > 24) lines.push(word);
    else lines[lines.length - 1] += `${lines[lines.length - 1] ? " " : ""}${word}`;
  });
  return lines;
}

/** Labels sit below adjustment bars. Their full height belongs to the layout. */
export function flowCaptionHeight(node: Pick<FlowNode, "role" | "label">) {
  return node.role === "subtotal" ? 0 : 38 + (wrapFlowLabel(node.label).length - 1) * 14;
}

/** Offsetting costs and income are netted into one part, as in the wide diagram. */
function transitionParts(period: IncomeFlowPeriod, i: number): IncomeFlowItem[] {
  const before = period.stages[i];
  const after = period.stages[i + 1];
  const costs = period.transitions[i].adjustments.filter(x => x.value !== 0);
  const mixed = costs.some(x => x.value < 0) && costs.some(x => x.value > 0);
  const net = before.value - after.value;
  return mixed ? (net === 0 ? [] : [{
    id: `${before.id}-net`, label: net > 0 ? "Net costs" : "Net other income",
    value: net, basis: "derived", detail: "Offsetting costs and income are netted here. See the breakdown for individual amounts.", evidence: [],
  }]) : costs;
}

export interface CompactFlowNode extends FlowNode {
  /** Bar length along the cross axis: the node's USD value at the layout scale. */
  width: number;
  labelX: number;
  labelY: number;
  anchor: "start" | "end";
}

const COMPACT_PAD = 8;
const COMPACT_BAR = 10;
const COMPACT_GAP = 22;
const COMPACT_CHAR = 6.6; // approximate advance of an 11–12px label character

/**
 * The same flow for a narrow card, read top to bottom. Each subtotal is a horizontal bar
 * whose length is its value; a cost drops straight down from its own slice of the bar
 * above into a labelled row, and income joins the slice it adds to the next subtotal. The
 * continuing earnings run down the left edge. Every link keeps its exact width, rows never
 * share a line, so labels cannot collide, and the height grows instead of the width.
 */
export function compactIncomeFlowLayout(period: IncomeFlowPeriod, width: number) {
  const inner = Math.max(120, width - COMPACT_PAD * 2);
  const largest = Math.max(0, ...period.stages.map(s => s.value));
  const scale = largest > 0 ? inner / largest : 0;
  const nodes: CompactFlowNode[] = [];
  const links: FlowLink[] = [];
  let y = COMPACT_PAD;
  const row = (item: IncomeFlowItem, role: FlowNode["role"], column: number, x: number) => {
    const lines = role === "subtotal" ? 1 : wrapFlowLabel(item.label).length;
    const labelHeight = role === "subtotal" ? 38 : 14 * lines + 18;
    const length = Math.max(2, Math.abs(item.value) * scale);
    const estimate = Math.max(...wrapFlowLabel(item.label).map(l => l.length), 8) * COMPACT_CHAR;
    const fits = x + estimate <= width - COMPACT_PAD;
    const node: CompactFlowNode = {
      ...item, value: Math.abs(item.value), column, role, x, y: y + labelHeight, height: COMPACT_BAR, width: length,
      labelX: fits || role === "subtotal" ? x : width - COMPACT_PAD, labelY: y + 13, anchor: fits || role === "subtotal" ? "start" : "end",
    };
    nodes.push(node);
    y = node.y + COMPACT_BAR + COMPACT_GAP;
    return node;
  };
  const band = (source: string, target: string, value: number, role: FlowNode["role"], x: number, top: number, bottom: number) => {
    if (value <= 0) return;
    const w = value * scale;
    links.push({ source, target, value, role, path: `M ${x} ${top} L ${x + w} ${top} L ${x + w} ${bottom} L ${x} ${bottom} Z` });
  };
  let before = row(period.stages[0], "subtotal", 0, COMPACT_PAD);
  period.transitions.forEach((_, i) => {
    const stage = period.stages[i + 1];
    const continuing = Math.min(before.value, Math.max(0, stage.value));
    let offset = COMPACT_PAD + continuing * scale;
    const parts = transitionParts(period, i).map(part => {
      const node = row(part, part.value < 0 ? "income" : "expense", part.value < 0 ? i : i + 1, offset);
      offset += Math.abs(part.value) * scale;
      return node;
    });
    const after = row(stage, "subtotal", i + 1, COMPACT_PAD);
    band(before.id, after.id, continuing, "subtotal", COMPACT_PAD, before.y + COMPACT_BAR, after.y);
    parts.forEach(node => node.role === "income"
      ? band(node.id, after.id, node.value, "income", node.x, node.y + COMPACT_BAR, after.y)
      : band(before.id, node.id, node.value, "expense", node.x, before.y + COMPACT_BAR, node.y));
    before = after;
  });
  return { nodes, links, width, height: y - COMPACT_GAP + COMPACT_PAD + 4, scale };
}

/** Net offsetting adjustments only in the diagram. The table retains every signed item. */
export function wideFlowWidth(period: Pick<IncomeFlowPeriod, "stages">) {
  return Math.max(900, period.stages.length * 230);
}

export function incomeFlowLayout(period: IncomeFlowPeriod) {
  const width = wideFlowWidth(period);
  const height = 410;
  const nodes: FlowNode[] = period.stages.map((s, i) => ({ ...s, column: i, role: "subtotal", x: 0, y: 0, height: 0 }));
  const links: FlowLink[] = [];
  const addLink = (source: string, target: string, value: number, role: FlowNode["role"]) => {
    if (value > 0) links.push({ source, target, value, role, path: "" });
  };
  period.transitions.forEach((_, i) => {
    const before = period.stages[i];
    const after = period.stages[i + 1];
    const parts = transitionParts(period, i);
    addLink(before.id, after.id, Math.min(before.value, after.value), "subtotal");
    parts.forEach(part => {
      const income = part.value < 0;
      const id = `${before.id}-${part.id}`;
      nodes.push({ ...part, id, value: Math.abs(part.value), column: income ? i : i + 1,
        role: income ? "income" : "expense", x: 0, y: 0, height: 0 });
      addLink(income ? id : before.id, income ? after.id : id, Math.abs(part.value), income ? "income" : "expense");
    });
  });
  const columns = period.stages.map((_, i) => nodes.filter(n => n.column === i));
  const gapAfter = (node: FlowNode) => node.role === "subtotal" ? 28 : flowCaptionHeight(node) + 18;
  const scale = Math.min(...columns.map(column => {
    const total = column.reduce((sum, n) => sum + n.value, 0);
    const gaps = column.slice(0, -1).reduce((sum, n) => sum + gapAfter(n), 0);
    const bottom = flowCaptionHeight(column[column.length - 1]) + 12;
    return total > 0 ? (height - 80 - bottom - gaps) / total : Infinity;
  }));
  const safeScale = Number.isFinite(scale) ? Math.max(0, scale) : 0;
  columns.forEach((column, i) => {
    let y = 80;
    column.forEach(n => {
      n.x = 24 + i * (width - 220) / Math.max(1, columns.length - 1);
      n.y = y;
      n.height = n.value * safeScale;
      y += n.height + gapAfter(n);
    });
  });
  const byId = new Map(nodes.map(n => [n.id, n]));
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, number>();
  links.forEach(link => {
    const s = byId.get(link.source)!;
    const t = byId.get(link.target)!;
    const thickness = link.value * safeScale;
    const sy = s.y + (outgoing.get(s.id) ?? 0);
    const ty = t.y + (incoming.get(t.id) ?? 0);
    outgoing.set(s.id, (outgoing.get(s.id) ?? 0) + thickness);
    incoming.set(t.id, (incoming.get(t.id) ?? 0) + thickness);
    const x = s.x + 9, tx = t.x, mx = (x + tx) / 2;
    if (link.role === "income") {
      // Keep the income branch below the intervening expense captions, then turn
      // up in the empty gutter immediately before its destination subtotal.
      const bend = tx - 34, turn = tx - 12;
      link.path = `M ${x} ${sy} L ${bend} ${sy} C ${turn} ${sy} ${turn} ${ty} ${tx} ${ty} L ${tx} ${ty + thickness} C ${turn} ${ty + thickness} ${turn} ${sy + thickness} ${bend} ${sy + thickness} L ${x} ${sy + thickness} Z`;
    } else {
      link.path = `M ${x} ${sy} C ${mx} ${sy} ${mx} ${ty} ${tx} ${ty} L ${tx} ${ty + thickness} C ${mx} ${ty + thickness} ${mx} ${sy + thickness} ${x} ${sy + thickness} Z`;
    }
  });
  return { nodes, links, width, height, scale: safeScale };
}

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
