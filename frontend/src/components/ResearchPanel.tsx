import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { DcfAssumptions, ResearchResponse } from "../types";
import { ErrorNote, Icon, Spinner } from "./ui";

/** Citation chips that scroll to their evidence record and expand every enclosing <details>. */
function EvidenceRefs({ ticker, ids }: { ticker: string; ids: string[] }) {
  return <span className="ml-2 inline-flex gap-1">{ids.map(id => <a className="text-primary hover:underline" href={`#research-${ticker}-${id}`} onClick={() => {
    let node: HTMLElement | null = document.getElementById(`research-${ticker}-${id}`);
    while (node) { if (node instanceof HTMLDetailsElement) node.open = true; node = node.parentElement; }
  }} key={id}>[{id}]</a>)}</span>;
}

export default function ResearchPanel({ ticker, revision = 0, discountRate = null, dcfAssumptions, scope = "company" }: { ticker: string; revision?: number; discountRate?: number | null; dcfAssumptions?: DcfAssumptions; scope?: "company" | "clinical" }) {
  const clinical = scope === "clinical";
  const citationKey = `${scope}-${ticker}`;
  const [question, setQuestion] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [asked, setAsked] = useState(false);
  const [result, setResult] = useState<ResearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setAsked(false);
    setResult(null);
    setError(null);
    setQuestion("");
    setSubmitted("");
  }, [ticker, scope]);

  // Gemini only runs after the user asks (or retries). An empty mount used to
  // fire a 60–300s call that blocked the dashboard and raced the valuation panel.
  useEffect(() => {
    if (!asked) return;
    let active = true;
    setResult(null); setError(null);
    api.research(ticker, submitted, scope, discountRate, dcfAssumptions)
      .then(data => { if (active) setResult(data); })
      .catch(err => { if (active) setError(err instanceof Error ? err.message : "Research unavailable."); });
    return () => { active = false; };
  }, [asked, ticker, attempt, submitted, revision, scope, discountRate, dcfAssumptions]);

  function ask(event: React.FormEvent) {
    event.preventDefault();
    setSubmitted(question.trim());
    setAsked(true);
    setAttempt(value => value + 1);
  }

  const pending = asked && !result && !error;

  return <section className="min-w-0 rounded-3xl border border-outline-variant/60 bg-surface p-5 sm:p-6" aria-labelledby={`research-heading-${citationKey}`}>
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-xs font-medium text-primary"><Icon name="auto_awesome" size="sm" /><span>Research assistant</span></div>
        <h2 id={`research-heading-${citationKey}`} className="mt-2 font-editorial text-2xl leading-tight text-on-surface">{clinical ? "Plutus clinical insights" : "Ask Plutus"}</h2>
        <p className="mt-1 text-sm leading-relaxed text-on-surface-variant">{clinical ? "Explore trial results, design, and open questions." : "Explore the evidence behind this company’s outlook."}</p>
      </div>
      <span className="rounded-full border border-outline-variant px-2.5 py-1 text-xs text-on-surface-variant">Gemini</span>
    </header>

    <form className="mt-5 space-y-3" onSubmit={ask}>
      <label htmlFor={`research-question-${citationKey}`} className="block text-xs font-medium text-on-surface">Your question</label>
      <textarea id={`research-question-${citationKey}`} rows={2} maxLength={1000} value={question} onChange={event => setQuestion(event.target.value)} placeholder={clinical ? `Ask about ${ticker} endpoints, safety, or trial design…` : `Ask about ${ticker} financials, risks, or clinical catalysts…`} className="block w-full resize-y rounded-xl border border-outline-variant bg-surface-container-low px-3 py-2.5 text-sm text-on-surface placeholder:text-on-surface-variant focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-on-surface-variant">Runs only when you ask</span>
        <button type="submit" disabled={pending || result?.status === "needs_setup"} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-full bg-ink px-4 py-2 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40">{pending ? "Analyzing…" : "Analyze evidence"}<Icon name="arrow_forward" size="sm" /></button>
      </div>
    </form>
    {!asked && <div className="mt-5 flex flex-wrap gap-2" aria-label="Suggested questions">{(clinical ? ["Explain the trial endpoints", "Are results posted?", "What safety gaps matter?"] : ["What are the main risks?", "Assess the cash position", "Explain the analyst outlook"]).map(prompt => <button type="button" key={prompt} onClick={() => setQuestion(prompt)} className="rounded-full border border-outline-variant px-3 py-1.5 text-xs text-on-surface-variant hover:border-primary hover:text-primary">{prompt}</button>)}</div>}

    {(asked || error) && <div className="mt-6 border-t border-outline-variant pt-5" aria-live="polite">
      {pending && <Spinner label={clinical ? "Plutus is reviewing clinical evidence…" : "Gemini is analyzing the company evidence…"} />}
      {error && <><ErrorNote message={error} /><button type="button" className="mt-3 text-sm font-medium text-primary hover:underline" onClick={() => { setAsked(true); setAttempt(v => v + 1); }}>Retry analysis</button></>}
      {result?.status === "needs_setup" && <p className="text-sm text-on-surface-variant">Gemini research is not connected yet. Configure the backend Gemini key to enable evidence-based insights.</p>}
      {result?.status === "ready" && <div className="space-y-5 text-sm leading-relaxed">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold capitalize text-primary">{result.outlook.replaceAll("_", " ")} {clinical ? "clinical evidence" : "outlook"}</span>
          <span className="text-on-surface-variant">{new Date(result.generated_at).toLocaleString()}{result.cached ? " (cached)" : ""}</span>
        </div>
        <div><h3 className="text-xs font-semibold text-on-surface-variant">Research synthesis</h3><p className="mt-2 font-editorial text-xl leading-relaxed text-on-surface">{result.summary}</p></div>
        <div className="grid gap-5 border-t border-outline-variant pt-5 md:grid-cols-2 xl:grid-cols-1">
          {([[clinical ? "What the evidence tells us" : "Supporting factors", result.drivers], [clinical ? "Safety and study limitations" : "Risks and counterpoints", result.risks]] as const).map(([title, points]) => <div key={title}>
            <h3 className="mb-2 font-semibold text-on-surface">{title}</h3>
            <ul className="list-disc space-y-2 pl-5 text-on-surface-variant">{points.map((point, i) => <li key={i}>{point.text}<EvidenceRefs ticker={citationKey} ids={point.evidence_ids} /></li>)}</ul>
            {!points.length && <p className="text-on-surface-variant">Insufficient evidence to identify factors.</p>}
          </div>)}
        </div>
        {result.tensions.length > 0 && <div className="border-t border-outline-variant pt-5">
          <h3 className="font-semibold text-on-surface">{clinical ? "Unanswered clinical questions" : "Model tensions"}</h3>
          <p className="mt-1 text-xs text-on-surface-variant">{clinical ? "What the available studies cannot yet establish." : "Where valuation and signal outputs disagree with the rest of the evidence. These are challenges to the models, not a recommendation."}</p>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-on-surface-variant">{result.tensions.map((point, i) => <li key={i}>{point.text}<EvidenceRefs ticker={citationKey} ids={point.evidence_ids} /></li>)}</ul>
        </div>}
        {result.limitations.length > 0 && <div className="border-t border-outline-variant pt-5"><h3 className="font-semibold text-on-surface">Data limitations</h3><ul className="mt-2 list-disc space-y-1 pl-5 text-on-surface-variant">{result.limitations.map((item, i) => <li key={i}>{item}</li>)}</ul></div>}
        <details className="border-t border-outline-variant pt-4"><summary className="cursor-pointer text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">Inspect evidence used ({result.evidence.length} records)</summary>
          <div className="mt-3 space-y-2">{result.evidence.map(item => <details id={`research-${citationKey}-${item.id}`} key={item.id} className="border-b border-outline-variant py-2"><summary className="cursor-pointer text-on-surface">[{item.id}] {item.label}</summary><pre className="mt-2 whitespace-pre-wrap break-words text-xs text-on-surface-variant">{JSON.stringify(item.data, null, 2)}</pre></details>)}</div>
        </details>
        <p className="text-xs text-on-surface-variant">{clinical ? "AI interpretation, not medical or investment advice. Registry milestones do not establish treatment benefit or safety. Check the cited trial records; missing results remain unknown." : "AI-generated interpretation of the displayed evidence. It can make mistakes; evidence references do not guarantee factual accuracy. The valuation and signal shown here remain separate deterministic calculations — Gemini examines them, it does not produce the recommendation."}</p>
      </div>}
    </div>}
  </section>;
}
