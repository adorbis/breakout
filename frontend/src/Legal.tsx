// Terms, privacy and risk pages, and the one-time acceptance of them.
// Plain-language drafts: have them checked by a lawyer before opening this to
// strangers. If the substance changes, change TERMS_VERSION in backend/src/beta.ts:
// everyone is then asked again, once.
import { useEffect, useRef, useState, type FC, type FormEvent, type ReactNode } from "react";
import { api, ApiError } from "./api.ts";

const UPDATED = "31 December 2026";
const Out: FC<{ to: string; children: ReactNode }> = ({ to, children }) => <a href={to} target="_blank" rel="noopener noreferrer">{children}</a>;
const Link: FC<{ to: string; children: ReactNode }> = ({ to, children }) => <a href={to} target="_blank" rel="noopener">{children}</a>;
/** The one line that says who makes Breakout. */
export const Maker: FC = () => <>A trader workspace by Adorbis Technology Pvt Ltd · Adorbis LLC, Sheridan, WY, USA<br />Powered by <Out to="https://ai.adorbistech.com/">Ai.Adorbis</Out></>;
const Page: FC<{ title: string; lead: string; children: ReactNode }> = ({ title, lead, children }) => <section className="site-section narrow docs"><h1>{title}</h1><p className="lead">{lead}</p>{children}<p className="muted small">Last updated {UPDATED}.</p></section>;

export const Risk: FC = () => <Page title="Risk notice" lead="Trading can cost you more than you put in. Please read this before you use Breakout.">
  <h2>You can lose money</h2><p>Most people who trade futures and options lose money. With futures and sold options you can lose more than you paid in. Trade only with money you can afford to lose, and never with borrowed money.</p>
  <h2>Breakout does not have a proven method</h2><p>None of the trading rules tested in Breakout so far has made a reliable profit after costs. Nothing in it is a promise or a forecast.</p>
  <h2>It is not advice</h2><p>Breakout gives general information and checks your own limits. It does not know your full finances and does not advise you to buy, sell or hold anything. For advice, speak to an adviser registered with SEBI.</p>
  <h2>Its data can be late, wrong or missing</h2><p>In this test you see closing prices from the last session, not live prices. Breakout checks your recorded stops once each evening. <b>It does not replace a stop order at your broker.</b></p>
  <h2>You place every order</h2><p>Breakout cannot place, change or cancel an order. Every trade is your own decision, made in your broker's app.</p>
  <h2>If trading is hurting you</h2><p>Free help in India, day and night: Tele MANAS, <a href="tel:14416">14416</a>. In danger: <a href="tel:112">112</a>.</p></Page>;

