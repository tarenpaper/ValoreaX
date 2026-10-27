import { useMemo, useState } from "react";
import { api, ApiError } from "../api/client";
import type { Basket } from "../types";
import { Icon } from "./ui";

/** Anything with a ticker and a name can be a basket member. */
export type BasketCandidate = { ticker: string; name: string };

/**
 * Baskets: named groups whose name is an anagram of the members' initials — MANGO, FAANG.
 *
 * Clicking a card makes that basket the watchlist. The name is checked against the
 * initials on the server; this component mirrors the same rule while you type so the
 * feedback is immediate, but the server's answer is the one that counts.
 */

/** The letters a company can stand for: its name's initial and its ticker's. */
function initialsFor(name: string, ticker: string): Set<string> {
  const letters = new Set<string>();
  for (const value of [name, ticker]) {
    const first = (value ?? "").match(/[a-zA-Z]/);
    if (first) letters.add(first[0].toUpperCase());
  }
  return letters;
}

function nameLetters(name: string): string[] {
  return (name.match(/[a-zA-Z]/g) ?? []).map((c) => c.toUpperCase());
}

/** Can every letter be served by a distinct company? Backtracking, at most 7 members. */
function canSpell(letters: string[], candidates: Set<string>[], used: boolean[]): boolean {
  if (letters.length === 0) return true;
  const [letter, ...rest] = letters;
  for (let i = 0; i < candidates.length; i += 1) {
    if (!used[i] && candidates[i].has(letter)) {
      used[i] = true;
      if (canSpell(rest, candidates, used)) return true;
      used[i] = false;
    }
  }
  return false;
}

export function checkName(name: string, members: BasketCandidate[]): string | null {
  const letters = nameLetters(name);
  if (letters.length === 0) return "Name it with letters, like MANGO.";
  if (letters.length !== members.length) {
    return `${name.toUpperCase()} has ${letters.length} letters but you picked ${members.length}.`;
  }
  const candidates = members.map((m) => initialsFor(m.name, m.ticker));
  const orphan = letters.find((l) => !candidates.some((c) => c.has(l)));
  if (orphan) return `Nothing you picked starts with ${orphan}.`;
  if (!canSpell(letters, candidates, members.map(() => false))) {
    return "One company would have to cover two letters — pick another.";
  }
  return null;
}

