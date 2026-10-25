import { Icon } from "./ui";

type IssueKind = "limit" | "access" | "coverage" | "connection" | "other";

function issueKind(message: string): IssueKind {
  if (/API limit|rate limit|too many requests/i.test(message)) return "limit";
  if (/API key|plan does not allow|plan access/i.test(message)) return "access";
  if (/no historical prices|no historical closing prices|does not cover|shared prices|two trading sessions|gap longer/i.test(message)) return "coverage";
  if (/timed out|could not connect|connectivity/i.test(message)) return "connection";
  return "other";
}

const issueCopy: Record<IssueKind, { title: string; next: string; retry: boolean }> = {
  limit: {
    title: "Market data is at its request limit",
    next: "Wait until the next minute, then retry. Your dates and amount are saved.",
    retry: true,
  },
  access: {
    title: "Historical data access needs attention",
    next: "The ValoreaX administrator needs to check the market data connection.",
    retry: false,
  },
  coverage: {
    title: "These dates have no usable price history",
    next: "Choose dates within the stock's trading history, then run the simulation again.",
    retry: false,
  },
  connection: {
    title: "The market feed did not respond",
    next: "Your dates and amount are saved. Try again shortly.",
    retry: true,
  },
  other: {
    title: "The simulation could not start",
    next: "Review your dates and try again. Your inputs are saved.",
    retry: true,
  },
};

export default function BacktestIssue({ message, onRetry, busy = false }: {
  message: string;
  onRetry: () => void;
  busy?: boolean;
}) {
  const kind = issueKind(message);
  const copy = issueCopy[kind];
  return (
    <div role="alert" className="flex min-h-80 flex-col justify-center py-5">
      <div className="mb-4 flex items-center gap-2 text-sm font-medium text-error">
        <span aria-hidden="true"><Icon name={kind === "limit" ? "schedule" : "error_outline"} size="sm" /></span>
        <span>Simulation paused</span>
      </div>
      <h3 className="max-w-xl text-xl font-semibold leading-snug text-on-surface sm:text-2xl">{copy.title}</h3>
      <p className="mt-3 max-w-xl text-sm leading-relaxed text-on-surface-variant">{message}</p>
      <p className="mt-2 max-w-xl text-sm leading-relaxed text-on-surface-variant">{copy.next}</p>
      {copy.retry && (
        <button type="button" onClick={onRetry} disabled={busy} aria-busy={busy}
          className="mt-6 inline-flex min-h-11 w-fit items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-on-primary hover:bg-primary/90 active:translate-y-px focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-55 disabled:transform-none">
          <span aria-hidden="true"><Icon name="refresh" size="sm" /></span>{busy ? "Retrying simulation…" : "Retry simulation"}
        </button>
      )}
    </div>
  );
}
