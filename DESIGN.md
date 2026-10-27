---
name: ValoreaX
description: Biotech intelligence workspace — clinical evidence and company economics, every figure sourced.
colors:
  notebook-cream: "#FAF9F6"
  surface: "#FFFFFF"
  surface-container-low: "#F8F7F4"
  surface-container: "#F4F3EF"
  surface-container-high: "#F0EFEB"
  surface-container-highest: "#EAE8E2"
  on-surface: "#1B1B1D"
  on-surface-variant: "#62646B"
  outline: "#92938F"
  outline-variant: "#E2E0D8"
  ink: "#111827"
  ledger-teal: "#0F766E"
  on-primary: "#FFFFFF"
  benchmark-blue: "#2563EB"
  filing-amber: "#B45309"
  caution: "#A16207"
  error: "#B91C1C"
  error-container: "#FEE2E2"
  dark-background: "#101419"
  dark-surface: "#1A2028"
  dark-on-surface: "#E8EDF3"
  dark-ledger-teal: "#62D9C5"
typography:
  display:
    fontFamily: "Newsreader, Georgia, serif"
    fontSize: "2.25rem"
    fontWeight: 400
    lineHeight: 1.1
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.875rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: "26px"
  body:
    fontFamily: "Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "20px"
    fontFeature: "\"tnum\" 1"
  label:
    fontFamily: "Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 700
    lineHeight: "16px"
    letterSpacing: "0.06em"
  data:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, monospace"
    fontSize: "18px"
    fontWeight: 500
    lineHeight: 1.25
    fontFeature: "\"tnum\" 1"
  data-sm:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "18px"
rounded:
  sm: "2px"
  md: "6px"
  lg: "8px"
  xl: "12px"
  2xl: "16px"
  panel: "24px"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.surface}"
    typography: "{typography.label}"
    rounded: "{rounded.xl}"
    padding: "12px 16px"
  button-accent:
    backgroundColor: "{colors.ledger-teal}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.xl}"
    padding: "8px 12px"
  button-outline:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.xl}"
    padding: "8px 12px"
  chip:
    backgroundColor: "{colors.surface-container}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.full}"
    padding: "6px 12px"
  chip-selected:
    backgroundColor: "{colors.ledger-teal}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.full}"
    padding: "6px 12px"
  panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.panel}"
    padding: "24px"
  kpi-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.2xl}"
    padding: "12px 16px"
  input:
    backgroundColor: "{colors.surface-container-low}"
    textColor: "{colors.on-surface}"
    typography: "{typography.data-sm}"
    rounded: "{rounded.xl}"
    padding: "10px 12px"
  nav-item:
    backgroundColor: "{colors.surface-container-low}"
    textColor: "{colors.on-surface-variant}"
    rounded: "{rounded.full}"
    padding: "12px 20px"
  nav-item-active:
    backgroundColor: "{colors.surface-container-highest}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.full}"
    padding: "12px 20px"
---

# Design System: ValoreaX

## Overview

**Creative North Star: "The Quiet Terminal"**

ValoreaX has the data density of a research terminal with none of its noise. A full company, from drug-level valuation to trial dates to a backtest, fits on one screen, but it sits on a warm Notebook Cream page inside soft white panels, with one teal accent and figures set in a monospace that lines up. The screen should feel like a calm desk where a careful investor checks numbers, not a trading floor that asks for a decision now.

Density comes from structure, not decoration: KPI strips, tabular figures, provenance labels, and charts carry the information, while chrome stays quiet. Color is reserved for meaning (up, down, caution, benchmark), so a teal or red figure always says something. Motion is small and responsive: a card lifts two pixels when it can be opened, a chart marker outlines its explanation, a number never animates just to be noticed.

The system rejects three looks outright: the trading terminal (black screens, neon tickers, flashing red and green, urgency), the generic SaaS admin template with no point of view, and the academic wall of unstyled text with no hierarchy.

**Key Characteristics:**
- Warm cream page, white panels with large soft corners, tone-based separation.
- One accent (Ledger Teal) used for meaning and primary action, never decoration.
- Every comparable figure in JetBrains Mono with tabular numerals.
- Newsreader serif reserved for company names and editorial headlines.
- Light and dark themes share one token set; dark mode is a deep slate, not black.

## Colors

A warm, near-neutral paper palette with one confident teal and a small set of meaning colors for direction and caution.

