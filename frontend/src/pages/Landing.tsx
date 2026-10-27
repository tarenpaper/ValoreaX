import { useState } from "react";
import { Icon } from "../components/ui";
import "./landing.css";

/**
 * The hero shows what ValoreaX actually produces: a company valued one drug at a time, each
 * line labelled with where its number came from. It is a made-up company with made-up figures,
 * and says so; no real data appears before sign-in.
 */
const EXAMPLE = [
  { name: "Drug A", detail: "Marketed · 10-K product revenue", source: "SEC", value: 1.42 },
  { name: "Drug B", detail: "Phase 3 · risk-adjusted by phase", source: "Quoted", value: 0.61 },
  { name: "Pipeline", detail: "4 early programmes · industry analog", source: "Benchmark", value: 0.18 },
  { name: "Corporate overhead", detail: "Present value of company costs", source: "Derived", value: -0.52 },
  { name: "Net cash", detail: "Cash less debt", source: "SEC", value: 0.47 },
];
const EXAMPLE_TOTAL = EXAMPLE.reduce((sum, row) => sum + row.value, 0);
const EXAMPLE_SCALE = Math.max(...EXAMPLE.map(row => Math.abs(row.value)));
const EXAMPLE_SHARES = 117e6, EXAMPLE_PRICE = 22.10;
const EXAMPLE_PER_SHARE = EXAMPLE_TOTAL * 1e9 / EXAMPLE_SHARES;
const money = (billions: number) => `${billions < 0 ? "−" : "+"}$${Math.abs(billions).toFixed(2)}B`;

const CHECKS = [
  ["Drug-by-drug value", "Each marketed drug and pipeline programme is valued on its own cash flows, from launch to patent cliff, then added up."],
  ["Clinical catalysts", "Trial dates from ClinicalTrials.gov on one timeline, with outcomes you record yourself."],
  ["Cash and runway", "How long the cash lasts, the burn, dilution and free cash flow, from the reported financials."],
  ["News beside the price", "Recent articles with an estimated tone, placed on the daily price so you can see what moved with what."],
  ["Backtest", "What a past investment would have become, next to the same amount in SPY and XLV."],
  ["Plutus", "An AI assistant that explains the evidence and cites it, and marks anything it can’t source as unverified."],
] as const;

const PRINCIPLES = [
  ["Every input shows its source", "Each figure is labelled SEC, quoted, derived, benchmark or your own override, and you can change it."],
  ["A gap is not a zero", "When a filing can’t support a number, ValoreaX says why instead of filling the gap with a guess."],
  ["Explanation, not advice", "Signals and Plutus describe the evidence and their own uncertainty. The decision stays yours."],
] as const;

function Brand() {
  return <a className="landing-brand" href="/" aria-label="ValoreaX home"><span className="landing-emblem" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><circle cx="12" cy="12" r="3" /><path d="M12 3v6M12 15v6M3 12h6M15 12h6" /></svg></span><span>ValoreaX<span className="landing-brand-caption">Biotech intelligence</span></span></a>;
}

function ExampleValuation() {
  return <figure className="landing-example" aria-labelledby="example-caption">
    <div className="landing-example-head">
      <div><p className="landing-example-company">Example Bio</p><p className="landing-example-method">Sum of the parts · risk-adjusted</p></div>
      <span className="landing-example-tag">Illustrative</span>
    </div>
    <dl className="landing-example-rows">
      {EXAMPLE.map(row => <div key={row.name} className="landing-example-row">
        <dt><span className="landing-example-name">{row.name}</span><span className="landing-example-detail">{row.detail}</span></dt>
        <dd className="landing-example-bar" aria-hidden="true"><span className={row.value < 0 ? "is-negative" : ""} style={{ width: `${Math.abs(row.value) / EXAMPLE_SCALE * 100}%` }} /></dd>
        <dd className="landing-example-value">{money(row.value)}<span className="landing-example-source">{row.source}</span></dd>
      </div>)}
    </dl>
    <div className="landing-example-total">
      <span>Equity value <span className="landing-example-detail">÷ {EXAMPLE_SHARES / 1e6}M shares</span></span>
      <strong>${EXAMPLE_TOTAL.toFixed(2)}B <span>· ${EXAMPLE_PER_SHARE.toFixed(2)} a share</span></strong>
    </div>
    <p className="landing-example-compare">Latest close ${EXAMPLE_PRICE.toFixed(2)}, so the price sits at <strong>{(EXAMPLE_PRICE / EXAMPLE_PER_SHARE).toFixed(2)}×</strong> the modelled value.</p>
    <figcaption id="example-caption">A made-up company with made-up figures, showing how a real valuation reads.</figcaption>
  </figure>;
}

