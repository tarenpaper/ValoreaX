import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import type { Basket, Company, WatchlistResponse, WatchlistRow } from "../types";
import { formatPct, formatPrice, signalColor } from "../format";
import BasketCards from "../components/BasketCards";
import { ErrorNote, Icon, Spinner } from "../components/ui";

const STATUS_STYLE: Record<string, { dot: string; text: string; word: string }> = {
  upcoming: { dot: "bg-caution", text: "text-on-surface", word: "Upcoming" },
  recent: { dot: "bg-primary", text: "text-on-surface", word: "Recent" },
  overdue: { dot: "bg-error", text: "text-error", word: "Overdue" },
  none: { dot: "bg-outline-variant", text: "text-on-surface-variant", word: "No catalysts" },
};

const SIGNAL_WORD: Record<string, string> = { long: "Long", short: "Short", watchlist: "Watchlist" };

export default function Watchlist({ onOpen }: { onOpen: (ticker: string) => void }) {
  const [rows, setRows] = useState<WatchlistRow[]>([]);
  const [limit, setLimit] = useState(7);
  const [remaining, setRemaining] = useState(0);
  const [baskets, setBaskets] = useState<Basket[]>([]);
  const [held, setHeld] = useState<Company[]>([]);
  const [asOf, setAsOf] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newTicker, setNewTicker] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Set<string>>(new Set());

  function setRowPending(key: string, on: boolean) {
    setPending((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  async function rowAction(row: WatchlistRow, action: "sync" | "ingest") {
    const key = `${row.id}:${action}`;
    setRowPending(key, true);
    setError(null);
    try {
      if (action === "sync") await api.syncPrices(row.ticker);
      else await api.ingestCatalysts(row.ticker);
      await reloadRows();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setRowPending(key, false);
    }
  }

  function showRows(res: WatchlistResponse) {
    setRows(res.companies);
    setLimit(res.limit);
    setRemaining(res.remaining);
    setAsOf(res.as_of);
  }

  /** A row's own actions change only the watched rows, so baskets and companies stay as loaded. */
  async function reloadRows() {
    showRows(await api.watchlist());
  }

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // The watchlist is the watched subset; `held` is everything stored, which is what
      // baskets are built from — an unwatched company is still available to a basket.
      const [res, basketRes, companyRes] = await Promise.all([
        api.watchlist(),
        api.baskets(),
        api.listCompanies(),
      ]);
      showRows(res);
      setBaskets(basketRes.baskets);
      setHeld(companyRes.companies);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function addTicker() {
    const t = newTicker.trim().toUpperCase();
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await api.watch(t);
      setNewTicker("");
      setAdding(false);
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  /** Removing only clears the flag — every filing and drug model stays downloaded. */
  async function removeTicker(row: WatchlistRow) {
    const key = `${row.id}:remove`;
    setRowPending(key, true);
    setError(null);
    try {
      await api.unwatch(row.ticker);
      await reloadRows();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setRowPending(key, false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight lg:text-3xl">Watchlist</h1>
          <p className="text-sm text-on-surface-variant">
            <span className={remaining === 0 ? "font-medium text-caution" : "font-medium text-on-surface"}>{rows.length} of {limit}</span> companies.
            {" "}Each needs its own daily price request, so the list holds up to {limit}.
            {asOf && <> Prices as of {asOf}.</>}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setAdding((a) => !a)}
          disabled={remaining === 0 && !adding}
          aria-expanded={adding}
          title={remaining === 0 ? `The list is full at ${limit}. Remove a company to add another.` : undefined}
          className="flex items-center gap-2 rounded-xl bg-ink px-4 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40"
        >
          <Icon name={adding ? "close" : "add"} size="sm" /> {adding ? "Cancel" : "Add company"}
        </button>
      </header>

      {adding && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            addTicker();
          }}
          className="flex flex-wrap items-end gap-3 rounded-2xl border border-outline-variant bg-surface p-4"
        >
          <label className="flex min-w-[12rem] flex-1 flex-col gap-1.5 text-xs font-medium text-on-surface">
            Ticker
            <input
              autoFocus
              value={newTicker}
              onChange={(e) => setNewTicker(e.target.value)}
              placeholder="e.g. PFE"
              className="rounded-xl border border-outline-variant bg-surface-container-low px-3 py-2 font-data-tabular text-sm uppercase tracking-wide text-on-surface placeholder:normal-case placeholder:tracking-normal placeholder:text-on-surface-variant focus:border-primary focus:outline-none"
            />
          </label>
          <button
            type="submit"
            disabled={busy || !newTicker.trim()}
            className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-on-primary disabled:opacity-50"
          >
            {busy ? "Adding…" : "Add to watchlist"}
          </button>
          <p className="w-full text-xs text-on-surface-variant">US companies load from their SEC filings the first time they are added.</p>
        </form>
      )}

      {remaining === 0 && rows.length > 0 && (
        <p className="rounded-xl bg-surface-container-low px-4 py-3 text-sm text-on-surface-variant">
          The list is full. Removing a company keeps everything already downloaded for it, so adding it back later is instant.
        </p>
      )}

      {error && <ErrorNote message={error} />}

      <section className="terminal-panel panel-body overflow-hidden border border-outline-variant/50" aria-label="Watched companies">
        {loading && rows.length === 0 ? (
          <div className="p-6">
            <Spinner label="Loading watchlist…" />
          </div>
        ) : rows.length === 0 ? (
          <p className="p-10 text-center text-sm text-on-surface-variant">
            No companies yet. Select Add company to start your watchlist.
          </p>
        ) : (
          // `relative` keeps the visually hidden column label inside this scroll area.
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-left">
              <thead>
                <tr className="border-b border-outline-variant text-xs text-on-surface-variant">
                  <th className="px-5 py-3 font-medium">Company</th>
                  <th className="px-4 py-3 text-right font-medium">Price</th>
                  <th className="px-4 py-3 font-medium">Last 7 days</th>
                  <th className="px-4 py-3 font-medium">Catalyst</th>
                  <th className="px-4 py-3 font-medium">Signal</th>
                  <th className="px-5 py-3"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/60 text-sm text-on-surface">
                {rows.map((r) => {
                  const st = STATUS_STYLE[r.clinical_status.state] ?? STATUS_STYLE.none;
                  const up = (r.change_7d ?? r.change_pct ?? 0) >= 0;
                  return (
                    <tr key={r.id} className="transition-colors hover:bg-surface-container-low">
                      <td className="max-w-[16rem] px-5 py-3">
                        <button type="button" onClick={() => onOpen(r.ticker)} className="block text-left" title={`Open ${r.name} on the dashboard`}>
                          <span className="block font-data-tabular text-sm font-semibold text-primary hover:underline">{r.ticker}</span>
                          <span className="block truncate text-xs text-on-surface-variant">{r.name}</span>
                        </button>
                      </td>
                      <td className="px-4 py-3 text-right font-data-tabular">
                        <span className="block">{r.price !== null ? formatPrice(r.price) : "—"}</span>
                        {r.change_pct !== null && (
                          <span className={`block text-xs ${r.change_pct >= 0 ? "text-primary" : "text-error"}`}>
                            {r.change_pct >= 0 ? "+" : "−"}{formatPct(Math.abs(r.change_pct))}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <Sparkline series={r.series} up={up} />
                      </td>
                      <td className="px-4 py-3">
                        <span className={`flex items-center gap-1.5 text-sm font-medium ${st.text}`}>
                          <span className={`h-2 w-2 shrink-0 rounded-full ${st.dot}`} aria-hidden="true" />{st.word}
                        </span>
                        {r.clinical_status.state !== "none" && <span className="mt-0.5 block text-xs text-on-surface-variant">{r.clinical_status.label}</span>}
                      </td>
                      <td className="px-4 py-3">
                        {r.signal ? <span className={`text-sm font-medium ${signalColor(r.signal)}`}>{SIGNAL_WORD[r.signal] ?? r.signal}</span> : <span className="text-xs text-on-surface-variant">Not scored</span>}
                      </td>
                      <td className="px-5 py-3">
                        {/* Always visible, so they can be found without a mouse. */}
                        <div className="flex items-center justify-end gap-1">
                          <RowIcon icon="sync" title={`Refresh ${r.ticker} prices`} busy={pending.has(`${r.id}:sync`)} onClick={() => rowAction(r, "sync")} />
                          <RowIcon icon="science" title={`Fetch ${r.ticker} clinical trials`} busy={pending.has(`${r.id}:ingest`)} onClick={() => rowAction(r, "ingest")} />
                          <RowIcon icon="close" title={`Remove ${r.ticker} from the watchlist (its data is kept)`} busy={pending.has(`${r.id}:remove`)} onClick={() => removeTicker(r)} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <BasketCards
        baskets={baskets}
        companies={held.map((c) => ({ ticker: c.ticker, name: c.name }))}
        onChanged={refresh}
      />
    </div>
  );
}

function RowIcon({
  icon,
  title,
  busy,
  onClick,
}: {
  icon: string;
  title: string;
  busy: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      title={title}
      aria-label={title}
      className="rounded-lg p-1.5 text-on-surface-variant hover:bg-surface-container hover:text-on-surface disabled:opacity-60"
    >
      <Icon
        name={busy ? "progress_activity" : icon}
        className={`text-[16px] ${busy ? "animate-spin" : ""}`}
        size="xs"
      />
    </button>
  );
}

function Sparkline({ series, up }: { series: number[]; up: boolean }) {
  if (series.length < 2) return <span className="font-data-sm text-data-sm text-on-surface-variant">—</span>;
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min || 1;
  const n = series.length;
  const pts = series.map((v, i) => `${(i / (n - 1)) * 120},${19 - ((v - min) / span) * 18}`).join(" ");
  return (
    <svg width="120" height="20" viewBox="0 0 120 20" className={`fill-none stroke-[1.5px] ${up ? "stroke-primary" : "stroke-error"}`}>
      <polyline points={pts} />
    </svg>
  );
}
