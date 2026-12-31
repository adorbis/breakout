// Optional read-only broker view, one connection per customer.
//
// Each connection points at that customer's OWN adapter + OpenAlgo pair: one
// OpenAlgo instance serves exactly one broker login, so instances are never
// shared. The operator registers it (cli.ts connect-broker); a customer cannot
// type an address here, which would let them aim this server at any host.
// The only call made is POST /v1/account, which the adapter answers from
// OpenAlgo's position, holding and order-status READ endpoints.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { isPrivateHost } from "../config.ts";
import { sign } from "../marketdata.ts";
import type { Store } from "../db.ts";

const keyOf = (secret: string) => createHash("sha256").update(`breakout-broker:${secret}`).digest();
export function seal(secret: string, userId: string, text: string): string {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", keyOf(secret), iv); c.setAAD(Buffer.from(userId)); const d = Buffer.concat([c.update(text, "utf8"), c.final()]); return [iv, c.getAuthTag(), d].map((b) => b.toString("base64")).join(".");
}
/** Bound to the user id: a row copied to another account does not decrypt. */
export function unseal(secret: string, userId: string, sealed: string): string {
  const [iv, tag, d] = sealed.split(".").map((x) => Buffer.from(x, "base64")); const c = createDecipheriv("aes-256-gcm", keyOf(secret), iv!); c.setAAD(Buffer.from(userId)); c.setAuthTag(tag!); return Buffer.concat([c.update(d!), c.final()]).toString("utf8");
}
const num = z.number().nullable();
const Account = z.object({ source: z.literal("openalgo"), as_of: z.string().datetime({ offset: true }),
  positions: z.array(z.object({ symbol: z.string(), exchange: z.string(), product: z.string(), qty: z.number(), avg_price: num, ltp: num, pnl: num })).max(500),
  holdings: z.array(z.object({ symbol: z.string(), exchange: z.string(), qty: z.number(), pnl: num })).max(1000),
  orders: z.array(z.object({ symbol: z.string(), action: z.string(), qty: num, price: num, status: z.string(), time: z.string() })).max(1000) });
export type AccountData = z.infer<typeof Account>;
export interface BrokerView { state: "not_connected" | "ok" | "stale" | "error"; label: string | null; checked_at: string | null; last_ok_at: string | null; error: string | null; account: AccountData | null }
interface Row { user_id: string; label: string; adapter_url: string; key_enc: string; last_ok_at: string | null; last_error: string | null }
export const BROKER_MAX_AGE_MS = 180_000;

export class BrokerReader {
  private cache = new Map<string, { data: AccountData; at: number }>(); private checked = new Map<string, number>();
  private readonly store: Store; private readonly secret: string | undefined; private readonly f: typeof fetch;
  constructor(store: Store, secret: string | undefined, f: typeof fetch = fetch) { this.store = store; this.secret = secret; this.f = f; }
  private row(u: string) { return this.store.db.prepare("SELECT * FROM broker_connections WHERE user_id = ?").get(u) as unknown as Row | undefined; }
  users(): string[] { return (this.store.db.prepare("SELECT user_id FROM broker_connections").all() as { user_id: string }[]).map((r) => r.user_id); }
  connect(userId: string, label: string, url: string, key: string) {
    if (!this.secret) throw new Error("BREAKOUT_SECRET_KEY is not set."); const u = new URL(url); if (!/^https?:$/.test(u.protocol) || !isPrivateHost(u.hostname)) throw new Error("The adapter must be on a private address."); if (key.length < 32) throw new Error("The adapter key must be at least 32 characters.");
    this.store.db.prepare("INSERT OR REPLACE INTO broker_connections (user_id,label,adapter_url,key_enc,created_at) VALUES (?,?,?,?,?)").run(userId, label.slice(0, 60), u.origin, seal(this.secret, userId, key), new Date().toISOString()); this.cache.delete(userId);
  }
  disconnect(userId: string): boolean { this.cache.delete(userId); this.checked.delete(userId); return Number(this.store.db.prepare("DELETE FROM broker_connections WHERE user_id = ?").run(userId).changes) > 0; }
  async refresh(userId: string): Promise<void> {
    const r = this.row(userId); if (!r) return; this.checked.set(userId, Date.now()); let error: string | null = null;
    try {
      if (!this.secret) throw new Error("The server cannot unlock this connection: BREAKOUT_SECRET_KEY is not set.");
      const key = unseal(this.secret, userId, r.key_enc), path = "/v1/account", body = "{}", ts = String(Math.floor(Date.now() / 1000)), nonce = randomBytes(16).toString("hex");
      const res = await this.f(`${r.adapter_url}${path}`, { method: "POST", body, redirect: "error", signal: AbortSignal.timeout(8000), headers: { "content-type": "application/json", "x-breakout-ts": ts, "x-breakout-nonce": nonce, "x-breakout-user": userId, "x-breakout-signature": sign(key, ts, nonce, "POST", path, body) } });
      const j = await res.json().catch(() => null) as { error?: { message?: string } } | null; if (!res.ok) throw new Error(String(j?.error?.message ?? `HTTP ${res.status}`).slice(0, 200));
      const p = Account.safeParse(j); if (!p.success) throw new Error("The broker response had an unexpected shape."); if (!this.row(userId)) return; this.cache.set(userId, { data: p.data, at: Date.now() });
    } catch (e) { error = e instanceof Error ? (e.name === "TimeoutError" ? "The broker connection did not answer in time." : e.message === "fetch failed" ? "The broker connection could not be reached." : e.message) : "Unknown error"; }
    this.store.db.prepare("UPDATE broker_connections SET last_error = ?, last_ok_at = COALESCE(?, last_ok_at) WHERE user_id = ?").run(error, error ? null : new Date().toISOString(), userId);
  }
  view(userId: string, now = Date.now()): BrokerView {
    const r = this.row(userId); if (!r) return { state: "not_connected", label: null, checked_at: null, last_ok_at: null, error: null, account: null };
    const c = this.cache.get(userId), ck = this.checked.get(userId), fresh = c && now - c.at <= BROKER_MAX_AGE_MS;
    return { state: fresh && !r.last_error ? "ok" : c ? "stale" : "error", label: r.label, checked_at: ck ? new Date(ck).toISOString() : null, last_ok_at: r.last_ok_at, error: r.last_error ?? (c ? null : "Not read yet."), account: c?.data ?? null };
  }
}