### Primary
- **Ledger Teal** (`ledger-teal`): primary actions, selected chips, active highlights, gains, Long signals, and the subject company's line in charts. In dark mode it brightens to `dark-ledger-teal` so it keeps its contrast on slate.

### Secondary
- **Benchmark Blue** (`benchmark-blue`): the second series in comparisons (SPY), news markers, and links inside AI explanations. Never used for actions.

### Tertiary
- **Filing Amber** (`filing-amber`): a third chart series and sector-level accents. The darker **Caution** (`caution`) carries Watch signals, catalysts, sample-data labels, and estimated figures.

### Neutral
- **Notebook Cream** (`notebook-cream`): the page background behind everything.
- **Surface White** (`surface`): panels, cards, inputs on hover, the company bar.
- **Surface containers** (`surface-container-low` to `surface-container-highest`): stepped warm greys for nested areas, idle chips, table headers, and the active navigation pill.
- **Graphite** (`on-surface`): primary text. **Slate Grey** (`on-surface-variant`): secondary text, captions, axis labels.
- **Hairline** (`outline-variant`): borders and dividers. **Stone** (`outline`): stronger rules, costs in charts, the zero line.
- **Ink** (`ink`): the darkest fill, used for the single main action on a form (for example "Run simulation") and the avatar and brand mark.
- **Loss Red** (`error`, with `error-container` behind it): losses, declines, Short signals, drawdowns, errors, and unverified AI claims.

### Named Rules
**The Meaning-Only Color Rule.** Teal means up, positive, or the primary action; red means down, loss, or error; amber means caution, catalyst, or estimate; blue means the benchmark. A colored figure that carries none of these meanings is a bug.

**The One Teal Rule.** Teal is the only accent at rest on any screen. Other hues appear only when data calls for them.

## Typography

**Display Font:** Newsreader (with Georgia, serif)
**Body Font:** Plus Jakarta Sans (with ui-sans-serif, system-ui)
**Label/Mono Font:** JetBrains Mono (with ui-monospace, SFMono-Regular)

**Character:** A friendly geometric sans does the work, a precise monospace holds the numbers, and a literary serif appears only to name things, which gives company names a quiet dignity next to the data.

### Hierarchy
- **Display** (400, 2.25rem, 1.1): company names in the page header and editorial landing headlines (the landing hero scales up to about 80px). Never for data or UI labels.
- **Headline** (600, 1.875rem, 1.2, tight tracking): page titles such as "Historical Investment Simulator".
- **Title** (600, 17px, 26px): panel headings.
- **Body** (400, 14px, 20px): explanations, notes, table text. Most supporting copy steps down to 12px; long explanations stay near 65–75ch.
- **Label** (700, 11px, 0.06em, often uppercase): eyebrows, KPI labels, table headers, breadcrumbs.
- **Data** (JetBrains Mono 500, 18px): headline figures in KPI cards and the company bar price; **Data small** (12px) for table cells, tickers, dates, and inputs.

### Named Rules
**The Mono-for-Figures Rule.** Any number a user might compare (prices, values, percentages, dates, tickers) is set in JetBrains Mono with tabular numerals, so columns line up and changes read at a glance.

**The Serif Is a Name Rule.** Newsreader names things: companies and editorial headlines. It never sets a number, a button, or a label.

## Layout

A fixed 256px sidebar (216px under 900px wide) holds navigation and the research universe; a slim 56px company bar spans the top; content sits in a centered column up to 1600px wide with 20–32px side padding.

Pages are built from a 12-column grid that collapses to one column below 1280px. The dashboard opens with a KPI strip (five cards, two per row on phones, three on tablets, five on desktop), then a 7/5 split. Panels are spaced 24px apart; inside panels, related items sit 8–12px apart and groups 16px apart.

On phones (under 640px) the sidebar becomes a horizontal top bar with the ticker search kept and the company list hidden, the company bar shows ticker and price rather than the name, and every grid stacks.

## Elevation & Depth

Depth comes from tone first: cream page, white panels, warm grey nested containers. Panels carry a barely visible ambient shadow so they read as sheets resting on the page. Lift is reserved for things you can act on: interactive cards rise 2px and gain a soft shadow and teal-tinted border on hover or focus.

### Shadow Vocabulary
- **Panel rest** (`box-shadow: 0 2px 12px rgb(30 25 15 / 3%)`): every panel; ambient, never structural.
- **Small control** (Tailwind `shadow-sm`): KPI tiles, the header buttons, toolbar pills.
- **Interactive lift** (`box-shadow: 0 6px 18px -10px rgb(17 24 39 / 35%)` with `translateY(-2px)`): hovered or focused KPI cards that open another page.

