// City-level location: DB-IP's "IP to City Lite" (https://db-ip.com, CC BY 4.0). The file is big (7.5 million ranges,
// about 670 MB of text), so a short-lived child process (city-build.ts) reads it as a stream into flat typed arrays and
// writes them to a binary file, which the server then reads in well under a second. The child's memory goes back to the
// system when it exits. IPv6 is kept by its top 64 bits as two 32-bit halves, which needs no BigInt.
//
// A line: start,end,continent,country,region,"city",latitude,longitude

export interface Place {
  continent: string; // two-letter code: "AS"
  country: string; // ISO 3166 code: "IN"
  region: string; // "Maharashtra"
  city: string; // "Mumbai"
  latitude: number;
  longitude: number;
}

/** The arrays a parse produces, and what the binary file holds. */
export interface CityArrays {
  v4s: Uint32Array;
  v4e: Uint32Array;
  v4i: Uint32Array;
  v6sh: Uint32Array; // top 32 bits of the start's /64
  v6sl: Uint32Array; // next 32 bits
  v6eh: Uint32Array;
  v6el: Uint32Array;
  v6i: Uint32Array;
  places: Place[];
}

/** A growable Uint32Array. */
class Grow {
  a = new Uint32Array(1 << 16);
  n = 0;
  push(x: number) {
    if (this.n === this.a.length) {
      const b = new Uint32Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = x;
  }
  done(): Uint32Array {
    return this.a.slice(0, this.n);
  }
}

/** IPv4 text to a number, or -1. */
function v4(s: string): number {
  let n = 0, part = 0, dots = 0, digits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 46) {
      if (!digits || part > 255) return -1;
      n = n * 256 + part, part = 0, digits = 0, dots++;
    } else if (c >= 48 && c <= 57) {
      part = part * 10 + c - 48, digits++;
    } else return -1;
  }
  if (dots !== 3 || !digits || part > 255) return -1;
  return n * 256 + part;
}

/** The top 64 bits of an IPv6 address as [high 32, low 32], or null. */
function v6top(s: string): [number, number] | null {
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (right.length && right[right.length - 1].includes(".")) right.splice(right.length - 1, 1, "0", "0"); // a::1.2.3.4
  const zeros = halves.length === 2 ? 8 - left.length - right.length : 0;
  if (zeros < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const g = (k: number): number => {
    const t = k < left.length ? left[k] : k < left.length + zeros ? "0" : right[k - left.length - zeros];
    const x = parseInt(t, 16);
    return Number.isNaN(x) || x > 0xffff ? -1 : x;
  };
  const a = g(0), b = g(1), c = g(2), d = g(3);
  if (a < 0 || b < 0 || c < 0 || d < 0) return null;
  return [(a * 65536 + b) >>> 0, (c * 65536 + d) >>> 0];
}

/** A copy of s that shares no memory with the text it was cut from. */
const own = (s: string): string => (s === "" ? s : JSON.parse(JSON.stringify(s)));

/** Splits one CSV line into its fields; quoted fields may hold commas. */
function fields(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i <= line.length) {
    if (line[i] === '"') {
      let j = i + 1, v = "";
      for (;;) {
        const q = line.indexOf('"', j);
        if (q < 0) return out;
        v += line.slice(j, q);
        if (line[q + 1] === '"') (v += '"'), (j = q + 2);
        else {
          j = q + 1;
          break;
        }
      }
      out.push(v);
      i = j + 1; // past the comma
    } else {
      const c = line.indexOf(",", i);
      const end = c < 0 ? line.length : c;
      out.push(line.slice(i, end));
      i = end + 1;
    }
  }
  return out;
}

