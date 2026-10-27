import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError } from "../api/client";
import type { CatalystMatrixRow, Meta, NewsArticle, NewsMarker, NewsView } from "../types";
import { formatNumber, formatPrice, formatPct } from "../format";
import { monthTicks, niceValueAxis } from "../chartAxes";
import { scaleLinear } from "d3-scale";
import { ErrorNote, Icon, Spinner, TerminalPanel } from "../components/ui";

/** Critical and high are the impacts worth flagging; medium and low stay unlabelled. */
const NOTABLE_IMPACT = new Set(["critical", "high"]);

// "Positive" and "negative" describe tone, matching the dashboard; they are not price calls.
const TONE: Record<string, { text: string; icon: string; word: string }> = {
  bullish: { text: "text-primary", icon: "trending_up", word: "Positive" },
  bearish: { text: "text-error", icon: "trending_down", word: "Negative" },
  neutral: { text: "text-on-surface-variant", icon: "remove", word: "Neutral" },
};

const signedPct = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value * 100).toFixed(0)}%`;
const chip = (on: boolean) => `inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${on ? "bg-primary text-on-primary" : "bg-surface-container text-on-surface hover:bg-surface-container-high"}`;

function fmtTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function News({ ticker, meta }: { ticker: string | null; meta: Meta | null }) {
  const [view, setView] = useState<NewsView | null>(null);
  const [loading, setLoading] = useState(false);
  const [ingesting, setIngesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notableOnly, setNotableOnly] = useState(false);
  const [clinicalOnly, setClinicalOnly] = useState(false);

  const canIngest = meta?.news_provider === "finnhub" || meta?.news_provider === "mock";

  const load = useCallback(async (t: string) => {
    setLoading(true);
    setError(null);
    try {
      setView(await api.news(t));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setView(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (ticker) load(ticker);
    else setView(null);
  }, [ticker, load]);

  async function ingest() {
    if (!ticker) return;
    setIngesting(true);
    setError(null);
    try {
      setView(await api.ingestNews(ticker));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setIngesting(false);
    }
  }

  const all = view?.articles ?? [];
  const articles = useMemo(
    () => all.filter(a => (!notableOnly || NOTABLE_IMPACT.has(a.impact)) && (!clinicalOnly || a.is_clinical)),
    [all, notableOnly, clinicalOnly],
  );
  const notableCount = all.filter(a => NOTABLE_IMPACT.has(a.impact)).length;
  const latestArticleAt = all.reduce<string | null>((latest, article) =>
    article.published_at && (!latest || article.published_at > latest) ? article.published_at : latest, null);

  if (!ticker) {
    return (
      <div className="grid h-[60vh] place-items-center text-center text-on-surface-variant">
        <div className="flex flex-col items-center gap-3">
          <Icon name="article" className="text-4xl text-outline" size="base" />
          <p className="font-body-main text-lg text-on-surface">Select a company to see its news.</p>
          <p className="font-data-sm text-data-sm">Choose a ticker in the sidebar.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-5">
      {view && view.summary.total > 0 && <NewsSummary view={view} />}
      <div className="grid min-w-0 items-stretch gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <section className="relative min-h-0 min-w-0" data-vt="news">
          <TerminalPanel
            className="h-[720px] lg:absolute lg:inset-0 lg:h-full"
            // `relative` keeps visually hidden link text inside the scroll area, not the page.
            bodyClassName="relative flex-1 min-h-0 overflow-y-auto overscroll-contain"
            title={<span className="flex flex-col">
              News
              <span className="text-xs font-normal text-on-surface-variant">{all.length ? `${all.length} article${all.length === 1 ? "" : "s"}${latestArticleAt ? ` · latest ${fmtTime(latestArticleAt)}` : ""}` : "No articles yet"}</span>
            </span>}
            action={
              <button
                type="button"
                onClick={ingest}
                disabled={!canIngest || ingesting}
                title={canIngest ? `Fetch the latest articles (${meta?.news_provider})` : "No news provider is configured"}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-outline-variant px-3 text-xs font-medium text-on-surface hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Icon name={ingesting ? "progress_activity" : "refresh"} size="sm" className={ingesting ? "animate-spin" : ""} />
                {ingesting ? "Fetching…" : "Refresh"}
              </button>
            }
          >
            {all.length > 0 && <div className="sticky top-0 z-10 flex flex-wrap gap-2 border-b border-outline-variant/60 bg-surface px-4 py-3" role="group" aria-label="Filter articles">
              <button type="button" aria-pressed={clinicalOnly} onClick={() => setClinicalOnly(v => !v)} className={chip(clinicalOnly)}>Clinical <span className="font-mono">{view?.summary.clinical ?? 0}</span></button>
              <button type="button" aria-pressed={notableOnly} onClick={() => setNotableOnly(v => !v)} className={chip(notableOnly)}>High impact <span className="font-mono">{notableCount}</span></button>
            </div>}
            {error && <div className="p-4"><ErrorNote message={error} /></div>}
            {loading && !view ? (
              <Spinner label="Loading news…" />
            ) : articles.length > 0 ? (
              articles.map(a => <NewsCard key={a.id} a={a} />)
            ) : (
              <div className="grid h-full min-h-48 place-items-center px-6 text-center text-sm text-on-surface-variant">
                {all.length > 0 ? <div className="space-y-3">
                  <p>No articles match these filters.</p>
                  <button type="button" className="text-sm font-medium text-primary hover:underline" onClick={() => { setClinicalOnly(false); setNotableOnly(false); }}>Show all articles</button>
                </div> : canIngest
                  ? <p>No news stored for {ticker} yet. Select Refresh to fetch recent articles.</p>
                  : <p>No news provider is configured, so articles can’t be fetched.</p>}
              </div>
            )}
          </TerminalPanel>
        </section>

        <section className="flex min-w-0 flex-col gap-5">
          <ReactionChart view={view} loading={loading} />
          <CatalystMatrix rows={view?.catalyst_matrix ?? []} />
        </section>
      </div>
    </div>
  );
}

/** One line of context for the whole page: how much news, its tone, what it is about. */
function NewsSummary({ view }: { view: NewsView }) {
  const s = view.summary;
  return <section aria-label="News summary" className="space-y-2">
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-2xl border border-outline-variant/60 bg-surface px-5 py-3 text-sm shadow-sm">
      <p className="flex flex-wrap items-baseline gap-x-3"><span><strong className="font-mono">{s.total}</strong> articles</span>
        <span className="text-primary">{s.bullish} positive</span><span className="text-error">{s.bearish} negative</span><span className="text-on-surface-variant">{s.neutral} neutral</span></p>
      {/* Plain text, not pills: topics describe the coverage and are not filters. */}
      {view.trending_topics.length > 0 && <p className="text-xs text-on-surface-variant">Topics: {view.trending_topics.slice(0, 5).map((t, i) => <span key={t.topic}>{i > 0 && ", "}<span className="text-on-surface">{t.topic}</span> <span className="font-mono">{t.count}</span></span>)}</p>}
      {view.sector_sentiment.map(sector => <p key={sector.sector} className="text-xs text-on-surface-variant">{sector.sector} news tone <span className={`font-mono ${sector.avg_score >= 0 ? "text-primary" : "text-error"}`}>{signedPct(sector.avg_score)}</span></p>)}
    </div>
    <p className="px-1 text-[11px] text-on-surface-variant">Tone, impact and clinical tags are keyword estimates, not verified. News shown next to prices does not mean it caused a move.</p>
  </section>;
}

function NewsCard({ a }: { a: NewsArticle }) {
  const tone = TONE[a.sentiment.label] ?? TONE.neutral;
  const notable = NOTABLE_IMPACT.has(a.impact);
  return (
    <article className="border-b border-outline-variant/60 px-4 py-4 transition-colors hover:bg-surface-container-low">
      <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-on-surface-variant">
        <time dateTime={a.published_at ?? undefined}>{fmtTime(a.published_at)}</time>
        {a.source && <span>· {a.source}</span>}
        {a.is_clinical && <span className="text-primary" title={`Clinical relevance ${(a.clinical_relevance * 100).toFixed(0)}% (keyword estimate)`}>· Clinical</span>}
        {notable && <span className={a.impact === "critical" ? "font-medium text-error" : "font-medium text-caution"}>· {a.impact === "critical" ? "Critical" : "High"} impact</span>}
      </p>
      <h3 className="mt-1 text-[15px] font-semibold leading-snug text-on-surface">
        {a.url ? <a href={a.url} target="_blank" rel="noopener noreferrer" className="hover:text-primary hover:underline">{a.headline}<span className="sr-only"> (opens in a new tab)</span></a> : a.headline}
      </h3>
      {a.summary && <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-on-surface-variant">{a.summary}</p>}
      <p className={`mt-2 flex flex-wrap items-center gap-1 text-xs ${tone.text}`} title={`${a.sentiment.method === "heuristic" ? "Keyword estimate" : "Provider score"} · ${a.sentiment.score}`}>
        <Icon name={tone.icon} size="xs" />{tone.word}
        {a.tags.slice(0, 2).map(t => <span key={t} className="text-on-surface-variant">· {t}</span>)}
      </p>
    </article>
  );
}

function ReactionChart({ view, loading }: { view: NewsView | null; loading: boolean }) {
  const series = view?.price_series ?? [];
  const markers = view?.markers ?? [];
  const last = series.length ? series[series.length - 1].close : null;
  const first = series.length ? series[0].close : null;
  const chg = last !== null && first ? last / first - 1 : null;
  const since = series.length ? new Date(`${series[0].date}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : null;

  return (
    <TerminalPanel
      bodyClassName="flex-1 min-h-0 px-5 pb-5"
      title="Price and news events"
      action={
        last !== null ? (
          <span className="flex items-baseline gap-2 font-data-sm text-data-sm">
            <span className="text-on-surface">{formatPrice(last)}</span>
            {chg !== null && <span className={chg >= 0 ? "text-primary" : "text-error"}>{chg >= 0 ? "+" : "−"}{formatPct(Math.abs(chg))} since {since}</span>}
          </span>
        ) : undefined
      }
    >
      {loading && !view ? (
        <Spinner label="Loading prices…" />
      ) : series.length < 2 ? (
        <p className="py-10 text-center text-sm text-on-surface-variant">
          No price history stored for this company yet, so there is nothing to chart.
        </p>
      ) : (
        <ChartSvg key={view?.company.ticker} series={series} markers={markers} />
      )}
    </TerminalPanel>
  );
}