### Named Rules
**The Whisper Lift Rule.** Surfaces are flat at rest. Only something you can open or pin lifts, and only by 2px.

## Shapes

Generous, nested rounding: the larger the container, the softer its corner. Panels use 24px, cards and KPI tiles 16px, inputs and buttons 12px, small badges 6–8px, and chips, navigation items, and toggles are fully rounded pills. Borders are single 1px hairlines in the Hairline neutral; dashed lines mark unverified or estimated content.

**The Nested Radius Rule.** A child's corner is always tighter than its parent's: panel 24px, card 16px, control 12px, pill full.

## Components

Calm and tactile: pill chips and rounded cards that respond gently to touch and hover.

### Buttons
- **Shape:** gently rounded (12px).
- **Primary:** Ink fill with white text, 12px × 16px padding, for the one main action on a form.
- **Accent:** Ledger Teal fill with white text for page-level actions such as "New Simulation".
- **Outline:** white with a hairline border for secondary actions such as "Export CSV" and "Edit setup".
- **Hover / Focus:** 150ms color transitions; a 2px blue focus outline offset by 3px. Disabled buttons drop to 40–50% opacity.

### Chips
- **Style:** full pills, 6px × 12px, 12px medium text, idle on a warm grey container.
- **State:** selected chips fill with Ledger Teal and white text and set `aria-pressed`. Used for holding periods, amounts, chart modes, and view switches.

### Cards / Containers
- **Corner Style:** 24px for panels, 16px for KPI cards.
- **Background:** Surface White on the cream page; nested areas use the surface containers.
- **Shadow Strategy:** panel rest shadow; interactive lift on hover only (see Elevation & Depth).
- **Border:** 1px hairline at 50–70% opacity.
- **Internal Padding:** 24px in panels, 12–16px in cards.

### Inputs / Fields
- **Style:** warm grey container fill, 1px hairline border, 12px radius, monospace 12px text.
- **Focus:** the border shifts to Ledger Teal.
- **Error / Disabled:** errors appear as a red note beneath the form; disabled fields dim to 50%.

### Navigation
- **Sidebar:** full-pill items with an icon and 14px label; idle items in Slate Grey, the active item on the highest warm grey with semibold text and a soft shadow.
- **Company bar:** a 56px translucent strip with backdrop blur showing an exchange:ticker pill, company name, last close and daily change (▲ teal / ▼ red).
- **Mobile:** navigation scrolls horizontally as a pill row.

### KPI Card (signature)
A small white card with an uppercase label, one large monospace figure, and a one-line explanation. Cards that open a page show an arrow and lift on hover; cards that highlight a chart region show an eye icon, highlight on hover, and pin on click with a teal ring.

### Annotated Chart (signature)
SVG line charts with rounded axis ticks and month labels, a hover crosshair, and annotation layers: a red-tinted span for the deepest drawdown, teal or red fills between a line and its benchmark, a teal band for a measured range, and numbered markers for Plutus explanations (solid when sourced, dashed when unverified).

## Do's and Don'ts

### Do:
- **Do** set every comparable figure in JetBrains Mono with tabular numerals.
- **Do** keep all text at 11px or larger, and teal text on Ledger Teal's light value (`ledger-teal`, 5.47:1 on white) so it clears WCAG AA.
- **Do** keep Ledger Teal as the only resting accent and use red, amber, and blue strictly for their meanings.
- **Do** nest radii: panel 24px, card 16px, control 12px, chip full.
- **Do** mark estimated, sample, or unverified content with Caution amber or a dashed outline.
- **Do** honor `prefers-reduced-motion`: lifts, flashes, and transitions stop.
- **Do** define every color as a token with a dark-mode value; dark mode is deep slate (`dark-background`), never pure black.

### Don't:
- **Don't** build trading-terminal styling: black screens, neon tickers, flashing red and green, or urgency cues.
- **Don't** ship a generic SaaS admin template with stock cards and no point of view.
- **Don't** let a screen become an unstyled wall of text; every block has a label, a figure, or a heading.
- **Don't** animate numbers or charts for attention; motion only responds to the user.
- **Don't** use Newsreader for numbers, buttons, or labels.
- **Don't** add new uses of the legacy tokens (`panel`, `edge`, `muted`, `accent`, `long`, `short`, `watch`); use the surface, outline, and meaning tokens instead.
