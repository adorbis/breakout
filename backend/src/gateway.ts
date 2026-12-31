// Adorbis AI Gateway access. The key stays in this process: it is passed to
// the provider for the Authorization header and is never serialised outward.
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { APICallError } from "ai";
import type { Config } from "./config.ts";

export type ModelStatus = "unverified" | "verified" | "unavailable";
export interface ModelInfo { id: string; status: ModelStatus; checkedAt: string | null; note: string | null }

export interface GatewayError {
  code: "gateway_unconfigured" | "gateway_auth" | "gateway_credits" | "gateway_rate_limited"
      | "gateway_timeout" | "gateway_unavailable" | "model_unavailable" | "gateway_error";
  message: string;     // safe to show to the user
  httpStatus: number;  // status Breakout returns for a pre-stream failure
  retryable: boolean;
}

interface Options { name: string; label: string; own: boolean; baseURL: string; apiKey: string | undefined; models: string[]; defaultModel: string; newTokenLimit?: boolean; minTokens?: number; fetchImpl?: typeof fetch }

/** Some models count their hidden reasoning in the length limit, so a short limit can leave no answer. OpenAI's newer models also renamed it. */
const limits = (f: typeof fetch, min: number, rename: boolean): typeof fetch => (async (url, init) => {
  if (typeof init?.body !== "string") return f(url, init);
  const { max_tokens, ...rest } = JSON.parse(init.body) as Record<string, unknown>;
  return f(url, { ...init, body: JSON.stringify(typeof max_tokens === "number" ? { ...rest, [rename ? "max_completion_tokens" : "max_tokens"]: Math.max(max_tokens, min) } : rest) });
}) as typeof fetch;

/** One AI connection: the server's own, or one person's (`own`), whose errors are worded for that person. */
export function makeGateway(o: Options) {
  const f = o.minTokens ? limits(o.fetchImpl ?? fetch, o.minTokens, Boolean(o.newTokenLimit)) : o.fetchImpl;
  const provider = o.apiKey
    ? createOpenAICompatible({ name: o.name, baseURL: o.baseURL, apiKey: o.apiKey, includeUsage: true, ...(f ? { fetch: f } : {}) })
    : null;

  // Catalogue = published identifiers; status changes only on real evidence.
  const models = new Map<string, ModelInfo>(o.models.map((id) => [id, { id, status: "unverified", checkedAt: null, note: null }]));
  const auto = models.get("adorbis/auto");
  if (auto) auto.note = "Alias. On the Free plan it picks quick, writing or code from the message; on paid plans it uses writing (per Adorbis docs).";

  function mark(id: string, status: ModelStatus): void {
    const m = models.get(id);
    if (m) { m.status = status; m.checkedAt = new Date().toISOString(); }
  }

  return {
    configured: provider !== null,
    own: o.own, label: o.label,
    defaultModel: o.defaultModel,
    listModels: (): ModelInfo[] => [...models.values()].map((m) => ({ ...m })),
    isSelectable: (id: string) => models.has(id) && models.get(id)!.status !== "unavailable",
    chatModel: (id: string) => {
      if (!provider) throw new Error("gateway not configured");
      return provider.chatModel(id);
    },
    markVerified: (id: string) => mark(id, "verified"),
    markUnavailable: (id: string) => mark(id, "unavailable"),
    explain: (e: unknown): GatewayError => {
      const x = classifyGatewayError(e); if (!o.own) return x;
      const text: Partial<Record<GatewayError["code"], string>> = {
        gateway_auth: `${o.label} did not accept your key. Check it on the AI key page.`,
        gateway_credits: `Your ${o.label} credits are used up. Add credits with ${o.label}, then try again.`,
        gateway_rate_limited: `${o.label} is limiting requests on your key. Wait a little and try again.`,
        model_unavailable: `Your ${o.label} account cannot use this model. Choose another on the AI key page.`,
      };
      return { ...x, message: text[x.code] ?? x.message.replaceAll("The AI gateway", o.label) };
    },
  };
}
export const createGateway = (cfg: Config, fetchImpl?: typeof fetch) => makeGateway({ name: "adorbis", label: "Adorbis AI", own: false, baseURL: cfg.ADORBIS_BASE_URL, apiKey: cfg.ADORBIS_API_KEY, models: cfg.ADORBIS_MODELS, defaultModel: cfg.ADORBIS_DEFAULT_MODEL, ...(fetchImpl ? { fetchImpl } : {}) });
export type Gateway = ReturnType<typeof createGateway>;

export const TIMEOUT: GatewayError = { code: "gateway_timeout", message: "The AI gateway did not respond in time. Retry, or choose a faster model.", httpStatus: 504, retryable: true };

const MODEL_ERROR = /model.*(not found|not available|unsupported|invalid|does not exist|not enabled)|unknown model/i;

/** Map a provider failure to a user-safe message. Raw bodies are never surfaced. */
export function classifyGatewayError(err: unknown): GatewayError {
  const e = unwrap(err);
  if (e instanceof APICallError) {
    const s = e.statusCode ?? 0;
    const body = typeof e.responseBody === "string" ? e.responseBody.slice(0, 2000) : "";
    if (s === 403 && /model_access_denied|no_eligible_providers/.test(body)) return { code: "model_unavailable", message: "The selected model is not included in this account's plan. Choose another model.", httpStatus: 400, retryable: false };
    if (s === 401 || s === 403 || (s === 400 && /api key/i.test(body))) return { code: "gateway_auth", message: "The AI gateway rejected Breakout's credentials. An administrator must check the Adorbis API key.", httpStatus: 502, retryable: false };
    if (s === 402) return { code: "gateway_credits", message: "The AI gateway reports that the account's credits or spending limit are exhausted.", httpStatus: 502, retryable: false };
    if (s === 429) return { code: "gateway_rate_limited", message: "The AI gateway is rate-limiting requests. Wait a little and retry.", httpStatus: 429, retryable: true };
    if ((s === 400 || s === 404 || s === 422) && MODEL_ERROR.test(body)) return { code: "model_unavailable", message: "The selected model is not available for this account. Choose another model.", httpStatus: 400, retryable: false };
    if (s >= 500) return { code: "gateway_unavailable", message: "The AI gateway or its upstream provider failed. Retry shortly.", httpStatus: 502, retryable: true };
    return { code: "gateway_error", message: `The AI gateway returned an error (HTTP ${s}).`, httpStatus: 502, retryable: false };
  }
  if (isTimeout(e)) return TIMEOUT;
  return { code: "gateway_unavailable", message: "The AI gateway could not be reached.", httpStatus: 502, retryable: true };
}

function unwrap(err: unknown): unknown {
  // RetryError wraps the last attempt's error.
  const last = (err as { lastError?: unknown } | null)?.lastError;
  return last ?? err;
}

function isTimeout(e: unknown): boolean {
  const name = (e as { name?: string } | null)?.name ?? "";
  const cause = (e as { cause?: { name?: string } } | null)?.cause?.name ?? "";
  return name === "TimeoutError" || cause === "TimeoutError" || /timeout/i.test(String((e as Error)?.message ?? ""));
}
