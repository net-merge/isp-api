// isp-api: which provider (ISP) an IP address belongs to. Free, no key, no logs.
//
//   GET /           the address asking:  {"ip":"49.36.1.2","asn":55836,"name":"Reliance Jio Infocomm Limited","short":"Jio"}
//   GET /<address>  any public address, the same answer
//   GET /healthz    {"ok":true,"ranges":489858,"updated":"2026-12-01"}
//
// Nothing is logged or stored: an address is looked up in memory and forgotten. Data: DB-IP's IP to ASN Lite
// (https://db-ip.com, CC BY 4.0), downloaded weekly (see data.ts).
import { clientAddr, limitKey } from "./client";
import { Data } from "./data";
import { isPublic, parseAddr, type Addr } from "./table";

const ATTRIBUTION = "IP to ASN data by DB-IP.com (https://db-ip.com), CC BY 4.0";
const HOUR_MS = 60 * 60 * 1000;

export interface Options {
  data: Data;
  trustProxy: boolean; // true behind Cloudflare and a reverse proxy
  perMinute?: number; // requests per client per minute
}

const headers = {
  "content-type": "application/json",
  "access-control-allow-origin": "*",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-data-source": ATTRIBUTION,
};
const reply = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, ...extra } });

const show = (a: Addr) => (a.v === 4 ? [24n, 16n, 8n, 0n].map((s) => (a.n >> s) & 255n).join(".") : v6Text(a.n));
function v6Text(n: bigint): string {
  const g = Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(112 - 16 * i)) & 0xffffn));
  let best = -1, len = 0; // the longest run of zero groups becomes "::"
  for (let i = 0; i < 8; ) {
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > len && j - i > 1) (best = i), (len = j - i);
    i = j > i ? j : i + 1;
  }
  const hex = g.map((x) => x.toString(16));
  return best < 0 ? hex.join(":") : `${hex.slice(0, best).join(":")}::${hex.slice(best + len).join(":")}`;
}

/** A per-client counter that resets each minute. Entries for quiet clients are dropped at the reset. */
class Limiter {
  private counts = new Map<string, number>();
  private windowStart = Date.now();
  constructor(private max: number) {}
  allow(key: string, now = Date.now()): boolean {
    if (now - this.windowStart >= 60_000) (this.counts = new Map()), (this.windowStart = now);
    const n = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, n);
    return n <= this.max;
  }
}

export function handler(o: Options) {
  const limiter = new Limiter(o.perMinute ?? 120);
  return (req: Request, peer: string): Response => {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...headers, "access-control-allow-methods": "GET" } });
    if (req.method !== "GET" && req.method !== "HEAD") return reply({ error: "only GET" }, 405);
    if (url.pathname === "/healthz") {
      const ok = o.data.table.size > 0;
      return reply({ ok, ranges: o.data.table.size, updated: o.data.loadedAt ? new Date(o.data.loadedAt).toISOString().slice(0, 10) : null }, ok ? 200 : 503);
    }
    const client = clientAddr(req.headers.get("x-forwarded-for"), req.headers.get("cf-connecting-ip"), peer, o.trustProxy);
    if (!client) return reply({ error: "could not tell your address" }, 400);
    if (!limiter.allow(limitKey(client))) return reply({ error: "too many requests" }, 429, { "retry-after": "60" });

    const asked = decodeURIComponent(url.pathname.slice(1));
    const a = asked === "" || asked === "json" ? client : parseAddr(asked);
    if (!a) return reply({ error: "not an IP address" }, 400);
    if (!isPublic(a)) return reply({ ip: show(a), error: "private or reserved address" }, 404);
    if (o.data.table.size === 0) return reply({ error: "the table is still loading" }, 503, { "retry-after": "30" });
    const isp = o.data.table.lookup(a);
    if (!isp) return reply({ ip: show(a), error: "no provider known for this address" }, 404);
    return reply({ ip: show(a), asn: isp.asn, name: isp.name, short: isp.short });
  };
}

if (import.meta.main) {
  const data = new Data(process.env.DATA_DIR ?? "./data");
  await data.refresh(); // at start: the stored table if fresh, else a download
  setInterval(() => void data.refresh(), HOUR_MS); // weekly in effect: it downloads only once the table is a week old
  const handle = handler({ data, trustProxy: process.env.TRUST_PROXY === "1", perMinute: Number(process.env.PER_MINUTE) || 120 });
  const server = Bun.serve({
    port: Number(process.env.PORT) || 8080,
    hostname: process.env.HOST ?? "0.0.0.0",
    fetch: (req, srv) => handle(req, srv.requestIP(req)?.address ?? ""),
  });
  console.log(`isp-api on :${server.port}, ${data.table.size} ranges`);
}
