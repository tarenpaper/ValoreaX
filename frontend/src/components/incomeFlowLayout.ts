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
