import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type { Company, Meta } from "../types";
import { dragOnto, moveWithinGroup, sameOrder } from "./sidebarOrder";
import { Icon } from "./ui";

interface Props {
  meta: Meta | null;
  refreshKey: number;
  activeTicker: string | null;
  onSelect: (ticker: string) => void;
  /** Every time the list is loaded or changed, with the tickers now in the sidebar. */
  onListChange?: (tickers: string[]) => void;
}

// Sidebar watchlist: lists ingested companies and ingests a new ticker on demand
// (from the mock universe, or live via SEC_PROVIDER=sec_edgar).
export default function TickerSearch({ meta, activeTicker, onSelect, refreshKey, onListChange }: Props) {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [dragging, setDragging] = useState<string | null>(null);
  const beforeDrag = useRef<Company[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function show(list: Company[]) {
    setCompanies(list);
    onListChange?.(list.map(c => c.ticker));
  }

  async function refresh() {
    const res = await api.listCompanies();
    show(res.companies);
    setSuggestions(res.available_mock_tickers);
  }

  function fail(e: unknown) {
    setError(e instanceof ApiError ? e.message : String(e));
  }

  /** Show the new order at once and save it; put the old one back if the save fails. */
  async function saveOrder(next: Company[], previous: Company[]) {
    if (sameOrder(next, previous)) return;
    setError(null);
    setCompanies(next);
    try { show((await api.reorderCompanies(next.map(c => c.ticker))).companies); }
    catch (e) { setCompanies(previous); fail(e); }
  }

  async function togglePin(company: Company) {
    setError(null);
    try {
      show((await api.pinCompany(company.ticker, !company.pinned)).companies);
      setAnnouncement(`${company.ticker} ${company.pinned ? "unpinned" : "pinned to the top"}.`);
    } catch (e) { fail(e); }
  }

  async function remove(company: Company) {
    const previous = companies;
    setError(null);
    show(companies.filter(c => c.ticker !== company.ticker));
    try {
      await api.removeCompany(company.ticker);
      setAnnouncement(`${company.ticker} removed from the sidebar. Its data is kept.`);
      setSuggestions(await api.listCompanies().then(r => r.available_mock_tickers).catch(() => suggestions));
    } catch (e) { show(previous); fail(e); }
  }

  async function clearAll() {
    const previous = companies;
    setConfirmClear(false);
    setError(null);
    show([]);
    try {
      await api.clearCompanies();
      setAnnouncement("Sidebar cleared. Stored data is kept; add a ticker to bring it back.");
      setSuggestions(await api.listCompanies().then(r => r.available_mock_tickers).catch(() => suggestions));
    } catch (e) { show(previous); fail(e); }
  }

  function moveByKey(event: React.KeyboardEvent, company: Company) {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    const next = moveWithinGroup(companies, company.ticker, event.key === "ArrowUp" ? -1 : 1);
    if (next === companies) return;
    const group = next.filter(c => c.pinned === company.pinned);
    setAnnouncement(`${company.ticker} moved to position ${group.findIndex(c => c.ticker === company.ticker) + 1} of ${group.length}.`);
    void saveOrder(next, companies);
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

      {/* Sidebar items: pinned first, then the rest, in the saved order. */}
      {companies.length > 0 && <div className="ticker-list-clear flex items-center justify-end px-4 pb-1">
        {confirmClear ? <span className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-xs" role="group" aria-label="Confirm clearing the sidebar">
          <span className="text-on-surface-variant">Remove all {companies.length}? Data is kept.</span>
          <button type="button" onClick={() => void clearAll()} className="font-semibold text-error hover:underline">Remove all</button>
          <button type="button" onClick={() => setConfirmClear(false)} className="text-on-surface-variant hover:text-on-surface">Cancel</button>
        </span> : <button type="button" onClick={() => setConfirmClear(true)} className="text-xs text-on-surface-variant hover:text-error">Clear</button>}
      </div>}
      <p className="sr-only" aria-live="polite">{announcement}</p>
      <ul className="ticker-list-items flex flex-col gap-1" aria-label="Companies in your sidebar. Alt and the arrow keys reorder the focused company.">
        {companies.length === 0 && !busy && (
          <li className="px-4 py-3 text-xs text-on-surface-variant">
            No companies yet. Type a ticker above and press Enter to add one.
          </li>
        )}
        {companies.map((c, i) => {
          const active = activeTicker === c.ticker;
          const sample = c.source === "mock" || c.is_example;
          const groupStart = i === 0 || companies[i - 1].pinned !== c.pinned;
          // The active company sits on a pill like the active page, not behind a coloured edge.
          return (
            <li
              key={c.id}
              draggable
              onDragStart={(e) => { beforeDrag.current = companies; setDragging(c.ticker); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", c.ticker); }}
              onDragOver={(e) => {
                if (!dragging || dragging === c.ticker) return;
                const next = dragOnto(companies, dragging, c.ticker);
                if (next === companies) return;
                e.preventDefault();
                setCompanies(next);
              }}
              onDrop={(e) => e.preventDefault()}
              onDragEnd={() => { setDragging(null); void saveOrder(companies, beforeDrag.current); }}
              className={`group relative mx-2 ${dragging === c.ticker ? "opacity-50" : ""} ${groupStart && i > 0 ? "mt-2 border-t border-outline-variant/60 pt-2" : ""}`}
            >
              {groupStart && c.pinned && <p className="px-3 pb-1 text-[11px] text-on-surface-variant">Pinned</p>}
              <div className={`flex items-center gap-1 rounded-xl pr-1 transition-colors ${active ? "bg-surface-container-highest" : "hover:bg-surface-container"}`}>
                <span className="flex w-4 shrink-0 cursor-grab justify-center text-on-surface-variant opacity-0 group-hover:opacity-100 [@media(hover:none)]:hidden" aria-hidden="true">
                  <Icon name="drag_indicator" size="xs" />
                </span>
                <button
                  type="button"
                  onClick={() => onSelect(c.ticker)}
                  onKeyDown={(e) => moveByKey(e, c)}
                  aria-current={active ? "true" : undefined}
                  aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                  className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left"
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className={`font-data-tabular text-data-tabular ${active ? "font-semibold text-on-surface" : "text-on-surface"}`}>{c.ticker}</span>
                    <span className="truncate text-xs text-on-surface-variant" title={c.name}>{c.name}</span>
                  </span>
                  {sample && <span className="shrink-0 text-[11px] text-caution">Sample</span>}
                </button>
                <button type="button" onClick={() => void togglePin(c)} aria-pressed={c.pinned}
                  aria-label={c.pinned ? `Unpin ${c.ticker}` : `Pin ${c.ticker} to the top`} title={c.pinned ? "Unpin" : "Pin to top"}
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full hover:bg-surface-container-high hover:text-on-surface ${c.pinned ? "text-primary" : "text-on-surface-variant opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"}`}>
                  <Icon name="push_pin" size="xs" />
                </button>
                <button type="button" onClick={() => void remove(c)} aria-label={`Remove ${c.ticker} from the sidebar`} title="Remove (data is kept)"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-on-surface-variant opacity-0 hover:bg-surface-container-high hover:text-error group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100">
                  <Icon name="close" size="xs" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
