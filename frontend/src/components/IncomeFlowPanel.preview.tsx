/** Development-only state gallery; data is supplied by the preview host, never invented. */
import { useState } from "react";
import type { IncomeFlowResponse } from "../types";
import { IncomeFlowContent, IncomeFlowLoading } from "./IncomeFlowPanel";
import { ErrorNote } from "./ui";

export default function IncomeFlowPreview({ data }: { data: IncomeFlowResponse }) {
  const [state, setState] = useState("ready");
  const states = ["ready", "hover", "focus", "active", "disabled", "loading", "error", "empty"];
  return <>
    <nav className="mb-6 flex flex-wrap items-center gap-4 text-sm" aria-label="Preview controls">
      <label>Preview state <select value={state} onChange={e => setState(e.target.value)} className="ml-2 border border-outline-variant bg-surface p-2">{states.map(s => <option key={s}>{s}</option>)}</select></label>
      <button type="button" onClick={() => document.documentElement.classList.toggle("dark")}>Toggle dark mode</button>
    </nav>
    <section className={`terminal-panel income-flow-panel income-flow-preview-${state} min-w-0 overflow-hidden border border-outline-variant/50 text-on-surface`} aria-label="Revenue to net income">
      {state === "loading" ? <IncomeFlowLoading /> : state === "error" ? <div className="income-flow-empty"><h2>From revenue to net income</h2><ErrorNote message="Preview: the income statement request failed." /><button type="button" className="income-flow-retry" onClick={() => setState("ready")}>Retry income statement</button></div>
        : <fieldset disabled={state === "disabled"}><IncomeFlowContent key={state} data={state === "empty" ? { ...data, periods: [] } : data} /></fieldset>}
    </section>
  </>;
}
