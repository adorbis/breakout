import { StrictMode, Suspense, lazy, useEffect, useState, type FC } from "react";
import { createRoot } from "react-dom/client";
import { api, type User } from "./api.ts";
import { PublicSite } from "./PublicSite.tsx";
import { ConsentGate } from "./Legal.tsx";
import { navigate, useRoute } from "./router.ts";
// Fonts are bundled locally (OFL-1.1): no third-party font requests, same rendering on every machine.
import "@fontsource-variable/inter";
import "@fontsource-variable/plus-jakarta-sans";
import "./styles.css";
import "./terminal.css";

// The terminal (and its chart/AI libraries) loads only after sign-in.
const Terminal = lazy(() => import("./Terminal.tsx").then((m) => ({ default: m.Terminal })));

// /app/* is the signed-in terminal; everything else is the public site.
// Signing in from a public page lands on /app; visiting /app signed-out
// lands on /login and returns afterwards.
const Connect = lazy(() => import("./views/Assistants.tsx").then((m) => ({ default: m.ConnectPage })));

const App: FC = () => {
  const route = useRoute();
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [consent, setConsent] = useState(false);
  const load = () => api.me().then((r) => { setConsent(Boolean(r.consent_needed)); setUser(r.user); }).catch(() => setUser(null));
  useEffect(() => { void load(); }, []);
  const out = () => api.logout().finally(() => { setUser(null); navigate("/"); });
  const inApp = route.path === "/app" || route.path.startsWith("/app/");

  useEffect(() => {
    if (user === null && inApp) navigate(`/login?next=${encodeURIComponent(route.path + window.location.search)}`, { replace: true });
    if (user && (route.path === "/login" || route.path === "/register")) navigate(safeNext(route.query.get("next")), { replace: true });
  }, [user, inApp, route.path]); // eslint-disable-line react-hooks/exhaustive-deps

  if (user === undefined) return <div className="loading">Loading…</div>;
  if (user && inApp && consent) return <ConsentGate onDone={() => setConsent(false)} onLogout={out} />;
  if (user && route.path === "/app/connect") return <Suspense fallback={<div className="loading">Loading…</div>}><Connect user={user} /></Suspense>;
  if (user && inApp) {
    return <Suspense fallback={<div className="loading">Loading workspace…</div>}>
      <Terminal user={user} onLogout={out} />
    </Suspense>;
  }
  return <PublicSite path={route.path} onAuth={() => { void load().then(() => navigate(safeNext(route.query.get("next")))); }} />;
};

/** Only same-app relative paths are accepted as a post-login destination. */
function safeNext(n: string | null): string {
  return n && /^\/app(\/[a-z]*)?(\?[^#]*)?$/.test(n) ? n : "/app/dashboard";
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