/** Reads the gzip file as a stream. */
export async function parseCity(gz: Uint8Array): Promise<CityArrays> {
  const s4 = new Grow(), e4 = new Grow(), i4 = new Grow();
  const sh = new Grow(), sl = new Grow(), eh = new Grow(), el = new Grow(), i6 = new Grow();
  const byKey = new Map<string, number>();
  const places: Place[] = [];
  const line = (text: string) => {
    const f = fields(text);
    if (f.length < 8 || f[3] === "ZZ") return;
    const key = f.slice(2, 8).join("\u0000");
    let i = byKey.get(key);
    if (i === undefined) {
      i = places.length;
      // Copies: a piece of a string can keep the whole chunk it came from alive, and these are kept for good.
      byKey.set(own(key), i);
      places.push({ continent: own(f[2]), country: own(f[3]), region: own(f[4]), city: own(f[5]), latitude: Number(f[6]), longitude: Number(f[7]) });
    }
    if (f[0].includes(":")) {
      const a = v6top(f[0]), b = v6top(f[1]);
      if (!a || !b) return;
      sh.push(a[0]), sl.push(a[1]), eh.push(b[0]), el.push(b[1]), i6.push(i);
    } else {
      const a = v4(f[0]), b = v4(f[1]);
      if (a < 0 || b < 0) return;
      s4.push(a), e4.push(b), i4.push(i);
    }
  };
  const reader = new Blob([gz as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("gzip")).pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const text = rest + value;
    let from = 0, nl: number;
    while ((nl = text.indexOf("\n", from)) >= 0) {
      line(text.slice(from, nl));
      from = nl + 1;
    }
    rest = text.slice(from);
  }
  if (rest) line(rest);
  return { v4s: s4.done(), v4e: e4.done(), v4i: i4.done(), v6sh: sh.done(), v6sl: sl.done(), v6eh: eh.done(), v6el: el.done(), v6i: i6.done(), places };
}

export class CityTable {
  constructor(private t: CityArrays = parseEmpty()) {
    if (!sorted(t.v4s) || !sorted64(t.v6sh, t.v6sl)) throw new Error("city file is not sorted"); // DB-IP's files are
  }

  get size(): number {
    return this.t.v4s.length + this.t.v6sh.length;
  }

  /** The place of an address: IPv4 as a number, IPv6 as the two halves of its top 64 bits. */
  lookup4(x: number): Place | null {
    const { v4s, v4e, v4i, places } = this.t;
    let lo = 0, hi = v4s.length - 1, at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (v4s[mid] <= x) (at = mid), (lo = mid + 1);
      else hi = mid - 1;
    }
    return at >= 0 && x <= v4e[at] ? places[v4i[at]] : null;
  }

  lookup6(h: number, l: number): Place | null {
    const { v6sh, v6sl, v6eh, v6el, v6i, places } = this.t;
    const le = (ah: number, al: number, bh: number, bl: number) => ah < bh || (ah === bh && al <= bl);
    let lo = 0, hi = v6sh.length - 1, at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (le(v6sh[mid], v6sl[mid], h, l)) (at = mid), (lo = mid + 1);
      else hi = mid - 1;
    }
    return at >= 0 && le(h, l, v6eh[at], v6el[at]) ? places[v6i[at]] : null;
  }
}

function parseEmpty(): CityArrays {
  const z = new Uint32Array(0);
  return { v4s: z, v4e: z, v4i: z, v6sh: z, v6sl: z, v6eh: z, v6el: z, v6i: z, places: [] };
}
const sorted = (a: Uint32Array) => a.every((x, k) => k === 0 || a[k - 1] <= x);
const sorted64 = (h: Uint32Array, l: Uint32Array) => h.every((x, k) => k === 0 || h[k - 1] < x || (h[k - 1] === x && l[k - 1] <= l[k]));

// The binary file: a header of five 32-bit words (magic, version, IPv4 count, IPv6 count, length of the places JSON),
// then the arrays in CityArrays order, then the places as JSON. Little-endian, as every machine this runs on.
const MAGIC = 0x43495459, VERSION = 1;

export async function writeCityFile(t: CityArrays, path: string): Promise<void> {
  const places = new TextEncoder().encode(JSON.stringify(t.places));
  const head = new Uint32Array([MAGIC, VERSION, t.v4s.length, t.v6sh.length, places.length]);
  const parts = [head, t.v4s, t.v4e, t.v4i, t.v6sh, t.v6sl, t.v6eh, t.v6el, t.v6i, places] as ArrayBufferView<ArrayBuffer>[];
  await Bun.write(path, new Blob(parts));
}

export async function readCityFile(path: string): Promise<CityTable> {
  const buf = await Bun.file(path).arrayBuffer();
  const [magic, version, n4, n6, nPlaces] = new Uint32Array(buf, 0, 5);
  if (magic !== MAGIC || version !== VERSION) throw new Error("not a city file");
  let at = 20;
  const take = (n: number) => {
    const a = new Uint32Array(buf, at, n);
    at += n * 4;
    return a;
  };
  const v4s = take(n4), v4e = take(n4), v4i = take(n4);
  const v6sh = take(n6), v6sl = take(n6), v6eh = take(n6), v6el = take(n6), v6i = take(n6);
  const places = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, at, nPlaces))) as Place[];
  return new CityTable({ v4s, v4e, v4i, v6sh, v6sl, v6eh, v6el, v6i, places });
}
