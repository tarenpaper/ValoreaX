import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import type { Catalyst, CompanySummary, NewsView } from "../types";

export interface CompanySnapshot {
  ticker: string;
  summary: CompanySummary | null;
  summaryError: string | null;
  /** Stored news and prices; null when the read failed, so cards say so rather than guess. */
  news: NewsView | null;
  catalysts: Catalyst[] | null;
}

/**
 * The stored reads that the company bar and the dashboard's KPI strip share, so the page
 * makes them once. Each read fails on its own: a missing news view never hides the summary.
 */
export function useCompanySnapshot(ticker: string | null, revision: number) {
  const [snapshot, setSnapshot] = useState<CompanySnapshot | null>(null);
  useEffect(() => {
    if (!ticker) { setSnapshot(null); return; }
    let active = true;
    Promise.allSettled([api.summary(ticker), api.news(ticker), api.listCatalysts(ticker)]).then(([summary, news, catalysts]) => {
      if (!active) return;
      setSnapshot({
        ticker,
        summary: summary.status === "fulfilled" ? summary.value : null,
        summaryError: summary.status === "rejected" ? (summary.reason instanceof ApiError ? summary.reason.message : String(summary.reason)) : null,
        news: news.status === "fulfilled" ? news.value : null,
        catalysts: catalysts.status === "fulfilled" ? catalysts.value.catalysts : null,
      });
    });
    return () => { active = false; };
  }, [ticker, revision]);
  // A snapshot for the previous company is never shown against the new one.
  return snapshot?.ticker === ticker ? snapshot : null;
}

/** Latest close and its change from the close before, from the stored daily series. */
export function lastClose(news: NewsView | null) {
  const series = news?.price_series ?? [];
  if (!series.length) return null;
  const last = series[series.length - 1];
  const previous = series.length > 1 ? series[series.length - 2].close : null;
  return { close: last.close, date: last.date, change: previous ? last.close / previous - 1 : null };
}

/** The earliest catalyst still ahead of today, by expected date. */
export function nextCatalyst(catalysts: Catalyst[] | null, today = new Date().toISOString().slice(0, 10)) {
  return (catalysts ?? [])
    .filter(c => !c.actual_date && c.expected_date && c.expected_date >= today)
    .sort((a, b) => (a.expected_date ?? "").localeCompare(b.expected_date ?? ""))[0] ?? null;
}
