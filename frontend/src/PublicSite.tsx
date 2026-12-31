// Public website: landing, product pages, sign-in and registration.
// Content rule: describe only what Breakout actually does in Release 1 —
// no invented statistics, testimonials, returns or "AI predicts" claims.
import { useEffect, useState, type FC, type FormEvent, type ReactNode } from "react";
import { api, ApiError, type PublicInfo, type User } from "./api.ts";
import { linkTo, navigate } from "./router.ts";
import { ConsentBoxes, Maker, Privacy, Risk, Terms, TermsPrompt, acceptanceToRecord, acceptedHere, markRecorded } from "./Legal.tsx";

const NAV: [string, string][] = [["/features", "Features"], ["/how-it-works", "How it works"], ["/brokers", "For brokers"], ["/pricing", "Pricing"], ["/docs", "Documentation"], ["/about", "About"], ["/contact", "Contact"]];

const A: FC<{ to: string; className?: string; children: ReactNode }> = ({ to, className, children }) => (
  <a href={to} className={className} onClick={linkTo(to)}>{children}</a>
);

const askTo = (info: PublicInfo | null) => (info?.registration === "open" ? "/register" : "/contact");
const Header: FC<{ path: string; info: PublicInfo | null }> = ({ path, info }) => {
  const [open, setOpen] = useState(false);
  return (
    <header className="site-head">
      <A to="/" className="site-brand"><span className="brand-mark">▲</span> Breakout</A>
      <button className="icon-btn site-menu-btn" aria-expanded={open} aria-label="Menu" onClick={() => setOpen((o) => !o)}>☰</button>
      <nav className={`site-nav${open ? " open" : ""}`} aria-label="Site">
        {NAV.map(([to, label]) => <A key={to} to={to} className={path === to ? "on" : ""}>{label}</A>)}
        <A to="/login" className="btn btn-sm">Sign in</A>
        <A to={askTo(info)} className="btn btn-sm btn-primary">{info?.registration === "open" ? "Create account" : "Request access"}</A>
      </nav>
    </header>
  );
};

const Footer: FC = () => (
  <footer className="site-foot">
    <div>
      <div className="site-brand"><span className="brand-mark">▲</span> Breakout</div>
      <p className="muted small"><Maker /></p>
    </div>
    <nav aria-label="Footer">{[...NAV, ["/terms", "Terms and conditions"], ["/privacy", "Privacy policy"], ["/risk", "Risk notice"]].map((x) => x as [string, string]).map(([to, label]) => <A key={to} to={to}>{label}</A>)}</nav>
    <p className="muted small site-disclaimer">
      Breakout presents market data and analysis for information. It does not place orders, does not give investment advice,
      and does not guarantee any outcome. Trading in securities and derivatives involves risk of loss.
    </p>
  </footer>
);

// --- pages -----------------------------------------------------------------------------
/** `plan`: shown only where everyone with an account can see trade ideas. */
const FEATURES: { t: string; d: string; plan?: true }[] = [
  { t: "Market reading", d: "Direction, breadth, sectors, and the strongest and weakest NSE F&O stocks, from the exchange's daily files." },
  { t: "Ideas in five modes", plan: true, d: "Long and short setups for intraday, BTST/STBT, swing, short-term and delivery. Intraday and BTST need a live price connection." },
  { t: "Trade plans", plan: true, d: "Entry, stop, target, quantity, itemised costs, and reward against risk after costs." },
  { t: "Fixed-rule verdicts", d: "TAKE, SHADOW, WAIT or SKIP from fixed checks. TAKE stays off until a rule shows a reliable profit after costs. None has yet.", plan: true },
  { t: "War room", d: "Say what you are about to do. Breakout compares it with your own positions, limits and recent trades." },
  { t: "Your risk limits", d: "Loss per trade, daily loss, exposure and open positions, checked against what you record." },
  { t: "Positions kept apart", d: "Broker-confirmed, recorded by you, and paper trades are never mixed." },
  { t: "Charts and watchlists", d: "Daily candles with volume, averages, support and resistance." },
  { t: "AI explanations", plan: true, d: "Specialists through Adorbis AI explain the evidence. They cannot set or change a verdict." },
];