// A wide, short plot: the line and its event dots carry the story, not the height.
const CHART = { width: 720, height: 330, top: 16, bottom: 286, right: 700, labels: 312 };

function ChartSvg({
  series,
  markers,
}: {
  series: Array<{ date: string; close: number }>;
  markers: NewsMarker[];
}) {
  const [active, setActive] = useState<number | null>(null);
  const n = series.length;
  const min = Math.min(...series.map(p => p.close));
  const max = Math.max(...series.map(p => p.close));
  const padding = (max - min) * .05 || Math.max(Math.abs(max) * .02, 1);
  const { scale: y, ticks, decimals } = niceValueAxis(min - padding, max + padding, [CHART.bottom, CHART.top]);
  const axisLabel = (v: number) => `$${formatNumber(v, decimals)}`;
  const left = Math.max(56, ...ticks.map(v => axisLabel(v).length * 7 + 12));
  // One step per trading day, so weekends and holidays leave no gaps in the line.
  const x = scaleLinear().domain([0, n - 1]).range([left, CHART.right]);
  const line = series.map((p, i) => `${x(i)},${y(p.close)}`).join(" ");
  // Group coincident events so no news item hides another dot on the same day.
  const groups = new Map<number, NewsMarker[]>();
  for (const marker of markers) {
    if (marker.date < series[0].date || marker.date > series[n - 1].date) continue;
    let i = 0;
    for (let j = 1; j < n && series[j].date <= marker.date; j++) i = j;
    groups.set(i, [...(groups.get(i) ?? []), marker]);
  }
  const selected = active === null ? [] : groups.get(active) ?? [];
  const shortDate = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString(undefined, {month: "short", day: "numeric"});
  return <div className="w-full min-w-0">
    <div className="mb-2 flex flex-wrap items-center gap-4 text-xs text-on-surface-variant">
      <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded-full bg-primary" aria-hidden="true" />Daily close</span>
      <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-secondary" aria-hidden="true" />News</span>
      <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-caution" aria-hidden="true" />Catalyst</span>
    </div>
    <svg viewBox={`0 0 ${CHART.width} ${CHART.height}`} className="w-full" aria-label="Daily closing prices with news and catalyst markers">
      {ticks.map(value => <g key={value}><line x1={left} x2={CHART.right} y1={y(value)} y2={y(value)} stroke="currentColor" className="text-outline-variant" strokeDasharray="3 5" /><text x={left - 8} y={y(value)+4} textAnchor="end" fill="currentColor" className="text-on-surface-variant" fontSize="11">{axisLabel(value)}</text></g>)}
      <polyline points={line} fill="none" stroke="currentColor" className="text-primary" strokeWidth="2.5" strokeLinejoin="round" />
      {monthTicks(series.map(p => p.date)).map(t => <text key={t.index} x={x(t.index)} y={CHART.labels} textAnchor={t.anchor} fill="currentColor" className="text-on-surface-variant" fontSize="11">{t.label}</text>)}
      {[...groups].map(([i, events]) => <g key={i} role="button" tabIndex={0}
        aria-label={`${shortDate(series[i].date)}: ${events.length} event${events.length === 1 ? "" : "s"}. ${events.map(m => m.label).join(". ")}`}
        onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onClick={() => setActive(i)}
        onKeyDown={event => { if (event.key === "Enter" || event.key === " ") {event.preventDefault(); setActive(i);} if(event.key === "Escape") setActive(null); }}
        className="cursor-pointer outline-none group">
        {active === i && <line x1={x(i)} x2={x(i)} y1={CHART.top} y2={CHART.bottom} stroke="currentColor" className="text-outline" strokeDasharray="4 4" />}
        <circle cx={x(i)} cy={y(series[i].close)} r="14" fill="transparent" />
        <circle cx={x(i)} cy={y(series[i].close)} r={active === i ? 8 : 6} fill="currentColor" className={`${events.some(m => m.kind !== "catalyst") ? "text-secondary" : "text-caution"} group-focus:stroke-current`} stroke="rgb(var(--color-surface))" strokeWidth="2" />
        <title>{events.map(m => m.label).join("\n")}</title>
      </g>)}
    </svg>
    {groups.size > 0 ? <div className="mt-3 max-h-36 overflow-y-auto overscroll-contain rounded-xl bg-surface-container-low p-3 text-xs" aria-live="polite">
      {active !== null && selected.length ? <><p className="mb-2 font-semibold">{shortDate(series[active].date)} · close {formatPrice(series[active].close)}</p><ul className="space-y-2">{selected.map((m, i) => <li key={i}><p className="font-medium">{m.label}</p><p className="mt-0.5 text-on-surface-variant">{m.kind === "catalyst" ? "Clinical catalyst" : "News"} · {m.date}</p></li>)}</ul></>
        : <p className="text-on-surface-variant">Select a dot to see that day’s events.</p>}
    </div> : <p className="mt-3 text-xs text-on-surface-variant">No news or catalyst events fall in this price window.</p>}
  </div>;
}

