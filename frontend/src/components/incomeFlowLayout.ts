import type { IncomeFlowItem, IncomeFlowPeriod } from "../types";

export interface FlowNode extends IncomeFlowItem {
  column: number;
  role: "subtotal" | "expense" | "income";
  x: number;
  y: number;
  height: number;
}
export interface FlowLink { source: string; target: string; value: number; role: FlowNode["role"]; path: string }

export function wrapFlowLabel(label: string, limit = 24) {
  const lines = [""];
  label.split(" ").forEach(word => {
    if (lines[lines.length - 1] && lines[lines.length - 1].length + word.length + 1 > limit) lines.push(word);
    else lines[lines.length - 1] += `${lines[lines.length - 1] ? " " : ""}${word}`;
  });
  return lines;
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

export interface LedgerRow extends FlowNode {
  /** Top of the row and its height; the bar sits on the row's centre line. */
  top: number;
  rowHeight: number;
  /** Bar start and length along the flow column, in px: the value at the shared scale. */
  barX: number;
  barLength: number;
  /** Label lines, already wrapped to the text column. */
  lines: string[];
}

export const LEDGER = { pad: 4, gap: 20, subtotalRow: 44, adjustmentRow: 32, lineHeight: 14, subtotalBar: 12, adjustmentBar: 8, char: 6.4 };

/** Text column for a card of this width: labels and amounts, never over a mark. */
export function ledgerTextWidth(width: number) {
  return Math.round(Math.min(320, Math.max(176, width * 0.46)));
}

/**
 * The income statement as a vertical flow, read top to bottom like the statement itself:
 * revenue first, net income last. Each line is its own row: a text column holds the label
 * and the amount, a flow column beside it draws the bar on a shared zero baseline. Costs
 * drop straight down from their own slice of the subtotal above; income joins the slice it
 * adds to the subtotal below; the continuing earnings run down the baseline. Every bar and
 * band is its value at one scale, so lengths compare honestly and nothing needs scrolling.
 */
export function verticalIncomeFlowLayout(period: IncomeFlowPeriod, width: number) {
  const text = ledgerTextWidth(width);
  const x0 = text + LEDGER.gap;
  const flow = Math.max(40, width - x0 - LEDGER.pad);
  const largest = Math.max(0, ...period.stages.map(s => s.value));
  const scale = largest > 0 ? flow / largest : 0;
  const amountWidth = 9 * LEDGER.char;
  const labelChars = Math.max(10, Math.floor((text - amountWidth - 12) / LEDGER.char));
  const rows: LedgerRow[] = [];
  const links: FlowLink[] = [];
  let y = LEDGER.pad;
  const add = (item: IncomeFlowItem, role: FlowNode["role"], column: number, barX: number) => {
    const lines = wrapFlowLabel(item.label, role === "subtotal" ? labelChars + 4 : labelChars);
    const base = role === "subtotal" ? LEDGER.subtotalRow : LEDGER.adjustmentRow;
    const rowHeight = base + (lines.length - 1) * LEDGER.lineHeight;
    const thickness = role === "subtotal" ? LEDGER.subtotalBar : LEDGER.adjustmentBar;
    const row: LedgerRow = {
      ...item, value: Math.abs(item.value), column, role, lines, top: y, rowHeight,
      barX, barLength: Math.max(2, Math.abs(item.value) * scale),
      x: barX, y: y + (rowHeight - thickness) / 2, height: thickness,
    };
    rows.push(row);
    y += rowHeight;
    return row;
  };
  const band = (source: string, target: string, value: number, role: FlowNode["role"], x: number, top: number, bottom: number) => {
    if (value <= 0 || bottom <= top) return;
    const w = value * scale;
    links.push({ source, target, value, role, path: `M ${x} ${top} L ${x + w} ${top} L ${x + w} ${bottom} L ${x} ${bottom} Z` });
  };
  let before = add(period.stages[0], "subtotal", 0, x0);
  period.transitions.forEach((_, i) => {
    const stage = period.stages[i + 1];
    const continuing = Math.min(before.value, Math.max(0, stage.value));
    let offset = x0 + continuing * scale;
    const parts = transitionParts(period, i).map(part => {
      const row = add(part, part.value < 0 ? "income" : "expense", part.value < 0 ? i : i + 1, offset);
      offset += Math.abs(part.value) * scale;
      return row;
    });
    const after = add(stage, "subtotal", i + 1, x0);
    band(before.id, after.id, continuing, "subtotal", x0, before.y + before.height, after.y);
    parts.forEach(row => row.role === "income"
      ? band(row.id, after.id, row.value, "income", row.barX, row.y + row.height, after.y)
      : band(before.id, row.id, row.value, "expense", row.barX, before.y + before.height, row.y));
    before = after;
  });
  return { rows, links, width, height: y + LEDGER.pad, scale, text, x0 };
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
