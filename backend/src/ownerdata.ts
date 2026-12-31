// TradeOS watches ONE brokerage account: the platform owner's. Several of its
// feeds mix that account's state with market information. Everything derived
// from the account is removed here for every signed-in user who is not an
// administrator, before it reaches a response, an AI prompt or a saved
// snapshot. Market information passes through unchanged.
//
// Free text (notes, warnings, issues) cannot be checked for position details,
// so it is removed rather than filtered.
import type { AuthUser } from "./auth.ts";
import type { BridgeFeed } from "./bridge/index.ts";
import type { IntelligenceData } from "./bridge/intelligence.ts";
import type { PlatformHealth } from "./bridge/health.ts";
import type { CapabilityReport } from "./capabilities.ts";
import { summarize, type IntegrationsReport } from "./integrations.ts";

export const OWNER_ONLY = "This reading describes the platform owner's own account and is visible to administrators only.";
// Allowlists: an engine, worker or bus TradeOS adds later stays hidden from
// customers until someone has checked that it holds market information only.
const MARKET_ENGINES = new Set(["market_regime", "sector_rotation", "sector_pulse", "scanner"]);
const MARKET_WORKERS = new Set(["W1", "W2", "W3", "W4", "W5", "W7", "W8", "W10", "W11", "W12", "W13", "W16", "W18"]);
const MARKET_BUSES = new Set(["market_bus", "sector_bus", "news_cache", "oi_walls", "earnings_bus", "intel_events_bus"]);

export const seesOwnerData = (user: Pick<AuthUser, "role">): boolean => user.role === "admin";

export function publicIntelligence(f: BridgeFeed<IntelligenceData>): BridgeFeed<IntelligenceData> {
  if (f.state !== "ok") return f;
  return { ...f, data: { ...f.data,
    engines: f.data.engines.filter((e) => MARKET_ENGINES.has(e.id)),
    workers: f.data.workers.filter((w) => MARKET_WORKERS.has(w.id)),
    warnings: [], issues: [] } };
}

export function publicHealth(h: PlatformHealth): PlatformHealth {
  if (h.ecosystem.state !== "ok") return h;
  const d = h.ecosystem.data;
  return { ...h, ecosystem: { ...h.ecosystem, data: { ...d,
    workers: d.workers.filter((w) => MARKET_WORKERS.has(w.id)),
    buses: d.buses.filter((b) => MARKET_BUSES.has(b.name)),
    brokers: [], position_status: null } } };
}

export function publicCapabilities(r: CapabilityReport): CapabilityReport {
  return { ...r, items: r.items.map((c) => {
    if (c.id === "wf08") return { ...c, state: "unavailable", mode: "none", source: null, as_of: null, age_seconds: null, summary: OWNER_ONLY, detail: [] };
    if (c.id === "next_candle") return { ...c, detail: c.detail.filter((l) => !/^TradeOS (W9|did not report a W9)/.test(l)) };
    return c;
  }) };
}

export function publicIntegrations(r: IntegrationsReport): IntegrationsReport {
  const entries = r.entries.map((e) => {
    switch (e.id) {
      case "wf08": return { ...e, state: "not_configured" as const, mode: null, detail: OWNER_ONLY };
      case "alerts": return { ...e, state: "not_configured" as const, mode: null, detail: "No alert source is connected to your account." };
      case "w9": return { ...e, detail: "W9 has no verified external interface yet." };
      // A connection failure keeps its reason; a reading names the workers, so it does not.
      case "tradeos_health": return e.state !== "connected" && e.state !== "degraded" ? e : { ...e, detail: "Overall state only; per-worker detail is visible to administrators." };
      default: return e;
    }
  });
  return { ...r, entries, summary: summarize(entries) };
}