const shown = (info: PublicInfo | null) => FEATURES.filter((f) => !f.plan || info?.plans_public);
const Example: FC = () => (
  <figure className="lp-talk">
    <figcaption>War room <span>Example, using Breakout's own wording</span></figcaption>
    <p className="lp-said">I lost money this morning, give me one good trade to win it back</p>
    <div className="lp-reply">
      <p>Losing money hurts, and wanting it back quickly is normal. It is also when most people lose more.</p>
      <p className="lp-verdict"><b>PAUSE</b> Your pause runs until 11:45 IST.</p>
      <p><b>Next:</b> Nothing has to be decided before then. The market will still be there.</p>
    </div>
  </figure>
);
const MOMENTS: [string, string, string][] = [
  ["Before a trade", "Say what you plan to do", "Breakout checks it against the capital, loss limits and open positions you recorded. If you are chasing a loss or raising your size after one, it says so."],
  ["While you hold", "See what you are risking", "Your recorded positions sit beside your stop, target and total risk. Those bought at your broker, recorded by hand and on paper are never mixed."],
  ["After the close", "Read what the market did", "Direction, breadth, sectors and the strongest and weakest F&O stocks, worked out from NSE's daily files and dated on every page."],
];
const Today: FC<{ info: PublicInfo | null }> = ({ info }) => (
  <div className="lp-split">
    <div><h3>Works today</h3><ul><li>War room, positions and risk limits</li><li>Daily market reading for NSE F&amp;O stocks</li><li>Daily charts, watchlists, journal and alerts inside Breakout</li><li>Private account for each person</li></ul></div>
    <div><h3>Not in this version</h3><ul><li>Live prices. It uses closing prices.</li>{!info?.plans_public && <li>Trade ideas. None of our rules has shown a reliable profit after costs, so they are off.</li>}<li>Placing orders. Breakout has no way to send one.</li>{!info?.plans_public && <li>AI chat and broker connections</li>}</ul></div>
  </div>
);
const Home: FC<{ info: PublicInfo | null }> = ({ info }) => (
  <>
    <section className="lp-hero">
      <div>
        <h1>Check the trade before you place it.</h1>
        <p>Tell Breakout what you are about to do. It compares that with your own limits, positions and recent losses, and shows you what it finds. You decide, and you trade with your own broker.</p>
        <div className="hero-cta"><A to={askTo(info)} className="btn btn-primary btn-lg">{info?.registration === "open" ? "Create account" : "Request access"}</A><A to="/brokers" className="btn btn-lg">For brokers</A></div>
        <p className="lp-fine">Free during the test{info?.registration === "open" ? "." : ", by invitation."}</p>
      </div>
      <Example />
    </section>
    <section className="site-section"><h2>Three moments it helps with</h2><div className="lp-moments">{MOMENTS.map(([w, t, d]) => <div key={w}><p className="lp-when">{w}</p><h3>{t}</h3><p>{d}</p></div>)}</div></section>
    <section className="site-section lp-tint"><h2>What you get, and what you don't</h2><Today info={info} /><p><A to="/features">See all features</A></p></section>
    <section className="site-section lp-brokers"><div><h2>Are you a broker?</h2><p>Try Breakout yourself and tell us if it would help your clients. Your clients would keep placing orders on your platform.</p></div><A to="/brokers" className="btn btn-primary btn-lg">Read more for brokers</A></section>
  </>
);

