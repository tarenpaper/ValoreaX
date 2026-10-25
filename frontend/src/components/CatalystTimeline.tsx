import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import type { Catalyst } from "../types";
import { ErrorNote, Icon, Spinner, TerminalPanel } from "./ui";

const OUTCOMES = ["pending", "positive", "negative", "mixed", "withdrawn"];

const OUTCOME_STYLE: Record<string, string> = {
  positive: "border-primary/50 bg-primary/20 text-primary",
  negative: "border-error/50 bg-error/20 text-error",
  mixed: "border-caution/50 bg-caution/10 text-caution",
  withdrawn: "border-outline-variant bg-surface-container text-on-surface-variant",
  pending: "border-outline-variant bg-surface-container text-on-surface-variant",
};

const DOT: Record<string, string> = {
  positive: "bg-primary",
  negative: "bg-error",
  mixed: "bg-caution",
  withdrawn: "bg-outline-variant",
  pending: "bg-outline-variant",
};

export default function CatalystTimeline({
  ticker,
  catalystProvider,
  className = "",
}: {
  ticker: string;
  catalystProvider: string | null;
  className?: string;
}) {
  const [items, setItems] = useState<Catalyst[]>([]);
  const [ingesting, setIngesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const canIngest = catalystProvider === "clinicaltrials" || catalystProvider === "mock";

  const refresh = useCallback(async (t: string) => {
    setLoading(true);
    try {
      setItems((await api.listCatalysts(t)).catalysts);
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh(ticker);
  }, [ticker, refresh]);

  async function ingest() {
    setIngesting(true);
    setError(null);
    try {
      await api.ingestCatalysts(ticker);
      await refresh(ticker);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setIngesting(false);
    }
  }

  async function setOutcome(c: Catalyst, outcome: string) {
    try {
      setError(null);
      await api.updateCatalyst(c.id, { outcome });
      await refresh(ticker);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  const sorted = [...items].sort((a, b) =>
    (b.actual_date ?? b.expected_date ?? "").localeCompare(a.actual_date ?? a.expected_date ?? ""),
  );

  return (
    <TerminalPanel
      title="Clinical catalysts"
      className={className}
      bodyClassName="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 relative"
      action={
        <button
          type="button"
          onClick={ingest}
          disabled={!canIngest || ingesting}
          title={canIngest ? `Fetch trials (${catalystProvider})` : "Set CATALYST_PROVIDER to enable"}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-outline-variant px-3 text-xs font-medium text-on-surface hover:border-primary hover:text-primary active:bg-surface-container disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Icon name={ingesting ? "progress_activity" : "download"} size="sm" className={ingesting ? "animate-spin" : ""} />
          {ingesting ? "Fetching…" : "Fetch trials"}
        </button>
      }
    >
      {error && <ErrorNote message={error} />}
      {loading && items.length === 0 ? (
        <Spinner label="Loading catalysts…" />
      ) : sorted.length === 0 ? (
        <p className="grid h-full place-items-center text-center font-data-sm text-data-sm text-on-surface-variant">
          {canIngest ? "No catalysts yet. Fetch trials to build the timeline." : "No catalysts. Enable a provider to fetch."}
        </p>
      ) : (
        <div className="relative">
          <div className="absolute bottom-2 left-[39px] top-2 w-[1px] bg-outline-variant" />
          <div className="flex flex-col gap-4">
            {sorted.map((c) => {
              const dated = c.actual_date ?? c.expected_date;
              const resolved = !!c.actual_date;
              const highlight = c.outcome === "positive";
              return (
                <div key={c.id} className="flex items-start gap-4">
                  <div className="w-12 pt-0.5 text-right">
                    <span className="block text-[11px] text-on-surface-variant">
                      {dated ?? "TBD"}
                    </span>
                    <span className="text-[10px] text-on-surface-variant">{resolved ? "Actual" : "Est."}</span>
                  </div>
                  <div className={`mt-1.5 h-[7px] w-[7px] shrink-0 rounded-full border border-surface ${DOT[c.outcome]}`} />
                  <div
                    className={`min-w-0 flex-1 break-words rounded-sm border p-2 ${
                      highlight ? "border-primary/30 bg-primary/5" : "border-outline-variant bg-surface"
                    }`}
                  >
                    <div className="mb-1 flex items-start justify-between gap-2">
                      <span className={`text-xs font-semibold ${highlight ? "text-primary" : "text-on-surface"}`}>
                        {c.drug_program}
                      </span>
                      <select
                        aria-label={`Outcome for ${c.drug_program}`}
                        value={c.outcome}
                        onChange={(e) => setOutcome(c, e.target.value)}
                        className={`max-w-[120px] rounded border px-1.5 py-1 text-xs capitalize focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${OUTCOME_STYLE[c.outcome]}`}
                      >
                        {OUTCOMES.map((o) => (
                          <option key={o} value={o} className="bg-surface text-on-surface">
                            {o}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="mb-1 text-xs leading-relaxed text-on-surface-variant">
                      {c.event_type.replace(/_/g, " ")}
                      {c.trial_phase ? `, ${c.trial_phase}` : ""}
                      {c.indication ? `: ${c.indication}` : ""}
                    </div>
                    {c.source_url && (
                      <a
                        href={c.source_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-block rounded border border-outline-variant bg-surface-container px-1.5 py-0.5 text-xs text-on-surface-variant hover:text-primary"
                      >
                        {c.external_id ?? "Source record"}
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </TerminalPanel>
  );
}
