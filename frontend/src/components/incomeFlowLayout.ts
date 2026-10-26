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

/** Net offsetting adjustments only in the diagram. The table retains every signed item. */
export function incomeFlowLayout(period: IncomeFlowPeriod) {
  const width = Math.max(900, period.stages.length * 230);
  const height = 410;
  const nodes: FlowNode[] = period.stages.map((s, i) => ({ ...s, column: i, role: "subtotal", x: 0, y: 0, height: 0 }));
  const links: FlowLink[] = [];
  const addLink = (source: string, target: string, value: number, role: FlowNode["role"]) => {
    if (value > 0) links.push({ source, target, value, role, path: "" });
  };
  period.transitions.forEach((transition, i) => {
    const before = period.stages[i];
    const after = period.stages[i + 1];
    const costs = transition.adjustments.filter(x => x.value !== 0);
    const mixed = costs.some(x => x.value < 0) && costs.some(x => x.value > 0);
    const net = before.value - after.value;
    const parts: IncomeFlowItem[] = mixed ? (net === 0 ? [] : [{
      id: `${before.id}-net`, label: net > 0 ? "Net costs" : "Net other income",
      value: net, basis: "derived", detail: "Offsetting costs and income are netted here. See the breakdown for individual amounts.", evidence: [],
    }]) : costs;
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
