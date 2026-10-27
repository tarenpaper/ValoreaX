/** Pure geometry and lookups behind the backtest chart, kept apart so they can be tested. */

/** The deepest fall from a running peak, where it started and whether it was made back. */
export function drawdownSpan(values: Array<{ value: number; drawdown: number }>) {
  let trough = 0;
  values.forEach((p, i) => { if (p.drawdown < values[trough].drawdown) trough = i; });
  if (!values.length || values[trough].drawdown >= 0) return null;
  let peak = trough;
  while (peak > 0 && values[peak].drawdown < 0) peak--;
  let recovery: number | null = null;
  for (let i = trough + 1; i < values.length; i++) if (values[i].value >= values[peak].value) { recovery = i; break; }
  return { peak, trough, recovery, depth: values[trough].drawdown };
}

/** The session a Plutus date falls on: a full date, or mid-month for a month; null if vaguer. */
export function sessionForDate(dates: string[], approximate: string) {
  const match = /^(\d{4}-\d{2})(-\d{2})?/.exec(approximate.trim());
  if (!match) return null;
  const day = match[2] ? `${match[1]}${match[2]}` : `${match[1]}-15`;
  if (day < dates[0] || day > dates[dates.length - 1]) return null;
  const index = dates.findIndex(date => date >= day);
  return index < 0 ? dates.length - 1 : index;
}

/** Closed shapes between two lines, one per stretch where the first stays ahead or behind. */
export function gapAreas(a: number[], b: number[], x: (i: number) => number, y: (v: number) => number) {
  const areas: Array<{ d: string; ahead: boolean }> = [];
  let from = 0;
  for (let j = 1; j <= a.length; j++) {
    if (j < a.length && (a[j] >= b[j]) === (a[from] >= b[from])) continue;
    // Each stretch runs one session into the next so neighbouring shapes meet at the crossing.
    const to = Math.min(j, a.length - 1);
    const top = a.slice(from, to + 1).map((v, k) => `${x(from + k)},${y(v)}`);
    const under = b.slice(from, to + 1).map((v, k) => `${x(from + k)},${y(v)}`).reverse();
    areas.push({ d: `M${top.join("L")}L${under.join("L")}Z`, ahead: a[from] >= b[from] });
    from = j;
  }
  return areas;
}
