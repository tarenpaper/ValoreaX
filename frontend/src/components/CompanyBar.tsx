import { formatPct, formatPrice } from "../format";
import { Icon } from "./ui";
import { lastClose, type CompanySnapshot } from "./companySnapshot";

/** The company in view, held in the app header on every page: who it is and where it trades. */
export default function CompanyBar({ ticker, snapshot }: { ticker: string | null; snapshot: CompanySnapshot | null }) {
  if (!ticker) return <p className="truncate text-sm text-on-surface-variant">Select a company to begin</p>;
  const company = snapshot?.summary?.company;
  const price = lastClose(snapshot?.news ?? null);
  const up = (price?.change ?? 0) >= 0;
  return <div className="company-bar flex min-w-0 items-center gap-3" aria-label="Company in view">
    <span className="shrink-0 rounded-full bg-surface px-3 py-1 font-mono text-xs font-semibold shadow-sm">
      {company?.exchange ? <span className="text-on-surface-variant">{company.exchange.toUpperCase()}:</span> : null}{ticker}
    </span>
    {/* On a phone the price matters more than the name, which the ticker already identifies. */}
    <span className="hidden min-w-0 truncate text-sm font-semibold sm:block" title={company?.name}>{company?.name ?? (snapshot ? "" : "Loading…")}</span>
    {price && <span className="flex shrink-0 items-center gap-2" title={`Close on ${price.date}`}>
      <span className="font-mono text-sm tabular-nums">{formatPrice(price.close)}</span>
      {price.change != null && <span className={`flex items-center font-mono text-xs tabular-nums ${up ? "text-primary" : "text-error"}`}><Icon name={up ? "arrow_drop_up" : "arrow_drop_down"} size="base" /><span className="sr-only">{up ? "up" : "down"} </span>{formatPct(Math.abs(price.change), 2)}</span>}
      <span className="hidden text-[11px] text-on-surface-variant lg:inline">Close {price.date}</span>
    </span>}
    {company && company.source !== "sec_edgar" && <span className="hidden shrink-0 text-[11px] text-caution md:inline">Sample company</span>}
  </div>;
}
