// The address used as the rate-limit bucket for unauthenticated requests.
//
// X-Forwarded-For is text the client can write, so it is ignored by default
// and the socket's own peer address is used. Behind a reverse proxy, set
// BREAKOUT_TRUSTED_PROXY_HOPS to the number of proxies in front of Breakout:
// the address is then read that many entries from the RIGHT (the part written
// by our proxies), and only when the request came from a private address.
// Entries further left are client-supplied and are never used.
import type { Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import { isIP } from "node:net";
import { isPrivateHost } from "./config.ts";

const plain = (a: string) => a.replace(/^::ffff:(?=\d+\.)/i, "").replace(/%.*$/, "");

/** IPv4 as is; IPv6 by /64, because one subscriber usually controls a whole /64. */
export function bucket(address: string): string {
  const a = plain(address);
  if (isIP(a) !== 6) return a;
  const [head = "", tail] = a.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = tail === undefined ? h : [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return `${groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(":")}::/64`;
}

export function clientKey(c: Context, trustedHops: number): string {
  let peer: string | undefined;
  try { peer = getConnInfo(c).remote.address; } catch { /* no socket: in-process request */ }
  if (trustedHops > 0 && peer && isPrivateHost(plain(peer))) {
    const chain = (c.req.header("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const claimed = chain.at(-trustedHops);
    if (claimed && isIP(plain(claimed))) return bucket(claimed);
  }
  return peer ? bucket(peer) : "local";
}