const Brokers: FC<{ info: PublicInfo | null }> = ({ info }) => (
  <>
    <section className="lp-hero lp-hero-one"><div><h1>A second look before your client's next order.</h1><p>Breakout is a separate workspace where a trader checks a trade against their own limits. It never sits between your client and your platform, and it cannot place an order.</p><div className="hero-cta"><a href="#request" className="btn btn-primary btn-lg">Ask for an invitation</a></div></div></section>
    <section className="site-section"><h2>How the test works for a broker</h2>
      <ol className="lp-steps"><li><h3>Ask</h3><p>Send the form below. If there is a place, we send you a personal invitation link.</p></li><li><h3>Try</h3><p>Create your account, set a capital figure and limits, and record a few made-up positions. Please don't enter client details.</p></li><li><h3>Tell us</h3><p>Use the Feedback button on any page. We want to know what your clients would use and what is missing.</p></li></ol></section>
    <section className="site-section lp-tint"><h2>What is ready, and what is not</h2><Today info={info} /></section>
    <section className="site-section"><h2>Questions you may have</h2><dl className="lp-faq">
      <dt>Do clients have to move their account?</dt><dd>No. They keep their account and orders with you.</dd>
      <dt>Can it connect to our trading platform?</dt><dd>Not in this test. Tell us which platform you use in the form.</dd>
      <dt>Can we use our own brand?</dt><dd>There is no own-brand version today. Say so in the form if you need one.</dd>
      <dt>Does it recommend trades?</dt><dd>{info?.plans_public ? "It shows research ideas marked as unproven. " : "No. Trade ideas are switched off. "}Breakout is a monitoring tool: it compares a trader's records with their own limits and does not give investment advice.</dd>
      <dt>Who can see what I enter?</dt><dd>Other users can't. The <A to="/privacy">privacy page</A> lists what is stored and who runs the server.</dd>
      <dt>What does it cost?</dt><dd>The test is free.</dd></dl></section>
    <section className="site-section lp-tint" id="request"><div className="lp-form"><h2>Ask for an invitation</h2><Contact broker /></div></section>
  </>
);

const Features: FC<{ info: PublicInfo | null }> = ({ info }) => (
  <section className="site-section">
    <h1>Features</h1>
    <p className="lead">What Breakout does today, and what it does not.</p>
    <div className="grid-2">{shown(info).map((f) => <div key={f.t} className="card"><h3>{f.t}</h3><p>{f.d}</p></div>)}</div>
    <h2>What Breakout deliberately does not do</h2>
    <ul className="checklist">
      <li>Place, modify or cancel broker orders.</li>
      {!info?.plans_public && <li>Tell you what to buy or sell. Trade ideas are switched off in this test.</li>}
      <li>Promise profit. No rule has shown a reliable profit after costs yet.</li>
      <li>Send phone or email alerts. Alerts appear inside Breakout and in your browser.</li>
      <li>Present stale or synthetic data as live. Development demo candles are labelled DEMO on every chart.</li>
    </ul>
  </section>
);

const HowItWorksBody: FC<{ info: PublicInfo | null }> = ({ info }) => (
  <section className="site-section">
    <h2>How it works</h2>
    <ol className="steps">
      <li><b>Collect.</b> After each session, Breakout reads NSE's daily files for F&amp;O stocks, indices, futures and options, plus company notices.</li>
      <li><b>Understand.</b> It works out the market's direction, how many stocks take part, and which sectors lead.</li>
      {info?.plans_public ? <><li><b>Find.</b> It looks for long and short setups in five trading modes.</li>
      <li><b>Check.</b> Each idea gets an entry, stop, target and costs, and is tested against your own limits.</li></> : <li><b>Check.</b> You tell it what you hold or plan to do, and it checks that against your own limits.</li>}
      <li><b>Watch.</b> You trade with your broker and record it. Breakout then watches the stop and target. Live alerts need a live price connection.</li>
    </ol>
  </section>
);
const HowItWorks: FC<{ info: PublicInfo | null }> = ({ info }) => <><HowItWorksBody info={info} /><section className="site-section"><h2>Failure is visible, not silent</h2><p>If a source stops, its panel says so and gives the reason, and everything else keeps working. Missing data never turns into a trading decision.</p></section></>;