export default function BasketCards({
  baskets,
  companies,
  onChanged,
}: {
  baskets: Basket[];
  /** Everything the account holds, watched or not — a basket can be built from any of them. */
  companies: BasketCandidate[];
  onChanged: () => Promise<void> | void;
}) {
  const [building, setBuilding] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chosen = useMemo(
    () =>
      picked
        .map((t) => companies.find((c) => c.ticker === t))
        .filter((c): c is BasketCandidate => !!c),
    [picked, companies],
  );
  const localReason = chosen.length ? checkName(name, chosen) : "Pick the companies first.";

  function toggle(ticker: string) {
    setPicked((prev) =>
      prev.includes(ticker) ? prev.filter((t) => t !== ticker) : [...prev, ticker],
    );
  }

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-4" aria-labelledby="baskets-heading">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 id="baskets-heading" className="text-lg font-semibold tracking-tight">Baskets</h2>
          <p className="mt-1 max-w-2xl text-sm text-on-surface-variant">
            Saved groups you can load into the watchlist in one step. A basket’s name is spelled from its companies’ initials, like FAANG.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setBuilding((b) => !b);
            setError(null);
          }}
          aria-expanded={building}
          className="flex items-center gap-2 rounded-xl border border-outline-variant bg-surface px-4 py-2 text-sm font-medium hover:bg-surface-container"
        >
          <Icon name={building ? "close" : "add"} size="sm" /> {building ? "Cancel" : "New basket"}
        </button>
      </div>

      {error && (
        <p role="alert" className="rounded-xl bg-error/5 px-4 py-3 text-sm text-error">
          {error}
        </p>
      )}

      {building && (
        <div className="space-y-4 rounded-2xl border border-outline-variant bg-surface p-4">
          <div>
            <p className="mb-2 text-xs font-medium text-on-surface">
              Companies <span className="text-on-surface-variant">· {chosen.length} selected</span>
            </p>
            <div className="flex flex-wrap gap-1.5">
              {companies.map((c) => {
                const on = picked.includes(c.ticker);
                return (
                  <button
                    key={c.ticker}
                    onClick={() => toggle(c.ticker)}
                    title={c.name}
                    aria-pressed={on}
                    className={`rounded-full px-3 py-1.5 font-data-tabular text-xs transition-colors ${
                      on
                        ? "bg-primary text-on-primary"
                        : "bg-surface-container text-on-surface hover:bg-surface-container-high"
                    }`}
                  >
                    {c.ticker}
                    <span className="ml-1.5 opacity-75" title="Initials this company can contribute">
                      {[...initialsFor(c.name, c.ticker)].sort().join("/")}
                    </span>
                  </button>
                );
              })}
              {companies.length === 0 && (
                <p className="text-sm text-on-surface-variant">
                  Add a company first. Baskets are built from companies already in your workspace.
                </p>
              )}
            </div>
          </div>

          <div>
            <label htmlFor="basket-name" className="mb-2 block text-xs font-medium text-on-surface">
              Name
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="basket-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="MANGO"
                maxLength={32}
                className="w-40 rounded-xl border border-outline-variant bg-surface-container-low px-3 py-2 font-data-tabular text-sm uppercase tracking-widest text-on-surface focus:border-primary focus:outline-none"
              />
              <button
                disabled={busy || !!localReason}
                onClick={() =>
                  run(async () => {
                    await api.createBasket(name.trim().toUpperCase(), picked);
                    setPicked([]);
                    setName("");
                    setBuilding(false);
                  })
                }
                className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-on-primary disabled:opacity-40"
              >
                {busy ? "Saving…" : "Save basket"}
              </button>
              <span
                aria-live="polite"
                className={`text-xs ${localReason ? "text-caution" : "text-primary"}`}
              >
                {localReason ?? `${name.toUpperCase()} works.`}
              </span>
            </div>
          </div>
        </div>
      )}

      {baskets.length === 0 && !building ? (
        <p className="rounded-2xl border border-dashed border-outline-variant px-4 py-8 text-center text-sm text-on-surface-variant">
          No baskets yet. Select New basket to group companies you already hold.
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {baskets.map((basket) => {
            const incomplete = basket.members.some((m) => !m.available);
            return (
              <div
                key={basket.id}
                className={`group rounded-2xl border p-3 transition ${
                  basket.active
                    ? "border-primary/50 bg-primary/5"
                    : "border-outline-variant bg-surface hover:border-outline"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    disabled={busy || incomplete}
                    onClick={() => run(() => api.activateBasket(basket.id))}
                    className="text-left disabled:opacity-60"
                    title={incomplete ? "Some companies are missing" : `Load ${basket.name}`}
                  >
                    <span
                      className={`font-display-ticker text-[20px] uppercase tracking-widest ${
                        basket.active ? "text-primary" : "text-on-surface"
                      }`}
                    >
                      {basket.name}
                    </span>
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => run(() => api.deleteBasket(basket.id))}
                    title="Delete this basket (the companies are kept)"
                    aria-label={`Delete basket ${basket.name} (the companies are kept)`}
                    className="rounded-lg p-1.5 text-on-surface-variant hover:bg-surface-container hover:text-error"
                  >
                    <Icon name="delete" size="xs" />
                  </button>
                </div>

                <div className="mt-2 flex flex-wrap gap-1">
                  {basket.members.map((m) => (
                    <span
                      key={m.ticker}
                      title={m.name ?? "No longer in your workspace"}
                      className={`rounded-full px-2 py-0.5 font-data-tabular text-xs ${
                        m.available
                          ? "bg-surface-container text-on-surface-variant"
                          : "border border-dashed border-error text-error"
                      }`}
                    >
                      {m.ticker}
                    </span>
                  ))}
                </div>

                <p className="mt-3 text-xs text-on-surface-variant">
                  {incomplete
                    ? "Some companies are no longer in your workspace."
                    : basket.active
                      ? "Currently loaded"
                      : `${basket.size} companies · select the name to load`}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