export const Terms: FC = () => <Page title="Terms and conditions" lead="These terms are the agreement between you and us for using Breakout. Please read them with the privacy policy and the risk notice.">
  <h2>1. Who we are</h2><p>Breakout is provided by <b>Adorbis LLC</b>, a Wyoming company based in Sheridan, Wyoming, USA (“we”, “us”). It is developed by <b>Adorbis Technology Pvt Ltd</b>, Hyderabad, India. These terms also protect that company. If you use Adorbis AI, <Out to="https://ai.adorbistech.com/terms">its own terms</Out> also apply.</p>
  <h2>2. Accepting these terms</h2><p>You accept these terms by ticking the boxes and pressing Continue. We ask once, and record the date and the version with your account. If you do not agree, do not use Breakout.</p>
  <h2>3. Who can use Breakout</h2><p>You must be 18 or older and allowed by law to enter an agreement. During the test, accounts are by invitation. If you use Breakout for a firm, you confirm that you may accept these terms for it.</p>
  <h2>4. What Breakout is</h2><p>Breakout is a monitoring and record-keeping tool. It shows market information, keeps the trades and limits you record, and tells you when a price or a rule you set has been reached.</p>
  <h2>5. What Breakout is not</h2><ul className="checklist"><li>It is not a stock broker, investment adviser, research analyst or portfolio manager, and Breakout is not registered with SEBI as any of these.</li><li>It does not advise you to buy, sell or hold anything. Nothing in it is a recommendation, an offer or a promise of a result.</li><li>It cannot place, change or cancel an order.</li></ul><p>For advice, speak to an adviser registered with SEBI.</p>
  <h2>6. Your trades are your own</h2><p>You decide and place every trade yourself, with your own broker. You are responsible for your trades, margins, taxes and records, and for following the law and your broker's and exchange's rules. A stop recorded in Breakout is not a stop order. Keep a real one at your broker.</p>
  <h2>7. Market data</h2><p>Prices can be delayed, wrong or missing. The date and source are shown on the page. Market data belongs to the exchanges and other suppliers. It is for your own viewing only: do not copy it out in bulk, publish it, sell it or pass it on.</p>
  <h2>8. AI features</h2><p>Breakout's AI answers are written by AI models made by other companies, such as Claude, ChatGPT, Gemini or the models behind Adorbis AI. We do not write, check or approve each answer.</p><ul className="checklist"><li><b>We are not responsible for what an AI says.</b> An answer can be wrong, out of date, incomplete or made up, even when it sounds certain.</li><li>An AI answer is information, not financial, legal or tax advice, and not our opinion. Do not trade on it alone. Check it yourself first.</li><li>If you act on an AI answer, that is your own decision and your own risk.</li><li>AI features are optional, and may not be switched on for your account.</li><li>You use an Adorbis AI key or your own key from another provider. You buy credits from that provider, and its terms, prices and refund rules apply.</li><li>You are responsible for your key and for what is spent on it. You can remove it from Breakout at any time. To cancel the key itself, use the provider's site.</li></ul>
  <h2>9. Broker connections</h2><p>If a broker connection is offered to you, it is read-only and uses your own account and software. Your broker's terms apply. Connect only an account that is yours.</p>
  <h2>10. Price</h2><p>Breakout is free during the test, and we do not ask for payment details. If we ever offer a paid plan, you will see the price first and nothing will be charged unless you agree.</p>
  <h2>11. Your account</h2><p>Give correct details, keep your password secret and do not share your account. Tell us quickly if you think someone else has used it.</p>
  <h2>12. Fair use</h2><p>Do not:</p><ul className="checklist"><li>break the law, or use Breakout to mislead or manipulate a market;</li><li>try to reach another person's account or data;</li><li>overload the service, get round its limits or collect data from it automatically;</li><li>offer Breakout's output to others as advice or trading tips.</li></ul><p>If you find a security fault, tell us privately and give us time to fix it.</p>
  <h2>13. Your information and our software</h2><p>What you enter stays yours. You allow us to store and process it only to run Breakout for you. The Breakout name and design belong to us. If we publish source code, the licence supplied with that code applies to it.</p>
  <h2>14. Changes and faults</h2><p>Breakout is under test. It can have faults, stop working, change or end. It is provided “as is”, and, as far as the law allows, we give no guarantee that it will be accurate, always available or right for your purpose. Keep your own record of your trades.</p>
  <h2>15. Our responsibility to you</h2><p>As far as the law allows, we are not responsible for trading losses, lost profit, lost data or indirect loss that comes from using Breakout, from an AI answer, from wrong or late data, or from not being able to use Breakout. As far as the law allows, our total responsibility to you is limited to what you paid us in the 12 months before the claim, or US$100 if you paid nothing. Nothing in these terms removes a responsibility or a right that the law does not allow us to remove.</p>
  <h2>16. Ending your use</h2><p>You can delete your account at any time from your profile. We can suspend or close an account that breaks these terms or puts others at risk, or end the service. Where we reasonably can, we will tell you first.</p>
  <h2>17. Changes to these terms</h2><p>If we change something important, you will be asked to read and accept the new version once before you continue.</p>
  <h2>18. Law and disputes</h2><p>These terms are governed by the laws of the State of Wyoming, USA, and the state and federal courts in Wyoming have jurisdiction. If the law where you live gives you rights or a court that these terms cannot take away, you keep them.</p>
  <h2>19. Contact</h2><p>Breakout is an automated, AI-powered service and has no support desk. To send us a notice or a request, use the <Link to="/contact">Contact page</Link>. After signing in, you can also use the Feedback button.</p></Page>;

