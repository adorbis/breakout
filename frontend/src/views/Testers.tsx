// The invited test: the Feedback button every tester sees, account deletion,
// and the administrator's page for invitations, reset links and feedback.
import { useState, type FC, type FormEvent } from "react";
import { api, ApiError, type AdminUser } from "../api.ts";
import { Empty, Loaded, Modal, Panel, Tone, ago, fmtWhen, useLoad, useToast } from "../ui.tsx";

const say = (e: unknown) => (e instanceof ApiError ? e.message : "That did not work. Try again.");

export const FeedbackButton: FC<{ view: string }> = ({ view }) => {
  const [open, setOpen] = useState(false), [kind, setKind] = useState("problem"), [message, setMessage] = useState(""), [busy, setBusy] = useState(false), toast = useToast();
  const send = async () => { setBusy(true); try { await api.feedback({ kind, view, message }); toast("Thank you. Your feedback was sent."); setMessage(""); setOpen(false); } catch (e) { toast(say(e), "err"); } finally { setBusy(false); } };
  return <><button className="btn btn-sm tfeedback" onClick={() => setOpen(true)}>Feedback</button>
    <Modal open={open} onClose={() => setOpen(false)} title="Tell us what you think" footer={<><button className="btn" onClick={() => setOpen(false)}>Cancel</button><button className="btn btn-primary" disabled={busy || message.trim().length < 5} onClick={() => void send()}>{busy ? "Sending…" : "Send"}</button></>}>
      <div className="form"><label>What is it?<select value={kind} onChange={(e) => setKind(e.target.value)}><option value="problem">Something is wrong</option><option value="idea">An idea</option><option value="question">A question</option></select></label><label>Your message<textarea rows={5} maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="What did you do, what did you expect, and what happened?" /></label><p className="muted small">Your username and the page you are on are sent with it. Do not include passwords or broker details.</p></div></Modal></>;
};

export const DeleteAccount: FC<{ onGone: () => void }> = ({ onGone }) => {
  const [pw, setPw] = useState(""), [error, setError] = useState<string | null>(null), [sure, setSure] = useState(false);
  const go = async (e: FormEvent) => { e.preventDefault(); setError(null); try { await api.deleteAccount(pw); onGone(); } catch (x) { setError(say(x)); } };
  return <Panel title="Delete your account"><p className="small">This removes your account and everything you entered: positions, limits, watchlists, notes, messages and feedback. It cannot be undone. A copy can remain in backups for up to 7 days. Nothing at your broker changes.</p>
    <form className="form" onSubmit={go}><label>Your password<input type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} /></label><label className="check"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />Delete everything permanently</label>{error && <div className="field-error" role="alert">{error}</div>}<button className="btn btn-danger" disabled={!sure || !pw}>Delete my account</button></form></Panel>;
};

const LinkBox: FC<{ link: string; note: string; onClose: () => void }> = ({ link, note, onClose }) => { const toast = useToast(); return <div className="linkbox" role="status"><p><b>{note}</b> Send it to that person privately. It is shown only once.</p><input readOnly aria-label="Link" value={link} onFocus={(e) => e.target.select()} /><div className="btn-row"><button className="btn btn-sm btn-primary" onClick={() => navigator.clipboard.writeText(link).then(() => toast("Link copied."), () => toast("Select the link and copy it.", "err"))}>Copy</button><button className="btn btn-sm" onClick={onClose}>Done</button></div></div>; };
export const TestersPanel: FC<{ users: AdminUser[]; onUsers: () => void }> = ({ users, onUsers }) => {
  const r = useLoad(api.adminTesters, 0), toast = useToast(), [label, setLabel] = useState(""), [link, setLink] = useState<{ link: string; note: string } | null>(null);
  const run = async (f: () => Promise<unknown>) => { try { await f(); await r.refresh(); onUsers(); } catch (e) { toast(say(e), "err"); } };
  return <Loaded r={r} what="Testers">{(d) => <>
    <Panel title="Testers" className="span-2" sub={`${d.users} of ${d.limit} accounts in use, including yours.`}>
      {link && <LinkBox {...link} onClose={() => setLink(null)} />}
      {d.registration === "invite" ? <form className="filters" onSubmit={(e) => { e.preventDefault(); void run(async () => { const x = await api.invite(label.trim()); setLink({ link: x.link, note: `Invitation for ${label.trim()}, valid until ${fmtWhen(x.expires_at)}.` }); setLabel(""); }); }}><label className="field">Invite <input maxLength={80} required placeholder="Who is it for?" value={label} onChange={(e) => setLabel(e.target.value)} /></label><button className="btn btn-primary" disabled={!label.trim()}>Make invitation link</button></form> : <p className="muted">Invitations are off on this server.</p>}
      {d.invites.length > 0 && <div className="table-wrap"><table className="data compact"><thead><tr><th>Invitation</th><th>State</th><th>Made</th><th /></tr></thead><tbody>{d.invites.map((i) => { const open = !i.used_at && !i.revoked_at && Date.parse(i.expires_at) > Date.now(); return <tr key={i.id}><td><b>{i.label}</b></td><td><Tone tone={i.used_at ? "ok" : open ? "warn" : "off"}>{i.used_at ? `Used by ${i.used_by ?? "a deleted account"}` : i.revoked_at ? "Withdrawn" : open ? `Open until ${fmtWhen(i.expires_at)}` : "Expired"}</Tone></td><td>{ago(i.created_at)}</td><td>{open && <button className="btn btn-sm" onClick={() => void run(() => api.revokeInvite(i.id))}>Withdraw</button>}</td></tr>; })}</tbody></table></div>}
      {users.some((u) => u.role !== "admin") && <div className="table-wrap"><table className="data compact"><thead><tr><th>Tester</th><th>Status</th><th>Joined</th><th /></tr></thead><tbody>{users.filter((u) => u.role !== "admin").map((u) => <tr key={u.id}><td><b>{u.username}</b>{u.display_name ? ` · ${u.display_name}` : ""}</td><td>{u.disabled ? <Tone tone="err">Suspended</Tone> : <Tone tone="ok">Active</Tone>}</td><td>{fmtWhen(u.created_at)}</td><td><div className="btn-row"><button className="btn btn-sm" disabled={u.disabled} onClick={() => void run(async () => { const x = await api.resetLink(u.id); setLink({ link: x.link, note: `New password link for ${u.username}, valid until ${fmtWhen(x.expires_at)}.` }); })}>Password link</button><button className="btn btn-sm" onClick={() => void run(() => api.suspend(u.id, !u.disabled))}>{u.disabled ? "Allow again" : "Suspend"}</button></div></td></tr>)}</tbody></table></div>}
    </Panel>
    <Panel title="Feedback" className="span-2">{d.feedback.length === 0 ? <Empty title="None yet" /> : <ul className="mk-events">{d.feedback.map((f) => <li key={f.id}><b>{f.username}</b> <span className="muted small">{f.kind} · {f.view || "no page"} · {ago(f.created_at)}</span><div>{f.message}</div></li>)}</ul>}</Panel></>}</Loaded>;
};
