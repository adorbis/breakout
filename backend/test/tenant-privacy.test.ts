// Phase 0 regression tests: what one customer can learn about another, or
// about the platform owner. Two ordinary customers and the owner share one
// server. The TradeOS stub carries unmistakable owner values, and every GET
// route is swept for them, so a new route that leaks fails here too.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "../src/config.ts";
import { MIGRATIONS, Store } from "../src/db.ts";
import { createGateway } from "../src/gateway.ts";
import { createApp } from "../src/app.ts";
import { createBridge } from "../src/bridge/index.ts";
import { createBridgeClient } from "../src/bridge/client.ts";
import { createAlertsPoller } from "../src/alerts.ts";
import { createTradeOS } from "../src/tradeos.ts";
import { hashPassword } from "../src/auth.ts";
import { publicHealth, publicIntelligence } from "../src/ownerdata.ts";
import { bucket } from "../src/clientaddr.ts";
import { buildEvidence, renderEvidence } from "../src/copilot.ts";
import { createMarketData } from "../src/marketdata.ts";
import { configureLogger } from "../src/log.ts";

const ORIGIN = "http://breakout.test";
const fx = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/tradeos-bridge/${n}.json`, import.meta.url), "utf8"));
const MARK = "OWNERSECRET";
let dir: string, store: Store;

/** TradeOS with an owner marker in every account-derived field, plus the account's status words. */
const tradeosStub: typeof fetch = async (input) => {
  const p = new URL(String(input)).pathname;
  const send = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
  if (p === "/system/intelligence-health") {
    const b = fx("system_intelligence-health");
    Object.assign(b.engines.watchdog, { has_open_position: true, note: `${MARK} note`, last_cycle: { status: `${MARK} cycle`, positions_discovered: 3, positions_evaluated: 3,
      reasons: [`${MARK} reason`], coverage_detail: { books_failed: [{ broker_id: "upstox", account_id: `${MARK} acct`, reason: "x" }], not_evaluated: [{ symbol: `${MARK} pos`, reason: "x" }] } } });
    b.warnings = [`${MARK} warning`]; b.issues = [`${MARK} issue`];
    b.workers = { ...b.workers, W9: { reported_status: `${MARK} w9`.slice(0, 20), last_run_age_seconds: 1 } };
    return send(b);
  }
  if (p === "/ecosystem/health") {
    const b = fx("ecosystem_health");
    b.position_status = `${MARK} open`; b.broker_health = { [`upstox:${MARK}`]: true }; b.workers = { ...b.workers, W9: `${MARK}` };
    b.bus_tables = { ...b.bus_tables, position_intelligence: { age_sec: 5, contract_sec: 1, fresh: false } };
    return send(b);
  }
  const map: Record<string, string> = { "/health": "health", "/data/health": "data_health", "/market/sentiment": "market_sentiment", "/scanner/universe": "scanner_universe" };
  if (map[p]) return send(fx(map[p]));
  return new Response('{"detail":"Not Found"}', { status: 404 });
};
const ntfyLine = (id: string, title: string) => JSON.stringify({ id, time: 1763100000, event: "message", topic: "t", title, message: `${MARK} bought SBIN 25 lots`, priority: 4 });

function build(extra: Record<string, string> = {}) {
  const cfg = loadConfig({ BREAKOUT_ENV: "test", BREAKOUT_PUBLIC_ORIGIN: ORIGIN, BREAKOUT_COOKIE_SECURE: "false", BREAKOUT_DB_PATH: join(dir, "p.db"),
    BREAKOUT_LOGIN_RATE_PER_MIN: "1000", TRADEOS_BASE_URL: "http://127.0.0.1:9", TRADEOS_BRIDGE_ENABLED: "true",
    NTFY_BASE_URL: "http://127.0.0.1:9", NTFY_TOPIC: `${MARK}-topic`, NTFY_ALERT_OWNER: "owner", ...extra });
  const bridge = createBridge(cfg, createBridgeClient(cfg, Date.now, tradeosStub));
  const alerts = createAlertsPoller(cfg, store, async () => new Response([ntfyLine("p1", "WATCH SBIN CE"), ntfyLine("p2", "SL HIT SBIN")].join("\n"), { status: 200 }));
  return { cfg, bridge, alerts, app: createApp({ cfg, store, gateway: createGateway(cfg), bridge, alerts }) };
}
type App = ReturnType<typeof build>["app"];
async function call(app: App, path: string, cookie: string, method = "GET", body?: unknown) {
  const res = await app.request(`/api${path}`, { method, headers: { "content-type": "application/json", origin: ORIGIN, cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as any };
}
async function login(app: App, u: string) {
  const res = await app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ username: u, password: `${u}-password-123` }) });
  assert.equal(res.status, 200, u);
  return res.headers.get("set-cookie")!.split(";")[0]!;
}

before(async () => {
  configureLogger("error", () => {});
  dir = mkdtempSync(join(tmpdir(), "breakout-privacy-"));
  store = new Store(join(dir, "p.db"));
  for (const u of ["owner", "custa", "custb"]) store.createUser(randomUUID(), u, await hashPassword(`${u}-password-123`));
  store.setRole("owner", "admin");
  // Both customers watch the symbol the owner trades: the case that used to copy alert text to them.
  for (const u of ["owner", "custa", "custb"]) {
    const id = store.findUserByName(u)!.id; const wl = store.createWatchlist(randomUUID(), id, "Mine");
    store.addWatchlistItem(wl.id, id, { exchange: "NSE", symbol: "SBIN", instrument_key: null, note: null });
  }
});
after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });

test("T1 position monitoring: customers are refused, the owner still sees it", async () => {
  const { app } = build();
  const [a, o] = [await login(app, "custa"), await login(app, "owner")];
  for (const p of ["/intel/wf08", "/positions"]) assert.equal((await call(app, p, a)).status, 403, p);
  const r = await call(app, "/intel/wf08", o);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.has_open_position, true);
  assert.equal((await call(app, "/positions", o)).status, 200);
});

test("T2 sweep: no GET route gives a customer any owner value; market information still arrives", async () => {
  const { app, alerts } = build();
  await alerts.pollOnce();
  const [a, o] = [await login(app, "custa"), await login(app, "owner")];
  const routes = [...new Set(app.routes.filter((r) => r.method === "GET" && r.path.startsWith("/api/") && !r.path.includes("*") && !r.path.includes(":")).map((r) => r.path.slice(4)))];
  assert.ok(routes.length >= 35, `route list looks wrong: ${routes.length}`);
  const q: Record<string, string> = { "/intel/next-candle": "?key=NSE_EQ|INE062A01020" };
  const leaks: string[] = []; let ownerSaw = 0;
  for (const p of routes) {
    const path = p + (q[p] ?? (/^\/(instruments|copilot)/.test(p) ? "?exchange=NSE&symbol=SBIN&q=SBIN" : ""));
    const mine = await call(app, path, a);
    if (mine.text.includes(MARK) || /has_open_position|positions_discovered/.test(mine.text)) leaks.push(p);
    if ((await call(app, path, o)).text.includes(MARK)) ownerSaw++;
  }
  assert.deepEqual(leaks, []);
  assert.ok(ownerSaw >= 6, `the marker must reach the owner, or this test proves nothing (${ownerSaw})`);

  const eng = (await call(app, "/intel/engines", a)).body.data;
  assert.ok(eng.regime.label, "regime is market information");
  assert.ok(!eng.engines.some((e: any) => e.id === "watchdog"));
  const eco = (await call(app, "/intel/health", a)).body.ecosystem.data;
  assert.equal(eco.position_status, null);
  assert.deepEqual(eco.brokers, []);
  assert.ok(eco.workers.length > 0 && !eco.workers.some((w: any) => w.id === "W9"));
  assert.ok(!eco.buses.some((b: any) => b.name === "position_intelligence"));
  const rep = (await call(app, "/integrations", a)).body;
  const n = rep.summary; assert.equal(n.connected + n.degraded_or_stale + n.pending + n.unavailable_or_off, rep.entries.length);
});

test("T3 AI evidence and saved snapshots carry no owner reading; the safe answer is the default", async () => {
  const { app, bridge, cfg } = build();
  const deps = { bridge, tradeos: createTradeOS(cfg), marketdata: createMarketData(cfg), userId: "u" };
  assert.doesNotMatch(renderEvidence(await buildEvidence(null, deps)), new RegExp(MARK));
  assert.match(renderEvidence(await buildEvidence(null, { ...deps, ownerView: true })), new RegExp(MARK));
  const a = await login(app, "custa");
  const saved = await call(app, "/analyses", a, "POST", { exchange: "NSE", symbol: "SBIN", interval: "30minute", note: "n" });
  assert.equal(saved.status, 201, saved.text);
  assert.doesNotMatch(saved.text, new RegExp(MARK));
});

test("T4 alerts: customers cannot list, count, acknowledge, trigger or be notified; the owner can", async () => {
  const { app, alerts } = build();
  await alerts.pollOnce();
  const [a, b, o] = [await login(app, "custa"), await login(app, "custb"), await login(app, "owner")];
  assert.equal((await call(app, "/alerts", o)).body.alerts.length, 2);
  assert.equal((await call(app, "/badges", o)).body.alerts_unacknowledged, 2);
  assert.ok((await call(app, "/notifications", o)).body.notifications.length >= 1);
  const lastPoll = alerts.status().last_poll_at;
  for (const c of [a, b]) {
    const r = await call(app, "/alerts", c);
    assert.deepEqual(r.body.alerts, []);
    assert.equal(r.body.status.topic, ""); assert.equal(r.body.status.latest_alert_at, null);
    assert.equal((await call(app, "/badges", c)).body.alerts_unacknowledged, 0);
    assert.equal((await call(app, "/alerts/ack", c, "POST", { ids: ["p1"] })).body.acknowledged, 0, "a guessed id is not confirmed");
    assert.equal((await call(app, "/alerts/ack", c, "POST", { ids: "all" })).body.acknowledged, 0);
    await new Promise((r2) => setTimeout(r2, 3));
    assert.equal((await call(app, "/alerts/refresh", c, "POST")).body.status.topic, "");
    assert.deepEqual((await call(app, "/notifications", c)).body.notifications, [], "watching the same symbol must not copy the owner's alert");
  }
  assert.equal(alerts.status().last_poll_at, lastPoll, "a customer cannot trigger a read of the owner's topic");
  assert.equal((await call(app, "/badges", o)).body.alerts_unacknowledged, 2, "customers changed nothing");
});

test("T5 alerts: two owners' rows stay apart, and rows from before ownership belong to nobody", () => {
  const f = join(dir, "old.db"); const old = new DatabaseSync(f);
  for (const m of MIGRATIONS.slice(0, 8)) old.exec(m);
  old.exec("PRAGMA user_version = 8");
  old.exec("INSERT INTO users (id, username, password_hash, created_at) VALUES ('ua','a','h','t'),('ub','b','h','t')");
  old.exec("INSERT INTO alerts (id, source, topic, event_time, message, received_at) VALUES ('old1','s','t','2026-01-01','legacy','t')");
  old.close();
  const s = new Store(f);
  try {
    const row = (id: string, user_id: string) => ({ id, user_id, source: "s", topic: "t", event_time: "2026-01-02", title: null, message: id, priority: null, tags: "[]" });
    s.insertAlert(row("x1", "ua")); s.insertAlert(row("x2", "ub"));
    assert.deepEqual(s.listAlerts("ua").map((r) => r.id), ["x1"]);
    assert.deepEqual(s.listAlerts("ub").map((r) => r.id), ["x2"]);
    assert.equal(s.acknowledgeAlerts("ua", ["x2", "old1"]), 0);
    assert.equal(s.countUnacknowledgedAlerts("ua"), 1);
    assert.equal(s.latestAlert("ub")!.id, "x2");
  } finally { s.close(); }
});

test("T6 the alert topic is not read without a real administrator as its owner", async () => {
  let reads = 0; const f: typeof fetch = async () => { reads++; return new Response("", { status: 200 }); };
  const base = build().cfg;
  const none = createAlertsPoller({ ...base, NTFY_ALERT_OWNER: undefined }, store, f);
  assert.equal(none.configured, false); assert.match(none.status().reason!, /NTFY_ALERT_OWNER/);
  for (const name of ["nobody", "custa"]) {  // unknown, and an ordinary customer (e.g. someone who registered the name)
    const p = createAlertsPoller({ ...base, NTFY_ALERT_OWNER: name }, store, f);
    assert.equal((await p.pollOnce()).state, "unavailable", name);
    assert.equal(p.ownerId(), null);
  }
  await none.pollOnce();
  assert.equal(reads, 0);
});

test("T7 sign-in limit over a real socket: a changing X-Forwarded-For no longer resets it", async () => {
  const { app } = build({ BREAKOUT_LOGIN_RATE_PER_MIN: "3", BREAKOUT_REGISTRATION: "open" });
  const srv = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise((r) => setTimeout(r, 50));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const post = async (p: string, body: unknown, i: number) => { const r = await fetch(url + p, { method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": `203.0.113.${i}` }, body: JSON.stringify(body) }); await r.text(); return r.status; };
  try {
    const seen: number[] = []; for (let i = 0; i < 6; i++) seen.push(await post("/api/auth/login", { username: "custa", password: "wrong" }, i));
    assert.deepEqual(seen, [401, 401, 401, 429, 429, 429]);
    const reg: number[] = []; for (let i = 0; i < 4; i++) reg.push(await post("/api/auth/register", {}, i));
    assert.deepEqual(reg, [400, 400, 400, 429]);
    const con: number[] = []; for (let i = 0; i < 4; i++) con.push(await post("/api/public/contact", {}, i));
    assert.deepEqual(con, [400, 400, 400, 429]);
  } finally { srv.close(); }
});

test("T8 behind one trusted proxy: visitors have separate limits, and forged entries are ignored", async () => {
  const { app } = build({ BREAKOUT_LOGIN_RATE_PER_MIN: "2", BREAKOUT_TRUSTED_PROXY_HOPS: "1" });
  const hit = async (peer: string, xff?: string) => (await app.request("/api/auth/login", { method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", ...(xff ? { "x-forwarded-for": xff } : {}) }, body: JSON.stringify({ username: "custa", password: "wrong" }) },
    { incoming: { socket: { remoteAddress: peer } } })).status;
  // The proxy appends the real address, so whatever the client wrote stands to its left.
  const forged = []; for (let i = 0; i < 4; i++) forged.push(await hit("172.18.0.1", `10.0.0.${i}, 198.51.100.7`));
  assert.deepEqual(forged, [401, 401, 429, 429]);
  assert.equal(await hit("172.18.0.1", "198.51.100.8"), 401, "another visitor is unaffected");
  // Reached directly from a public address: the header is not believed even with a proxy configured.
  const direct = []; for (let i = 0; i < 3; i++) direct.push(await hit("192.0.2.50", `198.51.100.${100 + i}`));
  assert.deepEqual(direct, [401, 401, 429]);
  // Garbage or a missing header falls back to the proxy's own address.
  const junk = [await hit("172.18.0.1", "not-an-ip"), await hit("172.18.0.1"), await hit("::ffff:172.18.0.1", "junk2")];
  assert.deepEqual(junk, [401, 401, 429]);
});

test("T9 address buckets: IPv6 counts by /64", () => {
  assert.equal(bucket("2001:db8:1:2:aaaa::1"), bucket("2001:db8:1:2:bbbb:cccc:dddd:eeee"));
  assert.notEqual(bucket("2001:db8:1:2::1"), bucket("2001:db8:1:3::1"));
  assert.equal(bucket("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(bucket("::ffff:192.0.2.1"), "192.0.2.1");
  assert.equal(bucket("::1"), "0:0:0:0::/64");
});

test("T10 the TradeOS watchlist is the owner's: customers are refused, their own lists still work", async () => {
  const { app } = build();
  const [a, o] = [await login(app, "custa"), await login(app, "owner")];
  assert.equal((await call(app, "/watchlist", a)).status, 403);
  assert.equal((await call(app, "/watchlist", o)).status, 200);
  assert.ok((await call(app, "/watchlists", a)).body.watchlists.length >= 1);
});

test("T11 an engine, worker or bus Breakout does not know is hidden from customers", async () => {
  const { bridge } = build();
  const i = await bridge.intelligence(), h = await bridge.health();
  assert.ok(i.state === "ok" && h.ecosystem.state === "ok");
  i.data.engines.push({ ...i.data.engines[0]!, id: "new_engine" });
  h.ecosystem.data.workers.push({ id: "W99", status: "OK" });
  h.ecosystem.data.buses.push({ ...h.ecosystem.data.buses[0]!, name: "new_bus" });
  assert.doesNotMatch(JSON.stringify([publicIntelligence(i), publicHealth(h)]), /new_engine|W99|new_bus/);
  assert.match(JSON.stringify(publicIntelligence(i)), /market_regime/);
  assert.match(JSON.stringify(publicHealth(h)), /market_bus/);
});
