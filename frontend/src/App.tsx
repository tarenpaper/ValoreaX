import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "./auth/supabase";
import { api } from "./api/client";
import type { Meta } from "./types";
import TickerSearch from "./components/TickerSearch";
import CompanyBar from "./components/CompanyBar";
import { useCompanySnapshot } from "./components/companySnapshot";
import { ErrorNote, Icon, Spinner } from "./components/ui";
import Dashboard from "./pages/Dashboard";
// The other pages load their code the first time they are opened.
const Backtest = lazy(() => import("./pages/Backtest"));
const Watchlist = lazy(() => import("./pages/Watchlist"));
const News = lazy(() => import("./pages/News"));

type Tab = "clinical" | "financials" | "dashboard" | "news" | "watchlist" | "backtest";

const NAV: Array<{ tab: Tab; label: string; icon: string }> = [
  { tab: "dashboard", label: "Dashboard", icon: "grid_view" },
  { tab: "clinical", label: "Clinical Pipeline", icon: "science" },
  { tab: "financials", label: "Valuation & Financials", icon: "finance_mode" },
  { tab: "news", label: "News Intelligence", icon: "hub" },
  { tab: "watchlist", label: "Watchlist", icon: "pie_chart" },
  { tab: "backtest", label: "Backtest", icon: "query_stats" },
];