function CatalystMatrix({ rows }: { rows: CatalystMatrixRow[] }) {
  return (
    <TerminalPanel
      className="max-h-[320px]"
      bodyClassName="flex-1 min-h-0 overflow-auto overscroll-contain p-0"
      title="News by pipeline asset"
    >
      {rows.length === 0 ? (
        <p className="px-6 pb-6 text-sm text-on-surface-variant">
          No pipeline assets to match news against yet. Fetch trials on the Clinical Pipeline page.
        </p>
      ) : (
        <table className="w-full min-w-[480px] text-left">
          <thead className="sticky top-0 border-b border-outline-variant bg-surface text-xs text-on-surface-variant">
            <tr>
              <th className="px-4 py-2 font-medium">Asset</th>
              <th className="px-3 py-2 font-medium">Indication</th>
              <th className="px-3 py-2 text-right font-medium">Articles</th>
              <th className="px-3 py-2 text-right font-medium">Tone</th>
              <th className="px-4 py-2 text-right font-medium">Match confidence</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-outline-variant/60 font-data-tabular text-data-tabular">
            {rows.map((r) => (
              <tr key={r.asset} className="hover:bg-surface-container-low">
                <td className="max-w-[180px] truncate px-4 py-2.5 text-on-surface" title={r.match_terms.length ? `Matched on: ${r.match_terms.join(", ")}` : r.asset}>{r.asset}</td>
                <td className="max-w-[160px] truncate px-3 py-2.5 text-on-surface-variant">{r.indication ?? "—"}</td>
                <td className="px-3 py-2.5 text-right text-on-surface">{r.news_volume}</td>
                <td className={`px-3 py-2.5 text-right ${r.sentiment_score > 0 ? "text-primary" : r.sentiment_score < 0 ? "text-error" : "text-on-surface-variant"}`}>{signedPct(r.sentiment_score)}</td>
                <td className="px-4 py-2.5 text-right capitalize text-on-surface-variant">{r.confidence}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </TerminalPanel>
  );
}
