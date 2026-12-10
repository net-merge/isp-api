// The address tables: DB-IP's "IP to ASN Lite" and "IP to Country Lite" (https://db-ip.com, CC BY 4.0), CSV files of
// address ranges sorted by address, IPv4 first, IPv6 after.

export interface Isp {
  asn: number;
  name: string; // the registered organisation, tidied: "Bharti Airtel Limited"
  short: string; // the name people use: "Airtel"
}

export interface Addr {
  v: 4 | 6;
  n: bigint;
}

/** Parses an IPv4 or IPv6 address, or returns null. ::ffff:1.2.3.4 is the IPv4 address. */
export function parseAddr(raw: string): Addr | null {
  const s = raw.trim().replace(/^\[(.*)\]$/, "$1").replace(/%.*$/, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) {
    const p = s.split(".").map(Number);
    if (p.some((x) => x > 255)) return null;
    return { v: 4, n: BigInt(((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3]) };
  }
  if (!s.includes(":") || !/^[0-9a-fA-F:.]+$/.test(s)) return null;
  let head = s, tail4: number[] = [];
  const m = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s); // an IPv4 address written at the end
  if (m) {
    const four = parseAddr(m[2]);
    if (!four) return null;
    head = m[1] + "0:0";
    tail4 = [Number(four.n >> 16n), Number(four.n & 0xffffn)];
  }
  const halves = head.split("::");
  if (halves.length > 2) return null;
  const groups = (part: string) => (part === "" ? [] : part.split(":"));
  const left = groups(halves[0]), right = halves.length === 2 ? groups(halves[1]) : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 2 && missing < 1) || (halves.length === 1 && missing !== 0)) return null;
  const all = [...left, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...right];
  if (all.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null;
  let n = all.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g, 16)), 0n);
  if (tail4.length) n = (n & ~0xffffffffn) | (BigInt(tail4[0]) << 16n) | BigInt(tail4[1]);
  return n >> 32n === 0xffffn ? { v: 4, n: n & 0xffffffffn } : { v: 6, n };
}

/** Whether an address is private, loopback, link-local, CGNAT, multicast or reserved: no provider owns those. */
export function isPublic(a: Addr): boolean {
  if (a.v === 4) {
    const x = Number(a.n), b = (s: number) => (x >>> s) & 255;
    return !(b(24) === 0 || b(24) === 10 || b(24) === 127 || b(24) >= 224 || (b(24) === 100 && (b(16) & 0xc0) === 64) ||
      (b(24) === 169 && b(16) === 254) || (b(24) === 172 && (b(16) & 0xf0) === 16) || (b(24) === 192 && b(16) === 168));
  }
  const top = Number(a.n >> 112n);
  return (top & 0xe000) === 0x2000; // global unicast is 2000::/3
}

/**
 * Sorted address ranges, each with a value index. IPv6 is kept by its top 64 bits: networks get /48 or larger.
 * Lookups are a binary search over typed arrays.
 */
class Ranges {
  private v4s = new Uint32Array(0);
  private v4e = new Uint32Array(0);
  private v4i = new Uint32Array(0);
  private v6s = new BigUint64Array(0);
  private v6e = new BigUint64Array(0);
  private v6i = new Uint32Array(0);

  get size(): number {
    return this.v4s.length + this.v6s.length;
  }

  /**
   * Reads CSV lines `start,end,rest`. value turns rest into an index, or -1 to leave the line out. Lines out of order
   * are sorted (DB-IP's files come sorted).
   */
  static parse(text: string, value: (rest: string) => number): Ranges {
    const s4: number[] = [], e4: number[] = [], i4: number[] = [];
    const s6: bigint[] = [], e6: bigint[] = [], i6: number[] = [];
    let from = 0;
    while (from < text.length) {
      let to = text.indexOf("\n", from);
      if (to < 0) to = text.length;
      const line = text.slice(from, to);
      from = to + 1;
      const c1 = line.indexOf(","), c2 = line.indexOf(",", c1 + 1);
      if (c1 < 0 || c2 < 0) continue;
      const i = value(line.slice(c2 + 1));
      if (i < 0) continue;
      const a = parseAddr(line.slice(0, c1)), b = parseAddr(line.slice(c1 + 1, c2));
      if (!a || !b || a.v !== b.v) continue;
      if (a.v === 4) s4.push(Number(a.n)), e4.push(Number(b.n)), i4.push(i);
      else s6.push(a.n >> 64n), e6.push(b.n >> 64n), i6.push(i);
    }
    const order = <T extends number | bigint>(s: T[]) => {
      const ix = s.map((_, k) => k);
      for (let k = 1; k < s.length; k++) if (s[k] < s[k - 1]) return ix.sort((x, y) => (s[x] < s[y] ? -1 : s[x] > s[y] ? 1 : 0));
      return ix;
    };
    const r = new Ranges(), o4 = order(s4), o6 = order(s6);
    r.v4s = Uint32Array.from(o4, (k) => s4[k]);
    r.v4e = Uint32Array.from(o4, (k) => e4[k]);
    r.v4i = Uint32Array.from(o4, (k) => i4[k]);
    r.v6s = BigUint64Array.from(o6, (k) => s6[k]);
    r.v6e = BigUint64Array.from(o6, (k) => e6[k]);
    r.v6i = Uint32Array.from(o6, (k) => i6[k]);
    return r;
  }