export default function Landing() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  function toggleTheme() {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    try { localStorage.setItem("valoreax-theme", next ? "dark" : "light"); } catch { /* Theme still works without storage. */ }
  }
  return <div className="landing-page">
    <a href="#main" className="landing-skip">Skip to content</a>
    <header className="landing-nav landing-width">
      <Brand />
      <nav className="landing-nav-links" aria-label="Main navigation"><a href="#how">How it works</a><a href="#checks">What you can check</a><a href="#principles">Principles</a></nav>
      <div className="landing-nav-actions"><button type="button" className="landing-theme" onClick={toggleTheme} aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}><Icon name={dark ? "light_mode" : "dark_mode"} /></button><a className="landing-signin" href="/?auth=login">Sign in</a></div>
    </header>
    <main id="main">
      <section className="landing-hero landing-width" aria-labelledby="hero-title">
        <div className="landing-hero-copy">
          <h1 id="hero-title">Value a biotech one drug at a time.</h1>
          <p className="landing-intro">ValoreaX reads a company’s 10-K, models each drug from launch to patent cliff, and adds them up. Every input shows where it came from, so you can see what today’s price already assumes.</p>
          <div className="landing-hero-actions"><a className="landing-button" href="/?auth=signup">Create an account <Icon name="arrow_forward" /></a><a className="landing-text-link" href="#how">How it works</a></div>
        </div>
        <ExampleValuation />
      </section>

      <div className="landing-sources landing-width"><p>Built from</p><ul><li>SEC EDGAR filings</li><li>ClinicalTrials.gov</li><li>Daily prices</li><li>Analyst ratings</li><li>Company news</li></ul></div>

      <section id="how" className="landing-how landing-width" aria-labelledby="how-title">
        <h2 id="how-title">A promising trial is only part of the story.</h2>
        <div className="landing-how-copy">
          <p>A clinical readout can reshape a company’s outlook, but judging it means reading past the headline: the study design, how long the cash lasts, what development still costs, and what the current price already implies.</p>
          <p>ValoreaX puts those pieces side by side, built from the filings and trial records themselves, so you can question the assumptions and form your own view.</p>
        </div>
      </section>

      <section id="checks" className="landing-checks landing-width" aria-labelledby="checks-title">
        <h2 id="checks-title">What you can check</h2>
        <dl>{CHECKS.map(([term, text]) => <div key={term}><dt>{term}</dt><dd>{text}</dd></div>)}</dl>
      </section>

      <section id="principles" className="landing-principles landing-width" aria-labelledby="principles-title">
        <h2 id="principles-title">How the numbers stay honest</h2>
        <div>{PRINCIPLES.map(([title, text]) => <article key={title}><h3>{title}</h3><p>{text}</p></article>)}</div>
      </section>

      <section className="landing-cta landing-width" aria-labelledby="cta-title">
        <h2 id="cta-title">Start with one company.</h2>
        <p>Enter a US ticker and the model builds itself from the latest filing.</p>
        <a className="landing-button" href="/?auth=signup">Create an account <Icon name="arrow_forward" /></a>
        <p className="landing-cta-signin">Already have an account? <a href="/?auth=login">Sign in</a></p>
      </section>
    </main>
    <footer className="landing-footer landing-width"><Brand /><div className="landing-footer-note"><p>Educational research, not investment advice. Models and AI interpretation involve assumptions and uncertainty.</p><p>© {new Date().getFullYear()} ValoreaX</p></div></footer>
  </div>;
}
