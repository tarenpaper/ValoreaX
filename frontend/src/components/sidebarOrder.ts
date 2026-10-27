/** Ordering rules for the sidebar: pinned companies first, and moves stay inside their group. */
export interface Arrangeable { ticker: string; pinned: boolean }

/** Move one company up (-1) or down (+1) within its own group; unchanged at a group's edge. */
export function moveWithinGroup<T extends Arrangeable>(list: T[], ticker: string, delta: -1 | 1): T[] {
  const from = list.findIndex(c => c.ticker === ticker);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= list.length || list[to].pinned !== list[from].pinned) return list;
  const next = [...list];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** Drop `dragged` onto `target`'s place. Across the pinned boundary nothing moves. */
export function dragOnto<T extends Arrangeable>(list: T[], dragged: string, target: string): T[] {
  const from = list.findIndex(c => c.ticker === dragged);
  const to = list.findIndex(c => c.ticker === target);
  if (from < 0 || to < 0 || from === to || list[from].pinned !== list[to].pinned) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function sameOrder(a: Arrangeable[], b: Arrangeable[]) {
  return a.length === b.length && a.every((c, i) => c.ticker === b[i].ticker);
}