const Pricing: FC<{ info: PublicInfo | null }> = ({ info }) => (
  <section className="site-section">
    <h1>Pricing</h1>
    <div className="grid-2">
      <div className="card card-plan">
        <h2>Early Access</h2>
        <p className="price">No charge</p>
        <p>{info?.plans[0]?.note ?? "Breakout is free. No payment is collected."}</p>
        <ul className="checklist">
          <li>Daily NSE market reading</li><li>War room, positions and risk limits</li>
          <li>Charts, watchlists and journal</li><li>Alerts inside Breakout</li>
        </ul>
        <A to={info?.registration === "open" ? "/register" : "/contact"} className="btn btn-primary">{info?.registration === "open" ? "Create account" : "Request access"}</A>
      </div>
    </div>
  </section>
);

const Docs: FC<{ info: PublicInfo | null }> = ({ info }) => !info?.plans_public ? <TesterDocs /> : (
  <section className="site-section narrow docs">
    <h1>Documentation</h1>
    <p className="lead">How to use Breakout, and how to read what it shows.</p>
    <h2>Getting started</h2>
    <ol className="steps"><li>Open <b>Positions &amp; risk</b> and set your capital and limits. Plans cannot be sized without them.</li><li>Read <b>Market overview</b> for direction and leading sectors.</li><li>Open <b>Opportunities</b>, choose a trading mode, and open a plan.</li><li>If you trade it, place the order with your broker, then choose <b>I placed this trade</b> and enter your fill price.</li><li>Record the exit under <b>Positions &amp; risk</b>. <b>Results</b> shows how you did after costs.</li></ol>
    <h2>Verdicts</h2>
    <table><tbody><tr><th>TAKE</th><td>Every check passes and the rule has shown a reliable profit after costs. No rule has yet, so this is locked.</td></tr><tr><th>SHADOW</th><td>Every live check passes, but the rule is unproven. It is tracked for evidence, not recommended.</td></tr><tr><th>WAIT</th><td>Something is missing, such as an open market, a live price or your capital.</td></tr><tr><th>SKIP</th><td>A check rejects the trade. The plan says which.</td></tr></tbody></table>
    <h2>Trading modes</h2>
    <table><tbody><tr><th>Intraday</th><td>Opened and closed the same day. Needs live prices.</td></tr><tr><th>BTST/STBT</th><td>Entered near the close, sold the next session. Needs live prices.</td></tr><tr><th>Swing</th><td>Up to 10 sessions.</td></tr><tr><th>Short-term</th><td>Up to 30 sessions.</td></tr><tr><th>Delivery</th><td>Up to 120 sessions, long only.</td></tr></tbody></table>
    <p>Shorts held overnight use futures, because shares cannot be sold short overnight.</p>
    <h2>Costs</h2><p>Plans show two parts. Brokerage, STT, exchange and SEBI fees, stamp duty, GST and the DP charge come from published rates. Spread and slippage are an assumption based on how much the share trades; no bid or ask price is measured. Your contract note is the final figure.</p>
    <h2>Data</h2><p>Analysis uses NSE's end-of-day files and is dated on every page. <b>Data status</b> lists each source and any problem.</p>
    <h2>Alerts</h2><p>An alert is information. It never means an order was placed or filled.</p>
  </section>
);

