import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import { Analytics } from "@vercel/analytics/react";
// The signed-in app loads separately, so the landing and sign-in pages stay light.
const App = lazy(() => import("./App"));
import AuthGate from "./auth/AuthGate";
import "./index.css";
import "./components/income-flow.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AuthGate>{session => <Suspense fallback={<div className="flex min-h-screen items-center justify-center text-on-surface-variant" role="status">Opening your workspace…</div>}><App session={session} /></Suspense>}</AuthGate>
    <Analytics />
  </React.StrictMode>,
);