export default function App({ session }: { session: Session }) {
  const [darkMode, setDarkMode] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    try { localStorage.setItem("valoreax-theme", darkMode ? "dark" : "light"); } catch { /* Theme still works without storage. */ }
  }, [darkMode]);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  // Reopen the last company after a refresh or a new sign-in. Keyed by account, so another
  // account on this browser never inherits it; storage is a convenience and may be absent.
  const lastTickerKey = `valoreax-last-ticker:${session.user.id}`;
  const [ticker, setTicker] = useState<string | null>(() => {
    try { return localStorage.getItem(lastTickerKey); } catch { return null; }
  });
  useEffect(() => {
    try {
      if (ticker) localStorage.setItem(lastTickerKey, ticker);
      else localStorage.removeItem(lastTickerKey);
    } catch { /* Selection still works without storage. */ }
  }, [ticker, lastTickerKey]);
  const [tab, setTab] = useState<Tab>("dashboard");
  // A page is created the first time it is opened and then kept, so it keeps its state; until
  // then it neither loads code nor requests data in the background.
  const [opened, setOpened] = useState<Set<Tab>>(() => new Set([tab]));
  useEffect(() => { setOpened(previous => previous.has(tab) ? previous : new Set(previous).add(tab)); }, [tab]);

  const [navigation, setNavigation] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshWarnings, setRefreshWarnings] = useState<string[]>([]);
  const [loadedNavigation, setLoadedNavigation] = useState(0);
  const [viewRevisions, setViewRevisions] = useState({ dashboard: 0, news: 0, watchlist: 0 });
  const snapshot = useCompanySnapshot(ticker, loadedNavigation);
  // On phones the menu is a sideways row; keep the current page in it visible. Only the row
  // scrolls, never the page, so opening a page from further down does not jump to the top.
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = navRef.current, active = nav?.querySelector<HTMLElement>("[aria-current=page]");
    if (nav && active && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = active.offsetLeft - nav.offsetLeft - 16;
  }, [tab]);

  function navigate(next: Tab, selected = ticker) {
    setTab(next);
    setTicker(selected);
    setNavigation(value => value + 1);
  }

  useEffect(() => {
    let active = true;
    setRefreshing(true);
    setRefreshWarnings([]);
    // Pages render stored data straight away. They reload only when the refresh actually fetched
    // something new; a refresh served entirely from cache changes nothing, so reloading would just
    // repeat every request.
    let fresh = false;
    api.refreshNavigation(tab === "clinical" || tab === "financials" ? "dashboard" : tab, ticker).then(result => {
      fresh = (result.results ?? []).some(source => source.cached !== true);
      if (active) setRefreshWarnings(result.warnings);
    }).catch(error => {
      if (active) setRefreshWarnings([`Unable to refresh sources: ${error.message}. Showing stored data.`]);
    }).finally(() => {
      if (active) {
        setRefreshing(false);
        if (!fresh) return;
        setLoadedNavigation(value => value + 1);
        const view = tab === "clinical" || tab === "financials" ? "dashboard" : tab;
        if (view !== "backtest") setViewRevisions(previous => ({ ...previous, [view]: previous[view] + 1 }));
      }
    });
    return () => { active = false; };
  }, [tab, ticker, navigation]);

  useEffect(() => {
    api.meta().then(setMeta).catch(() => setMeta(null));
  }, []);

  async function signOut() {
    if (!supabase) return;
    setSigningOut(true); setSignOutError(null);
    try {
      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error) throw error;
    } catch {
      setSignOutError("Unable to sign out. Please retry.");
    } finally { setSigningOut(false); }
  }

  const pills: Array<{ label: string; live: boolean }> = [
    { label: "SEC", live: meta?.provider === "sec_edgar" },
    { label: "Trials", live: meta?.catalyst_provider === "clinicaltrials" },
    { label: "Prices", live: meta?.market_provider === "twelve_data" },
    { label: "Analysts", live: meta?.analyst_provider === "fmp" },
    { label: "News", live: meta?.news_provider === "finnhub" },
  ];
  const live = pills.filter(p => p.live).map(p => p.label);
  const sample = meta ? pills.filter(p => !p.live).map(p => p.label) : [];

  return (
    <div className="min-h-screen bg-background text-on-surface">
      <aside className="app-sidebar fixed left-0 top-0 z-50 flex h-screen flex-col justify-between bg-surface-container-low p-5">
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
          <div className="mb-9 flex items-center gap-3 px-2 pt-2">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-on-primary" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><circle cx="12" cy="12" r="3" /><path d="M12 3v6M12 15v6M3 12h6M15 12h6" /></svg>
            </span>
            <div><p className="text-lg font-semibold tracking-tight">ValoreaX</p><p className="sidebar-caption whitespace-nowrap text-[11px] font-semibold uppercase tracking-[0.08em] text-on-surface-variant">Biotech Intelligence</p></div>
          </div>
          <nav ref={navRef} className="flex flex-col gap-1" aria-label="Main navigation">
            {NAV.map(n => <button key={n.tab} onClick={() => navigate(n.tab)} aria-current={tab === n.tab ? "page" : undefined}
              className={`flex items-center gap-3 rounded-full px-5 py-3 text-left text-sm ${tab === n.tab ? "bg-surface-container-highest font-semibold shadow-sm" : "text-on-surface-variant hover:bg-surface-container"}`}>
              <Icon name={n.icon} size="base" />{n.label}
            </button>)}
          </nav>
          <div className="ticker-list mt-8"><p className="mb-3 px-4 text-[11px] font-semibold uppercase tracking-widest text-on-surface-variant">Your research universe</p>
            <TickerSearch meta={meta} activeTicker={ticker} onSelect={selected => navigate(tab, selected)} refreshKey={loadedNavigation}
              onListChange={tickers => { if (ticker && !tickers.includes(ticker)) navigate(tab, null); }} />
          </div>
        </div>
        <div className="sidebar-bottom mt-5 space-y-5">
          <div className="flex items-center gap-3 px-1"><div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ink text-white"><Icon name="person" /></div>
            <div className="min-w-0 flex-1"><p className="truncate text-xs font-semibold" title={session.user.email}>{session.user.email}</p><button onClick={signOut} disabled={signingOut} className="mt-1 text-xs text-on-surface-variant hover:text-error">{signingOut ? "Signing out…" : "Sign out"}</button></div>
          </div>{signOutError && <ErrorNote message={signOutError} />}
        </div>
      </aside>
      <header className="app-header fixed right-0 top-0 z-40 flex h-14 items-center justify-between gap-4 border-b border-outline-variant/50 bg-surface-container-low/90 px-7 backdrop-blur-xl">
        <CompanyBar ticker={ticker} snapshot={snapshot} />
        <div className="ml-auto flex shrink-0 items-center gap-3">
          <span role="status" className={`hidden items-center gap-1.5 text-xs text-on-surface-variant md:flex ${refreshing ? "" : "invisible"}`}>
            <Icon name="progress_activity" size="xs" className="animate-spin" />{refreshing ? "Updating data…" : ""}
          </span>
          <button type="button" className="flex h-8 w-8 items-center justify-center rounded-full border border-outline-variant bg-surface shadow-sm hover:bg-surface-container sm:hidden" onClick={signOut} disabled={signingOut} aria-label="Sign out" title="Sign out"><Icon name="logout" /></button>
          <span className="hidden h-8 items-center gap-1.5 rounded-full bg-surface px-3 text-xs shadow-sm md:flex" title="Plutus, the research assistant, runs on Gemini"><Icon name="auto_awesome" size="xs" className="text-primary" />Plutus · Gemini</span>
          <button type="button" onClick={() => setDarkMode(value => !value)} aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"} title={darkMode ? "Switch to light mode" : "Switch to dark mode"} aria-pressed={darkMode} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-outline-variant bg-surface text-on-surface shadow-sm hover:bg-surface-container">
            <Icon name={darkMode ? "light_mode" : "dark_mode"} size="base" />
          </button>
        </div>
      </header>
      <main className="app-main min-h-screen px-5 pb-8 pt-20 lg:px-8">
        <div className="mx-auto max-w-[1600px] space-y-6">
          {refreshWarnings.map((warning, i) => <ErrorNote key={i} message={warning} />)}
          <div hidden={!(tab === "dashboard" || tab === "clinical" || tab === "financials")}>
            <Dashboard key={viewRevisions.dashboard} ticker={ticker} meta={meta} focus={tab === "clinical" || tab === "financials" ? tab : "dashboard"} snapshot={snapshot} onNavigate={navigate} />
          </div>
          <Suspense fallback={<Spinner label="Loading page…" />}>
            {opened.has("news") && <div hidden={tab !== "news"}><News key={viewRevisions.news} ticker={ticker} meta={meta} /></div>}
            {opened.has("watchlist") && <div hidden={tab !== "watchlist"}><Watchlist key={viewRevisions.watchlist} onOpen={selected => navigate("dashboard", selected)} /></div>}
            {opened.has("backtest") && <div hidden={tab !== "backtest"}><Backtest ticker={ticker} refreshKey={tab === "backtest" ? loadedNavigation : 0} /></div>}
          </Suspense>
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-outline-variant pt-5 text-[11px] text-on-surface-variant">
            <p>Educational research, not investment advice.</p>
            <p>{live.length > 0 && <>Live data: {live.join(", ")}</>}{live.length > 0 && sample.length > 0 && " · "}{sample.length > 0 && <span className="text-caution">Sample data: {sample.join(", ")}</span>}</p>
          </footer>
        </div>
      </main>
    </div>
  );
}