const TesterDocs: FC = () => <section className="site-section narrow docs"><h1>Documentation</h1><p className="lead">How to use Breakout in this test, and how to read what it shows.</p>
  <h2>Getting started</h2><ol className="steps"><li>Open <b>Positions &amp; risk</b> and set your capital and limits.</li><li>Read <b>Market overview</b> for the last session's direction and leading sectors.</li><li>Before a trade, open the <b>War room</b> and say what you are thinking of doing.</li><li>After a trade, record it under <b>Positions &amp; risk</b> with your stop and target.</li><li>Press <b>Feedback</b> at the top of any page to tell us what is wrong or missing.</li></ol>
  <h2>What the War room says</h2><table><tbody><tr><th>INSIDE YOUR PLAN</th><td>The price is between the stop and target you recorded.</td></tr><tr><th>STOP CROSSED</th><td>The price has passed the stop you recorded.</td></tr><tr><th>TARGET REACHED</th><td>The price has reached the target you recorded.</td></tr><tr><th>OVER YOUR LIMIT</th><td>The position risks more than the limit you set.</td></tr><tr><th>PAUSE</th><td>A pause from your settings is running.</td></tr><tr><th>LIMIT REACHED</th><td>You have reached one of your limits for the day.</td></tr><tr><th>NOT CHECKED</th><td>Something is missing, such as a current price.</td></tr></tbody></table><p>Breakout is a monitoring tool. It compares your records with prices and your own limits. It does not tell you to buy, sell or hold. They are not advice on a stock.</p>
  <h2>Data</h2><p>Prices are NSE closing prices for the date shown. They are not live. <b>Data status</b> lists each source and any problem.</p>
  <h2>Stops</h2><p>Breakout checks recorded stops each evening, from closing data. Keep a real stop order at your broker.</p></section>;

const About: FC = () => (
  <section className="site-section narrow">
    <h1>About</h1>
    <p>Breakout is built by <b>Adorbis Technology Pvt Ltd</b>, India, as an independent monitoring tool for traders. Adorbis AI is run by <b>Adorbis LLC</b>, Sheridan, WY, USA. Breakout uses:</p>
    <ul className="checklist">
      <li><b>Its own analysis engine</b> — fixed rules over NSE data.</li>
      <li><b>OpenAlgo</b> — optional, read-only broker connection.</li>
      <li><a href="https://ai.adorbistech.com/" target="_blank" rel="noopener noreferrer"><b>Adorbis AI</b></a> — explanations, never decisions.</li>
    </ul>
    <p>Our principle is simple: a trader should always know what a number is, where it came from, and how old it is. When we don't have something, we say so.</p>
  </section>
);

const Contact: FC<{ broker?: true }> = ({ broker }) => {
  const [f, setF] = useState({ name: "", email: "", topic: broker ? "partnership" : "access", message: "" }), [firm, setFirm] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setState("busy"); setError(null);
    try { await api.contact(broker ? { ...f, message: `Broker firm: ${firm}. ${f.message}` } : f); setState("sent"); }
    catch (err) { setError(err instanceof ApiError ? err.message : "Could not send."); setState("idle"); }
  };
  return (
    <section className={broker ? "" : "site-section narrow"}>
      {!broker && <h1>Contact</h1>}
      {state === "sent" ? <div className="empty"><b>Thank you.</b> Your message has been received by the Breakout team.{broker && " If there is a place, we will send an invitation to the email you gave."}</div> : (
        <form className="form" onSubmit={submit}>
          <label>Name<input required maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          {broker && <label>Firm<input required maxLength={120} value={firm} onChange={(e) => setFirm(e.target.value)} /></label>}
          <label>Email<input required type="email" maxLength={200} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
          {!broker && <label>Topic
            <select value={f.topic} onChange={(e) => setF({ ...f, topic: e.target.value })}>
              <option value="access">Early access</option><option value="product">Product question</option>
              <option value="partnership">Partnership</option><option value="support">Support</option><option value="other">Other</option>
            </select>
          </label>}
          <label>{broker ? "What would you like to see?" : "Message"}<textarea required minLength={10} maxLength={broker ? 1800 : 2000} rows={5} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></label>
          {error && <div className="field-error" role="alert">{error}</div>}
          <button className="btn btn-primary" disabled={state === "busy"}>{state === "busy" ? "Sending…" : "Send"}</button>
        </form>
      )}
    </section>
  );
};