  /** The value index of the range holding a, or -1. */
  find(a: Addr): number {
    return a.v === 4 ? search(this.v4s, this.v4e, this.v4i, Number(a.n)) : search(this.v6s, this.v6e, this.v6i, a.n >> 64n);
  }
}

function search<T extends number | bigint>(starts: ArrayLike<T>, ends: ArrayLike<T>, idx: Uint32Array, x: T): number {
  let lo = 0, hi = starts.length - 1, at = -1;
  while (lo <= hi) { // the last range that starts at or before x
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= x) {
      at = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return at >= 0 && x <= ends[at] ? idx[at] : -1;
}

/** DB-IP's IP to ASN Lite: `start,end,AS-number,"organisation"`. Unrouted ranges (AS 0) are left out. */
export class IspTable {
  private ranges = new Ranges();
  private isps: Isp[] = [];

  get size(): number {
    return this.ranges.size;
  }

  static parse(text: string): IspTable {
    const t = new IspTable(), byAsn = new Map<number, number>();
    t.ranges = Ranges.parse(text, (rest) => {
      const c = rest.indexOf(",");
      const asn = Number(c < 0 ? rest : rest.slice(0, c));
      if (!asn) return -1;
      let i = byAsn.get(asn);
      if (i === undefined) {
        i = t.isps.length;
        byAsn.set(asn, i);
        const name = providerName(rest.slice(c + 1).trim().replace(/^"(.*)"$/, "$1").replaceAll('""', '"'));
        t.isps.push({ asn, name, short: shortName(name) });
      }
      return i;
    });
    return t;
  }

  lookup(a: Addr): Isp | null {
    const i = this.ranges.find(a);
    return i < 0 ? null : this.isps[i];
  }
}

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

export interface Country {
  code: string; // ISO 3166-1 alpha-2: "IN"
  name: string; // "India"
}

/** DB-IP's IP to Country Lite: `start,end,country-code`. ZZ (unknown) is left out. */
export class CountryTable {
  private ranges = new Ranges();
  private countries: Country[] = [];

  get size(): number {
    return this.ranges.size;
  }

  static parse(text: string): CountryTable {
    const t = new CountryTable(), byCode = new Map<string, number>();
    t.ranges = Ranges.parse(text, (rest) => {
      const code = rest.trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(code) || code === "ZZ") return -1;
      let i = byCode.get(code);
      if (i === undefined) {
        i = t.countries.length;
        byCode.set(code, i);
        let name = code;
        try {
          name = regionNames.of(code) ?? code;
        } catch {} // a code Intl does not know keeps the code as its name
        t.countries.push({ code, name });
      }
      return i;
    });
    return t;
  }

  lookup(a: Addr): Country | null {
    const i = this.ranges.find(a);
    return i < 0 ? null : this.countries[i];
  }
}

/** The organisation's name without a network handle in front ("BBIL-AP Bharti Airtel Ltd." is "Bharti Airtel Ltd."). */
export function providerName(desc: string): string {
  let s = desc.trim().replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/,\s*[A-Z]{2}$/, "");
  const m = /^([A-Z0-9][A-Z0-9_.-]*)\s+(?:-\s+)?(.+)$/.exec(s);
  if (m && /[a-z]/.test(m[2])) s = m[2];
  else if (/^[A-Z0-9][A-Z0-9_.-]*$/.test(s)) {
    const word = s.split(/[-_.]/).find((w) => /^[A-Z]{3,}$/.test(w)) ?? s;
    s = word.charAt(0) + word.slice(1).toLowerCase();
  }
  return s.slice(0, 100);
}

// Brands that are not simply the first words of the registered name. Add a line when another reads badly.
const BRANDS: [string, string][] = [
  ["bharti airtel", "Airtel"],
  ["reliance jio", "Jio"],
  ["bharat sanchar", "BSNL"],
  ["atria convergence", "ACT"],
];

// The first of these words, and everything after it, is the company's legal or trade tail.
const TAIL = new Set([
  "ag", "bv", "broadband", "cable", "co", "communication", "communications", "company", "corp", "corporation", "gmbh",
  "inc", "infocomm", "internet", "ip", "limited", "llc", "ltd", "network", "networks", "plc", "private", "pty", "pvt",
  "sa", "services", "technologies",
]);

/** The name people use: "RailTel Corporation of India Ltd." is "RailTel" (the same rules as net-merge). */
export function shortName(name: string): string {
  const lower = name.toLowerCase();
  for (const [prefix, brand] of BRANDS) if (lower.startsWith(prefix)) return brand;
  const words = name.split(/\s+/).filter(Boolean);
  for (let i = 1; i < words.length; i++) {
    if (TAIL.has(words[i].toLowerCase().replace(/[.,]/g, ""))) return words.slice(0, i).join(" ").replace(/,+$/, "");
  }
  return name;
}