export const Privacy: FC = () => <Page title="Privacy policy" lead="What Breakout keeps about you, why, who can see it, and how to remove it.">
  <h2>1. Who is responsible</h2><p><b>Adorbis LLC</b>, Sheridan, Wyoming, USA, decides how your information is used in Breakout. <b>Adorbis Technology Pvt Ltd</b>, Hyderabad, India, develops and runs it for us.</p>
  <h2>2. What we keep, and why</h2><table><tbody>
    <tr><th>Your account</th><td>Username, and your name and email if you give them. Your password is kept only as a one-way scramble that cannot be read back. Used to sign you in.</td></tr>
    <tr><th>Your acceptance</th><td>The date you accepted the terms, and the version. Used as our record.</td></tr>
    <tr><th>What you enter</th><td>Capital, limits, positions, watchlists, notes, saved analyses and feedback. Used to do what you ask.</td></tr>
    <tr><th>The War room and AI Chat</th><td>What you write, the answers, and what Breakout notices from it, for example that you seem upset after a loss. Used only to answer you and apply your own pauses and limits.</td></tr>
    <tr><th>Your AI key, if you add one</th><td>Stored encrypted. We show only its last four characters. Used only for your own AI requests.</td></tr>
    <tr><th>Your broker connection, if you have one</th><td>Its key, stored encrypted. Positions, holdings and order status are read to show them to you.</td></tr>
    <tr><th>Messages from the Contact page</th><td>Your name, email and message. Used to reply.</td></tr>
    <tr><th>Technical records</th><td>Sign-in times, internet address, browser type and pages requested. Used to keep the service safe and find faults.</td></tr></tbody></table>
  <p>We use this information because you agreed to it when you accepted these terms, and where the law requires or allows it. You can withdraw your agreement by deleting your account.</p>
  <h2>3. AI companies</h2><p>Nothing is sent to an AI company unless an AI feature is switched on and you use it. Then your question and the facts needed to answer it are sent to the provider of the key. Those facts can include your recorded positions, limits and notes about the symbol. Your username, password and email are not added. Do not type private details you do not want to share.</p><p>The provider handles what it receives under its own policy: <Out to="https://ai.adorbistech.com/privacy">Adorbis AI</Out>, <Out to="https://www.anthropic.com/legal/privacy">Anthropic</Out>, <Out to="https://openai.com/policies/privacy-policy">OpenAI</Out>, <Out to="https://policies.google.com/privacy">Google</Out> or <Out to="https://www.perplexity.ai/hub/legal/privacy-policy">Perplexity</Out>. Adorbis AI passes requests on to the model companies it uses.</p>
  <h2>4. Who can see your information</h2><p>Other users cannot see it. The administrator's page shows your username, your name, when you joined and your feedback. The people who run the server could technically read its database, and do so only to fix a fault or if the law requires it.</p><p>We share information only with the company that hosts the server, with an AI or broker service you choose to connect, or with an authority when the law requires it.</p>
  <h2>5. What we do not do</h2><p>We do not sell your information, show advertising or use tracking cookies. We do not use what you write to train AI models.</p>
  <h2>6. Cookies and browser storage</h2><p>One cookie keeps you signed in. Your browser also remembers that you accepted the terms, and some screen settings, so that you are not asked again. Clearing your browser data removes these.</p>
  <h2>7. Where it is kept, and safety</h2><p>Breakout runs on a rented server, which can be outside your country, and an AI provider can also be in another country. The connection to Breakout is encrypted, and saved keys are encrypted. No system is completely safe. If your information is exposed, we will tell you and the authorities as the law requires.</p>
  <h2>8. How long we keep it</h2><p>Your information stays until you delete your account. That removes it from Breakout at once. A copy can remain in the daily backups, which are kept for the last 7 days, and in a backup made before a software update until that backup is deleted. Web server records are kept for about two weeks. Contact messages are kept until they have been dealt with, or until you ask us to delete them.</p>
  <h2>9. Your rights</h2><p>You can ask us for a copy of your information, to correct it or to delete it, and you can name someone to act for you if you die or cannot act yourself. You can also complain. Use your profile to delete the account, or the Contact page for anything else. In India you can take a complaint that we have not resolved to the Data Protection Board of India once it is accepting complaints.</p>
  <h2>10. Children</h2><p>Breakout is not for anyone under 18, and we do not knowingly keep a child's information.</p>
  <h2>11. Changes</h2><p>If we change something important in this policy, you will be asked to read and accept it once before you continue.</p>
  <h2>12. Contact</h2><p>Use the <Link to="/contact">Contact page</Link>. After signing in, you can also use the Feedback button.</p></Page>;