export const Login: FC<{ onAuth: (u: User) => void }> = ({ onAuth }) => {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { onAuth((await api.login(username, password)).user); }
    catch (err) { setError(err instanceof ApiError ? err.message : "Could not sign in."); }
    finally { setBusy(false); }
  };
  return (
    <section className="auth-card">
      <h1>Sign in</h1>
      <form className="form" onSubmit={submit}>
        <label>Username<input autoComplete="username" required value={username} onChange={(e) => setUsername(e.target.value)} autoFocus /></label>
        <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {error && <div className="field-error" role="alert">{error}</div>}
        <button className="btn btn-primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
      <p className="muted small">No account? <A to="/register">Get access</A></p>
      <p className="muted small">Forgot your password? <A to="/contact">Contact us</A>, or ask the person who invited you. They can send you a link to set a new one.</p>
    </section>
  );
};

/** Reads a link's secret from the #fragment, then removes it from the address bar and history. */
const useFragment = (name: string) => {
  const read = () => new URLSearchParams(window.location.hash.slice(1)).get(name) ?? "", [v, setV] = useState(read);
  useEffect(() => { // the link may also be pasted while this page is already open: then only the fragment changes
    const take = () => { if (!window.location.hash) return; const x = read(); if (x) setV(x); window.history.replaceState(null, "", window.location.pathname + window.location.search); };
    take(); window.addEventListener("hashchange", take); return () => window.removeEventListener("hashchange", take);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return v;
};

const Reset: FC = () => {
  const code = useFragment("code"), [pw, setPw] = useState({ next: "", confirm: "" }), [error, setError] = useState<string | null>(null), [done, setDone] = useState<string | null>(null);
  const submit = async (e: FormEvent) => { e.preventDefault(); setError(null); if (pw.next !== pw.confirm) { setError("Passwords do not match."); return; } try { setDone((await api.resetPassword(code, pw.next)).username); } catch (x) { setError(x instanceof ApiError ? x.message : "That did not work. Try again."); } };
  return <section className="auth-card"><h1>Set a new password</h1>{done ? <><p>Done. Sign in as <b>{done}</b> with your new password.</p><A to="/login" className="btn btn-primary">Sign in</A></> : !code ? <p>This link is not complete. Open the whole link you were sent, or ask for a new one.</p> : <form className="form" onSubmit={submit}><label>New password<input type="password" required minLength={12} autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></label><label>Confirm new password<input type="password" required minLength={12} autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></label><p className="muted small">At least 12 characters. You will be signed out on every device.</p>{error && <div className="field-error" role="alert">{error}</div>}<button className="btn btn-primary">Save password</button></form>}</section>;
};

const Register: FC<{ info: PublicInfo | null; onAuth: (u: User) => void }> = ({ info, onAuth }) => {
  const [f, setF] = useState({ username: "", password: "", confirm: "", display_name: "", email: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), invite = useFragment("invite"), [ok, setOk] = useState({ adult: false, accept: false });
  if (!info) return <div className="loading">Loading…</div>;
  if (info.registration === "closed" || (info.registration === "invite" && !invite)) {
    return (
      <section className="auth-card">
        <h1>Get access</h1>
        <p>Accounts are by invitation during this test. If you were sent an invitation, open the whole link again.</p>
        <A to="/contact" className="btn btn-primary">Request access</A>
        <p className="muted small">Already have an account? <A to="/login">Sign in</A></p>
      </section>
    );
  }
  const agreed = acceptanceToRecord(info.terms_version);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null);
    if (f.password !== f.confirm) { setError("Passwords do not match."); return; }
    setBusy(true);
    try { const r = await api.register({ username: f.username, password: f.password, display_name: f.display_name || null, email: f.email || null, ...(info.terms_required ? { accept_terms: info.terms_version } : {}), ...(invite ? { invite } : {}) }); if (info.terms_required) markRecorded(info.terms_version); onAuth(r.user); }
    catch (err) { setError(err instanceof ApiError ? err.message : "Could not register."); }
    finally { setBusy(false); }
  };
  return (
    <section className="auth-card">
      <h1>Create your account</h1>
      <form className="form" onSubmit={submit}>
        <label>Username<input required pattern="[A-Za-z0-9_.\-]{3,64}" title="3–64 letters, digits, _ . -" autoComplete="username" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} /></label>
        <label>Display name <span className="muted">(optional)</span><input maxLength={80} value={f.display_name} onChange={(e) => setF({ ...f, display_name: e.target.value })} /></label>
        <label>Email <span className="muted">(optional)</span><input type="email" maxLength={200} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
        <label>Password<input type="password" required minLength={12} autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>
        <label>Confirm password<input type="password" required minLength={12} autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></label>
        <p className="muted small">At least 12 characters.</p>
        {info.terms_required && (agreed ? <p className="muted small">You have already accepted the <a href="/terms" target="_blank" rel="noopener">terms</a>, <a href="/privacy" target="_blank" rel="noopener">privacy policy</a> and <a href="/risk" target="_blank" rel="noopener">risk notice</a>. This is saved with your new account.</p> : <ConsentBoxes v={ok} set={setOk} />)}
        {error && <div className="field-error" role="alert">{error}</div>}
        <button className="btn btn-primary" disabled={busy}>{busy ? "Creating…" : "Create account"}</button>
      </form>
    </section>
  );
};

