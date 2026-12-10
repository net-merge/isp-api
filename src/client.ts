// Who is asking. Behind Cloudflare and a reverse proxy the connection comes from a proxy, and X-Forwarded-For is a list
// every proxy appends to: the client writes whatever it likes at the front. So the chain is walked back from the
// connection across the proxies we trust (Cloudflare's published ranges and private networks), and the first address
// that is not one of them is the client. CF-Connecting-IP is believed only when Cloudflare really is in that chain.
import { parseAddr, type Addr } from "./table";

// https://www.cloudflare.com/ips-v4 and /ips-v6 (checked 2026-12-10). They change rarely.
const CLOUDFLARE = [
  "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18",
  "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
  "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22", "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32",
  "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32",
];
const PRIVATE = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8", "169.254.0.0/16", "100.64.0.0/10", "::1/128", "fc00::/7", "fe80::/10"];

interface Cidr extends Addr {
  prefix: number;
}
const cidr = (s: string): Cidr => {
  const [ip, p] = s.split("/");
  return { ...parseAddr(ip)!, prefix: Number(p) };
};
const cloudflare = CLOUDFLARE.map(cidr);
const trusted = [...cloudflare, ...PRIVATE.map(cidr)];
const width = (v: 4 | 6) => BigInt(v === 4 ? 32 : 128);
const within = (a: Addr, list: Cidr[]) => list.some((c) => c.v === a.v && a.n >> (width(a.v) - BigInt(c.prefix)) === c.n >> (width(c.v) - BigInt(c.prefix)));

/**
 * The client's address.
 * @param trustProxy false when nothing sits in front of the server: then the connection is the client.
 */
export function clientAddr(forwardedFor: string | null, cfConnecting: string | null, peer: string, trustProxy: boolean): Addr | null {
  const connected = parseAddr(peer);
  if (!trustProxy) return connected;
  const chain = [...(forwardedFor ?? "").split(",").map((s) => s.trim()).filter(Boolean), peer];
  let viaCloudflare = false;
  for (let i = chain.length - 1; i >= 0; i--) {
    const a = parseAddr(chain[i]);
    if (!a) return null; // a proxy of ours would not write this
    if (!within(a, trusted)) return a;
    if (within(a, cloudflare)) viaCloudflare = true;
  }
  if (viaCloudflare && cfConnecting) {
    const c = parseAddr(cfConnecting);
    if (c && !within(c, trusted)) return c;
  }
  return connected;
}

/** The text a client is rate limited by: its address, or for IPv6 its /64 (anyone with one can use all of it). */
export function limitKey(a: Addr): string {
  return a.v === 4 ? a.n.toString() : (a.n >> 64n).toString(16) + "/64";
}
