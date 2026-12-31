// Connected assistants: the page an AI app sends its owner to for approval, and
// the list of approved apps with what each may read, what it has used, and a
// Disconnect button.
import { useEffect, useState, type FC } from "react";
import { api, ApiError, type AssistantsState, type User, type ViewId } from "../api.ts";
import { Loaded, Panel, Tone, fmtWhen, useLoad, useToast } from "../ui.tsx";

const NSE_NOTE = "The assistant receives results Breakout worked out from NSE closing data, such as trends, ranks and percentage moves. It gets no prices or index levels, and no access to NSE. NSE's rules may still cover results worked out from its data, so this is your decision.";
const why = (e: unknown) => (e instanceof ApiError ? e.message : "Breakout could not be reached. Try again.");

export const ConnectPage: FC<{ user: User }> = ({ user }) => {
  const [ask] = useState(() => Object.fromEntries(new URLSearchParams(window.location.search))), [app, setApp] = useState<{ name: string; host: string; local: boolean; full: boolean } | null>(null), [nse, setNse] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  useEffect(() => { api.previewAssistant(ask).then(setApp).catch((e) => setError(why(e))); }, [ask]);
  const answer = async (approve: boolean) => { setBusy(true); setError(null); try { window.location.assign((await api.approveAssistant(ask, approve, nse)).to); } catch (e) { setError(why(e)); setBusy(false); } };
  return <main className="connect-page"><section className="connect-card" aria-labelledby="connect-h">
    {!app ? <><h1 id="connect-h">{error ? "Not connected" : "Checking the request…"}</h1>{error && <><p role="alert">{error}</p><a className="btn" href="/app/assistants">Open Breakout</a></>}</> : <>
      <h1 id="connect-h">Connect {app.name} to Breakout?</h1>
      <p className="muted">Signed in as {user.username}. {app.local ? "This app runs on your own computer, and chose this name itself." : `Your approval goes to ${app.host}.`}</p>
      <p>It will be able to:</p><ul className="plain-list"><li>see how fresh Breakout's data is</li><li>ask for Breakout's market analysis, if you allow it below</li><li>ask Breakout AI questions, using your Adorbis credits, up to 20 a day</li></ul>
      <p>It cannot place orders, or see your positions, journal, watchlists, trade ideas or keys.</p>
      <label className="connect-nse"><input type="checkbox" checked={nse} onChange={(e) => setNse(e.target.checked)} /><span><b>Allow Breakout's market analysis for this assistant</b><br /><span className="small">{NSE_NOTE} Without it, only the data status works.</span></span></label>
      {app.full && <p className="err-text" role="alert">You have reached the limit of connected assistants. Disconnect one first.</p>}{error && <p className="err-text" role="alert">{error}</p>}
      <p className="small"><b>Only continue if you started this yourself just now.</b></p>
      <div className="ak-actions"><button className="btn btn-primary" disabled={busy || app.full} onClick={() => void answer(true)}>{busy ? "Connecting…" : "Connect"}</button><button className="btn" disabled={busy} onClick={() => void answer(false)}>Cancel</button></div>
    </>}
  </section></main>;
};

export const AssistantsView: FC<{ onOpen: (v: ViewId) => void }> = ({ onOpen }) => {
  const r = useLoad<AssistantsState>(api.assistants, 0), toast = useToast(), [busy, setBusy] = useState(false), [ending, setEnding] = useState<string | null>(null);
  const act = async (f: () => Promise<unknown>, done: string) => { setBusy(true); try { await f(); toast(done, "ok"); setEnding(null); } catch (e) { toast(why(e), "err"); } finally { setBusy(false); r.refresh(); } };
  return <div className="view grid-auto"><Loaded r={r} what="Connected assistants">{(s) => <>
    <Panel title="Connect an assistant" className="span-2" sub="Ask Claude, ChatGPT, Perplexity or another assistant about the market, using Breakout's analysis.">
      <ol className="plain-list"><li>In the assistant, open its connector settings and add a custom connector.</li><li>Paste this address: <code className="connect-url">{s.url}</code> <button className="btn btn-sm" onClick={() => void navigator.clipboard.writeText(s.url).then(() => toast("Address copied.", "ok"), () => toast("Copy did not work. Select the address instead.", "err"))}>Copy</button></li><li>Approve it on the Breakout page that opens.</li></ol>
      <p className="small muted">Its own answers use your account with that company. Only Ask Breakout AI uses your Adorbis credits.</p>
      {s.ai_note ? <p className="small"><Tone tone="warn">Breakout AI not ready</Tone> {s.ai_note} <button className="btn btn-sm" onClick={() => onOpen("aikey")}>Open AI key</button></p> : <p className="small"><Tone tone="ok">Breakout AI ready</Tone> Up to {s.limits.ai_per_day} questions a day.</p>}
    </Panel>
    <Panel title="Connected" className="span-2" sub={`Each one is separate. Limits: ${s.limits.per_day} requests a day in total, ${s.limits.per_minute} a minute.`}>
      {!s.items.length ? <p className="muted">Nothing is connected.</p> : <ul className="connect-list">{s.items.map((x) => <li key={x.id}>
        <div className="connect-head"><b>{x.name}</b> <span className="muted small">{x.host}</span></div>
        <div className="kv"><div><span className="k">Connected</span>{fmtWhen(x.created_at)}</div><div><span className="k">Last used</span>{x.last_used_at ? fmtWhen(x.last_used_at) : "Not yet"}</div><div><span className="k">Requests today</span>{x.calls_today}</div><div><span className="k">AI questions today</span>{x.ai_today}</div><div><span className="k">Adorbis tokens, 90 days</span>{x.tokens_90d.toLocaleString("en-IN")}</div></div>
        <label className="connect-nse"><input type="checkbox" checked={x.nse} disabled={busy} onChange={(e) => void act(() => api.setAssistantNse(x.id, e.target.checked), e.target.checked ? "Market analysis allowed." : "Market analysis switched off.")} /><span><b>Allow Breakout's market analysis</b><br /><span className="small muted">{NSE_NOTE}</span></span></label>
        {ending === x.id ? <div className="ak-actions"><span>Disconnect {x.name}? It stops working at once.</span><button className="btn btn-danger" disabled={busy} onClick={() => void act(() => api.removeAssistant(x.id), `${x.name} is disconnected.`)}>Disconnect it</button><button className="btn" onClick={() => setEnding(null)}>Keep it</button></div> : <div className="ak-actions"><button className="btn btn-danger" onClick={() => setEnding(x.id)}>Disconnect</button></div>}
      </li>)}</ul>}
    </Panel>
    <Panel title="What an assistant can and cannot do" className="span-2"><ul className="small plain-list"><li>It gets Breakout's analysis of the last NSE close. It never gets prices: not NSE's, not live, not TradeOS's.</li><li>It cannot place orders, or see your positions, journal, watchlists, trade ideas or keys.</li><li>Breakout checks its own AI's answers. It cannot check what Claude or ChatGPT says afterwards.</li></ul></Panel>
  </>}</Loaded></div>;
};