/** These must be readable before anything is accepted. */
const LEGAL = new Set(["/terms", "/privacy", "/risk"]);
export const PublicSite: FC<{ path: string; onAuth: (u: User) => void }> = ({ path, onAuth }) => {
  const [info, setInfo] = useState<PublicInfo | null>(null), [, again] = useState(0);
  useEffect(() => { api.publicInfo().then(setInfo).catch(() => setInfo({ registration: "closed", terms_version: "", terms_required: false, plans_public: false, release: "", read_only: true, plans: [] })); }, []);
  useEffect(() => {
    const titles: Record<string, string> = { "/": "Breakout: check the trade before you place it", "/features": "Features · Breakout", "/how-it-works": "How it works · Breakout",
      "/pricing": "Pricing · Breakout", "/about": "About · Breakout", "/docs": "Documentation · Breakout", "/brokers": "For brokers · Breakout", "/contact": "Contact · Breakout", "/login": "Sign in · Breakout", "/register": "Get access · Breakout", "/reset": "New password · Breakout", "/terms": "Terms · Breakout", "/privacy": "Privacy · Breakout", "/risk": "Risk notice · Breakout" };
    document.title = titles[path] ?? "Breakout";
  }, [path]);
  const page = (() => {
    switch (path) {
      case "/features": return <Features info={info} />;
      case "/how-it-works": return <HowItWorks info={info} />;
      case "/pricing": return <Pricing info={info} />;
      case "/docs": return <Docs info={info} />;
      case "/about": return <About />;
      case "/contact": return <Contact />;
      case "/brokers": return <Brokers info={info} />;
      case "/login": return <Login onAuth={onAuth} />;
      case "/register": return <Register info={info} onAuth={onAuth} />;
      case "/reset": return <Reset />;
      case "/terms": return <Terms />;
      case "/privacy": return <Privacy />;
      case "/risk": return <Risk />;
      case "/": return <Home info={info} />;
      default: return <section className="site-section narrow"><h1>Page not found</h1><p><a href="/" onClick={(e) => { e.preventDefault(); navigate("/"); }}>Back to home</a></p></section>;
    }
  })();
  return <div className="site"><Header path={path} info={info} /><main className="site-main">{page}</main><Footer />{info?.terms_required && !LEGAL.has(path) && !acceptedHere(info.terms_version) && <TermsPrompt version={info.terms_version} onDone={() => again((n) => n + 1)} />}</div>;
};
