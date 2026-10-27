import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import type { Company, Meta } from "../types";
import { Icon } from "./ui";

interface Props {
  meta: Meta | null;
  refreshKey: number;
  activeTicker: string | null;
  onSelect: (ticker: string) => void;
}

// Sidebar watchlist: lists ingested companies and ingests a new ticker on demand
// (from the mock universe, or live via SEC_PROVIDER=sec_edgar).
export default function TickerSearch({ meta, activeTicker, onSelect, refreshKey }: Props) {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    const res = await api.listCompanies();
    setCompanies(res.companies);
    setSuggestions(res.available_mock_tickers);
  }

  useEffect(() => {
    refresh().catch((e) => setError(String(e)));
  }, [refreshKey]);

  async function ingest(ticker: string) {
    const t = ticker.trim().toUpperCase();
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await api.ingestCompany(t);
      await refresh();
      setInput("");
      onSelect(t);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col">
      {/* Search */}
      <div className="px-4 pb-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            ingest(input);
          }}
          role="search"
          className="flex items-center gap-2 rounded-xl border border-outline-variant bg-surface px-3 py-2 focus-within:border-primary"
        >
          <Icon name="search" size="xs" className="text-on-surface-variant" />
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            aria-label="Add or open a company by ticker"
            placeholder={meta?.provider === "mock" ? "Add a ticker, e.g. VALX" : "Add a ticker, e.g. PFE"}
            className="w-full bg-transparent p-0 font-data-tabular text-data-tabular uppercase tracking-wide text-on-surface placeholder:font-sans placeholder:text-xs placeholder:normal-case placeholder:tracking-normal placeholder:text-on-surface-variant focus:ring-0 focus:outline-none"
          />
          {busy && <Icon name="progress_activity" size="xs" className="animate-spin text-primary" />}
        </form>
        {error && <p role="alert" className="mt-2 text-xs text-error">{error}</p>}
        {suggestions.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {suggestions.map((t) => (
              <button
                key={t}
                onClick={() => ingest(t)}
                className="rounded-xl border border-outline-variant px-1.5 py-0.5 font-data-sm text-data-sm text-on-surface-variant hover:border-primary hover:text-primary"
              >
                {t}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Watchlist items */}
      <div className="ticker-list-items flex flex-col gap-1">
        {companies.length === 0 && !busy && (
          <p className="px-4 py-3 text-xs text-on-surface-variant">
            No companies yet. Type a ticker above and press Enter to add one.
          </p>
        )}
        {companies.map((c) => {
          const active = activeTicker === c.ticker;
          const sample = c.source === "mock" || c.is_example;
          // The active company sits on a pill like the active page, not behind a coloured edge.
          return (
            <button
              key={c.id}
              onClick={() => onSelect(c.ticker)}
              aria-current={active ? "true" : undefined}
              className={`mx-2 flex items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                active ? "bg-surface-container-highest" : "hover:bg-surface-container"
              }`}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className={`font-data-tabular text-data-tabular ${active ? "font-semibold text-on-surface" : "text-on-surface"}`}>{c.ticker}</span>
                <span className="truncate text-xs text-on-surface-variant" title={c.name}>{c.name}</span>
              </span>
              {sample && <span className="shrink-0 text-[11px] text-caution">Sample</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
