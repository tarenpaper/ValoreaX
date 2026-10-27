import { scaleLinear } from "d3-scale";

/** A value axis rounded out to whole tick steps, with the decimals those steps need. */
export function niceValueAxis(low: number, high: number, range: [number, number], count = 5) {
  const scale = scaleLinear().domain([low, high]).range(range).nice(count);
  const ticks = scale.ticks(count);
  const step = ticks.length > 1 ? ticks[1] - ticks[0] : 1;
  // d3 steps are 1, 2 or 5 × 10^k, so the step's magnitude gives the decimals it needs.
  const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  return { scale, ticks, decimals };
}

export interface DateTick { index: number; label: string; anchor: "start" | "middle" | "end" }

const monthName = (year: number, month: number) => new Date(year, month, 1).toLocaleDateString(undefined, { month: "short" });
const dayName = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/**
 * Labels for a run of trading days (YYYY-MM-DD): the first trading day of each month, thinned
 * to calendar-aligned steps (every 1, 2, 3, 6 or 12 months) so at most `max` are shown. The
 * first label and each January carry the year. A window too short to cross two month
 * boundaries falls back to its first, middle and last day.
 */
export function monthTicks(dates: string[], max = 6): DateTick[] {
  const starts: { index: number; year: number; month: number }[] = [];
  dates.forEach((date, i) => {
    if (i && date.slice(0, 7) !== dates[i - 1].slice(0, 7)) starts.push({ index: i, year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) - 1 });
  });
  const aligned = (step: number) => starts.filter(t => (t.year * 12 + t.month) % step === 0);
  const step = [1, 2, 3, 6, 12, 24, 60].find(s => aligned(s).length <= max) ?? 120;
  const kept = aligned(step);
  if (kept.length < 2) {
    const n = dates.length;
    return [...new Set([0, Math.floor((n - 1) / 2), n - 1])].map(index => ({
      index, label: dayName(dates[index]), anchor: index === 0 ? "start" : index === n - 1 ? "end" : "middle",
    }));
  }
  return kept.map((t, k) => ({
    index: t.index, anchor: "middle",
    label: step >= 12 ? `${t.year}` : k === 0 || t.month === 0 ? `${monthName(t.year, t.month)} ${t.year}` : monthName(t.year, t.month),
  }));
}
