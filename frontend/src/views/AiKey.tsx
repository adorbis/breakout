// The person's own AI key: choose a provider, paste a key, choose a model,
// check it, replace it or remove it. The key goes to the server once and never
// comes back; only its last four characters are shown.
import { useState, type FC, type FormEvent } from "react";
import { api, ApiError, type AiKeyState, type ViewId } from "../api.ts";
import { Loaded, Panel, Tone, fmtWhen, useLoad, useToast } from "../ui.tsx";

const Out: FC<{ to: string; children: string }> = ({ to, children }) => <a href={to} target="_blank" rel="noopener noreferrer">{children}</a>;

const KeyForm: FC<{ s: AiKeyState; onSaved: (s: AiKeyState) => void; onCancel?: () => void }> = ({ s, onSaved, onCancel }) => {
  const [provider, setProvider] = useState(s.key?.provider ?? s.providers[0]!.id), [key, setKey] = useState(""), [agree, setAgree] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const p = s.providers.find((x) => x.id === provider)!;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { const r = await api.saveAiKey({ provider, key: key.trim(), agree: true }); setKey(""); onSaved(r); }
    catch (x) { setError(x instanceof ApiError ? x.message : "Breakout could not be reached. Try again."); } finally { setBusy(false); }
  };
  return <form className="form aikey-form" onSubmit={submit}>
    <fieldset className="aikey-choices"><legend>Provider</legend>{s.providers.map((x) => <label key={x.id} className={`aikey-choice${x.id === provider ? " on" : ""}`}><input type="radio" name="provider" checked={x.id === provider} onChange={() => { setProvider(x.id); setError(null); }} /><span>{x.name}</span></label>)}</fieldset>
    <p className="small">{p.note} <Out to={p.keys_url}>Get a key</Out> · <Out to={p.topup_url}>Add credits</Out> · <Out to={p.privacy_url}>Its privacy policy</Out></p>
    <label>API key<input type="password" required minLength={16} maxLength={400} autoComplete="off" spellCheck={false} placeholder="Paste the whole key" value={key} onChange={(e) => setKey(e.target.value)} /></label>
    <label className="check consent"><input type="checkbox" required checked={agree} onChange={(e) => setAgree(e.target.checked)} /><span>When I use AI, send my question and the facts needed to answer it to {p.name}. These can include my recorded positions, limits and notes. {p.name} charges me for this use.</span></label>
    {error && <div className="field-error" role="alert">{error}</div>}
    <div className="ak-actions"><button className="btn btn-primary" disabled={busy || !agree || !key.trim()}>{busy ? "Checking the key…" : "Check and save"}</button>{onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}</div>
    <p className="muted small">Checking reads the provider's list of models. It does not send your data.</p>
  </form>;
};

export const AiKeyView: FC<{ onChanged: () => void; onOpen: (v: ViewId) => void }> = ({ onChanged, onOpen }) => {
  const r = useLoad<AiKeyState>(api.aiKey, 0), toast = useToast(), [mode, setMode] = useState<"view" | "replace" | "remove">("view"), [busy, setBusy] = useState(false);
  const act = async (f: () => Promise<AiKeyState>, done: string) => { setBusy(true); try { await f(); toast(done, "ok"); setMode("view"); } catch (e) { toast(e instanceof ApiError ? e.message : "That did not work. Try again.", "err"); } finally { setBusy(false); r.refresh(); onChanged(); } };
  return <div className="view grid-auto"><Loaded r={r} what="Your AI key">{(s) => { const k = s.key, p = k && s.providers.find((x) => x.id === k.provider); return <>
    <Panel title="AI key" className="span-2" sub="Optional. Breakout works without AI: its own rules do the checking, and AI only explains the result.">
      {!k ? <KeyForm s={s} onSaved={() => { toast("Your AI key is saved.", "ok"); r.refresh(); onChanged(); }} /> : mode === "replace" ? <KeyForm s={s} onSaved={() => { toast("Your new key is saved.", "ok"); setMode("view"); r.refresh(); onChanged(); }} onCancel={() => setMode("view")} /> : <>
        <div className="kv">
          <div><span className="k">Provider</span>{k.name}</div>
          <div><span className="k">Key</span><span className="mono">••••{k.hint}</span></div>
          <div><span className="k">State</span>{k.problem ? <Tone tone="warn">Needs attention</Tone> : k.checked_at ? <Tone tone="ok">Accepted {fmtWhen(k.checked_at)}</Tone> : <Tone tone="off">Saved, not confirmed</Tone>}</div>
          <div><span className="k">Added</span>{fmtWhen(k.created_at)}</div>
        </div>
        {k.problem && <p className="err-text" role="alert">{k.problem}</p>}
        <label className="field"><span className="field-label">Model</span><select value={k.model} disabled={busy} onChange={(e) => void act(() => api.setAiModel(e.target.value), "Model changed.")}>{k.models.map((m) => <option key={m} value={m}>{m}</option>)}</select></label>
        <p className="muted small">Models differ in price. {k.name} shows the price and what you have used.</p>
        {mode === "remove" ? <div className="ak-actions"><span>Remove this key from Breakout? AI will switch off for you.</span><button className="btn btn-danger" disabled={busy} onClick={() => void act(api.removeAiKey, "Your AI key was removed.")}>Remove it</button><button className="btn" onClick={() => setMode("view")}>Keep it</button></div>
          : <div className="ak-actions"><button className="btn btn-primary" onClick={() => onOpen("copilot")}>Open AI Chat</button><button className="btn" disabled={busy} onClick={() => void act(api.checkAiKey, "The key works.")}>{busy ? "Checking…" : "Check key"}</button>{p && <a className="btn" href={p.topup_url} target="_blank" rel="noopener noreferrer">Add credits</a>}<button className="btn" onClick={() => setMode("replace")}>Replace</button><button className="btn btn-danger" onClick={() => setMode("remove")}>Remove</button></div>}
      </>}
    </Panel>
    <Panel title="How your key is used" className="span-2"><ul className="small plain-list">
      <li>Only you use it. Other users and the administrator's pages cannot see or use it.</li>
      <li>It is stored encrypted, and Breakout shows only its last four characters.</li>
      <li>AI answers can be wrong. They are information, not advice, and cannot place an order.</li>
      <li>Removing the key here does not cancel it. To cancel it, use the provider's site.</li></ul></Panel>
  </>; }}</Loaded></div>;
};