/** Both boxes start empty, and nothing is agreed on the person's behalf. */
export const ConsentBoxes: FC<{ v: { adult: boolean; accept: boolean }; set: (v: { adult: boolean; accept: boolean }) => void }> = ({ v, set }) => <>
  <label className="check consent"><input type="checkbox" required checked={v.adult} onChange={(e) => set({ ...v, adult: e.target.checked })} /><span>I am 18 or older, and I understand that I can lose money and that Breakout does not give advice.</span></label>
  <label className="check consent"><input type="checkbox" required checked={v.accept} onChange={(e) => set({ ...v, accept: e.target.checked })} /><span>I have read and accept the <Link to="/terms">terms and conditions</Link>, the <Link to="/privacy">privacy policy</Link> and the <Link to="/risk">risk notice</Link>.</span></label></>;

// --- accepted once ----------------------------------------------------------------
// The first page load asks. The answer is remembered in this browser and then
// recorded with the FIRST account that signs in or is created here (`used`), so
// that person is not asked twice, and a second person sharing the browser is.
const KEY = "breakout.terms";
interface Given { version: string; at: string; used: boolean }
let memory: Given | null = null; // for browsers that refuse storage
const given = (): Given | null => { try { const g = JSON.parse(localStorage.getItem(KEY) ?? "null") as Given | null; return g ?? memory; } catch { return memory; } };
const keep = (g: Given) => { memory = g; try { localStorage.setItem(KEY, JSON.stringify(g)); } catch { /* kept in memory for this visit */ } };
export const acceptedHere = (version: string) => given()?.version === version;
/** Accepted in this browser and not yet recorded with anyone's account. */
export const acceptanceToRecord = (version: string) => { const g = given(); return g?.version === version && !g.used; };
export const markRecorded = (version: string) => keep({ version, at: given()?.at ?? new Date().toISOString(), used: true });

export const TermsPrompt: FC<{ version: string; onDone: () => void }> = ({ version, onDone }) => {
  const [v, set] = useState({ adult: false, accept: false }), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.body.style.overflow; document.body.style.overflow = "hidden"; box.current?.focus();
    return () => { document.body.style.overflow = before; };
  }, []);
  /** The page behind is covered, so the keyboard stays inside too. */
  const trap = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab") return; const f = [...(box.current?.querySelectorAll<HTMLElement>("a,input,button:not(:disabled)") ?? [])]; if (!f.length) return; const a = f[0]!, z = f.at(-1)!;
    if (e.shiftKey && (document.activeElement === a || document.activeElement === box.current)) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
  };
  const submit = (e: FormEvent) => { e.preventDefault(); keep({ version, at: new Date().toISOString(), used: false }); onDone(); };
  return <div className="terms-veil"><div ref={box} className="terms-box" role="dialog" aria-modal="true" aria-labelledby="terms-title" tabIndex={-1} onKeyDown={trap}>
    <h2 id="terms-title">Before you use Breakout</h2>
    <p>Breakout is a monitoring tool. It does not give investment advice and cannot place orders. AI answers can be wrong, and we are not responsible for them. Trading can cost you more than you put in.</p>
    <form className="form" onSubmit={submit}><ConsentBoxes v={v} set={set} /><button className="btn btn-primary" disabled={!v.adult || !v.accept}>Accept and continue</button></form>
    <p className="muted small">You are asked only once. The answer is saved in this browser and, when you sign in, with your account.</p></div></div>;
};

export const ConsentGate: FC<{ onDone: () => void; onLogout: () => void }> = ({ onDone, onLogout }) => {
  const [v, set] = useState({ adult: false, accept: false }), [ask, setAsk] = useState(false), [error, setError] = useState<string | null>(null), started = useRef(false);
  const record = async (version: string) => { await api.consent(version); markRecorded(version); onDone(); };
  useEffect(() => {
    if (started.current) return; started.current = true;
    api.publicInfo().then((i) => (acceptanceToRecord(i.terms_version) ? record(i.terms_version) : setAsk(true))).catch(() => setAsk(true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async (e: FormEvent) => { e.preventDefault(); setError(null); try { await record((await api.publicInfo()).terms_version); } catch (x) { setError(x instanceof ApiError ? x.message : "That did not work. Try again."); } };
  if (!ask) return <div className="loading">Loading…</div>;
  return <main className="site"><section className="auth-card"><h1>Before you start</h1><form className="form" onSubmit={submit}><ConsentBoxes v={v} set={set} />{error && <div className="field-error" role="alert">{error}</div>}<button className="btn btn-primary" disabled={!v.adult || !v.accept}>Continue</button><button type="button" className="btn" onClick={onLogout}>Sign out</button></form></section></main>;
};
