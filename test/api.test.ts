import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clientAddr } from "../src/client";
import { buildCityFile, CityKept, Data, Kept, sources } from "../src/data";
import { CityTable, parseCity, readCityFile } from "../src/city";
import { handler } from "../src/server";
import { CountryTable, IspTable, isPublic, parseAddr, providerName, shortName } from "../src/table";

const CSV = [
  '1.0.0.0,1.0.0.255,13335,"Cloudflare, Inc."',
  '49.32.0.0,49.47.255.255,55836,"Reliance Jio Infocomm Limited"',
  '59.144.0.0,59.145.255.255,9498,"Bharti Airtel Limited"',
  '61.0.0.0,61.0.0.255,0,"Not routed"',
  '2401:4900:20::,2401:4900:23:ffff:ffff:ffff:ffff:ffff,45609,"Bharti Airtel Limited"',
  "73.0.0.0,73.255.255.255,7922,COMCAST-7922",
].join("\n");

const COUNTRIES = ["0.0.0.0,0.255.255.255,ZZ", "1.0.0.0,1.0.0.255,AU", "49.32.0.0,49.47.255.255,IN", "59.144.0.0,59.145.255.255,IN", "5.0.0.0,5.0.0.255,DE", "2401:4900::,2401:4900:ffff:ffff:ffff:ffff:ffff:ffff,IN"].join("\n");

const CITIES = [
  "0.0.0.0,0.255.255.255,ZZ,ZZ,,,0,0",
  '49.32.0.0,49.47.255.255,AS,IN,Maharashtra,"Navi Mumbai",19.1258,73.0004',
  '59.144.0.0,59.145.255.255,AS,IN,"Tamil Nadu",Chennai,13.0827,80.2707',
  '73.0.0.0,73.255.255.255,NA,US,Colorado,"Denver, ""Mile High""",39.7392,-104.9903',
  "2401:4900:20::,2401:4900:23:ffff:ffff:ffff:ffff:ffff,AS,IN,Bihar,Patna,25.5819,85.0818",
].join("\n");
const gz = (s: string) => Bun.gzipSync(new TextEncoder().encode(s));

async function data(): Promise<Data> {
  const d = new Data("");
  d.asn.table = IspTable.parse(CSV);
  d.asn.loadedAt = Date.UTC(2026, 11, 1);
  d.country.table = CountryTable.parse(COUNTRIES);
  d.city.table = new CityTable(await parseCity(gz(CITIES)));
  return d;
}

describe("addresses", () => {
  test("parses IPv4, IPv6 and mapped forms, and refuses the rest", () => {
    expect(parseAddr("1.2.3.4")).toEqual({ v: 4, n: 0x01020304n });
    expect(parseAddr("::ffff:1.2.3.4")).toEqual({ v: 4, n: 0x01020304n });
    expect(parseAddr("[2001:db8::1]")).toEqual({ v: 6, n: 0x20010db8000000000000000000000001n });
    expect(parseAddr("2001:db8:0:0:0:0:0:1")?.n).toBe(0x20010db8000000000000000000000001n);
    for (const bad of ["1.2.3.256", "1.2.3", "2001:db8::1::2", "hello", "", "1.2.3.4.5", "12345::"]) expect(parseAddr(bad)).toBeNull();
  });
  test("private and reserved addresses have no provider", () => {
    for (const p of ["10.1.2.3", "192.168.0.1", "172.20.1.1", "127.0.0.1", "100.64.0.1", "169.254.1.1", "224.0.0.1", "fe80::1", "fd00::1", "::1"]) {
      expect(isPublic(parseAddr(p)!)).toBe(false);
    }
    for (const p of ["8.8.8.8", "172.32.0.1", "2001:4860::8888"]) expect(isPublic(parseAddr(p)!)).toBe(true);
  });
});

describe("table", () => {
  const t = IspTable.parse(CSV);
  test("finds providers by address, IPv6 by its /64", () => {
    expect(t.lookup(parseAddr("49.36.1.2")!)).toEqual({ asn: 55836, name: "Reliance Jio Infocomm Limited", short: "Jio" });
    expect(t.lookup(parseAddr("1.0.0.255")!)?.name).toBe("Cloudflare, Inc.");
    expect(t.lookup(parseAddr("1.0.1.0")!)).toBeNull();
    expect(t.lookup(parseAddr("61.0.0.1")!)).toBeNull(); // AS 0
    expect(t.lookup(parseAddr("2401:4900:21::5")!)?.short).toBe("Airtel");
    expect(t.lookup(parseAddr("73.1.2.3")!)).toEqual({ asn: 7922, name: "Comcast", short: "Comcast" });
  });
  test("lines out of order are sorted", () => {
    const u = IspTable.parse(CSV.split("\n").reverse().join("\n"));
    expect(u.lookup(parseAddr("59.144.1.1")!)?.asn).toBe(9498);
    expect(u.lookup(parseAddr("1.0.0.7")!)?.asn).toBe(13335);
  });
  test("countries, with their English names", () => {
    const c = CountryTable.parse(COUNTRIES);
    expect(c.lookup(parseAddr("49.36.1.2")!)).toEqual({ code: "IN", name: "India" });
    expect(c.lookup(parseAddr("1.0.0.1")!)).toEqual({ code: "AU", name: "Australia" });
    expect(c.lookup(parseAddr("2401:4900:21::5")!)?.code).toBe("IN");
    expect(c.lookup(parseAddr("0.1.2.3")!)).toBeNull(); // ZZ: unknown
  });
  test("names", () => {
    expect(providerName("BBIL-AP Bharti Airtel Ltd., IN")).toBe("Bharti Airtel Ltd.");
    expect(providerName("Ab\u202ec\nd")).toBe("Abcd");
    expect(shortName("RailTel Corporation of India Ltd.")).toBe("RailTel");
    expect(shortName("Deutsche Telekom AG")).toBe("Deutsche Telekom");
    expect(shortName("Google LLC")).toBe("Google");
  });
});

describe("cities", () => {
  test("IPv4 and IPv6 ranges, quoted names, unknown left out", async () => {
    const t = new CityTable(await parseCity(gz(CITIES)));
    expect(t.size).toBe(4);
    expect(t.lookup4(59 * 2 ** 24 + 144 * 2 ** 16 + 1)?.city).toBe("Chennai");
    expect(t.lookup4(5)).toBeNull(); // 0.0.0.5: ZZ
    expect(t.lookup6(0x24014900, 0x00210000)).toMatchObject({ city: "Patna", latitude: 25.5819 });
    expect(t.lookup6(0x24014900, 0x00240000)).toBeNull();
  });
  test("built in a child process into a binary file, and read back the same", async () => {
    const dir = mkdtempSync(join(tmpdir(), "isp-api-bin-"));
    await Bun.write(join(dir, "c.csv.gz"), gz(CITIES));
    await buildCityFile(join(dir, "c.csv.gz"), join(dir, "c.bin"));
    const t = await readCityFile(join(dir, "c.bin"));
    expect(t.size).toBe(4);
    expect(t.lookup4(73 * 2 ** 24 + 5)).toMatchObject({ region: "Colorado", city: 'Denver, "Mile High"', longitude: -104.9903 });
    expect(t.lookup6(0x24014900, 0x00210000)?.city).toBe("Patna");
    expect(buildCityFile(join(dir, "missing.gz"), join(dir, "x.bin"))).rejects.toThrow();
  });
  test("an unsorted file is refused, so lookups never go wrong quietly", async () => {
    expect(async () => new CityTable(await parseCity(gz(CITIES.split("\n").reverse().join("\n"))))).toThrow();
  });
  test("stored, reloaded at start, and a broken download keeps the table", async () => {
    const dir = mkdtempSync(join(tmpdir(), "isp-api-city-"));
    const big = Array.from({ length: 1200 }, (_, i) => `11.${i >> 8}.${i & 255}.0,11.${i >> 8}.${i & 255}.255,EU,DE,Berlin,Berlin,52.5,13.4`).join("\n");
    let body = gz(big);
    const fake = (async () => new Response(body)) as unknown as typeof fetch;
    const c = new CityKept(dir, fake);
    await c.refresh();
    expect(c.table.lookup4(11 * 2 ** 24 + 5)?.city).toBe("Berlin");
    body = gz("garbage");
    await c.refresh(Date.now() + 8 * 24 * 3600 * 1000);
    expect(c.table.size).toBe(1200);
    const again = new CityKept(dir, fake);
    await again.refresh();
    expect(again.table.size).toBe(1200);
  });
});

describe("client address", () => {
  test("behind Cloudflare and a proxy: the first address that is not ours", () => {
    expect(clientAddr("6.6.6.6, 49.36.1.2, 162.158.1.1", "6.6.6.6", "10.0.0.2", true)).toEqual(parseAddr("49.36.1.2"));
    expect(clientAddr(null, "49.36.1.2", "162.158.1.1", true)).toEqual(parseAddr("49.36.1.2")); // via Cloudflare only
    // IPv6 visitor: Cloudflare reaches us over IPv4, the reverse proxy writes Cloudflare's address
    expect(clientAddr("172.70.1.1", "2603:c024::1", "10.0.1.15", true)).toEqual(parseAddr("2603:c024::1"));
    expect(clientAddr(null, "49.36.1.2", "10.0.0.2", true)).toEqual(parseAddr("10.0.0.2")); // no Cloudflare in the chain: header ignored
    expect(clientAddr("49.36.1.2", null, "8.8.8.8", false)).toEqual(parseAddr("8.8.8.8")); // no proxy: the connection
  });
});

describe("http", () => {
  const get = (h: ReturnType<typeof handler>, path: string, peer = "49.36.1.2", init: RequestInit = {}) => h(new Request("http://x" + path, init), peer);

  test("the caller's own provider, and any address", async () => {
    const h = handler({ data: await data(), trustProxy: false });
    expect(await get(h, "/").json()).toEqual({
      ip: "49.36.1.2", asn: 55836, name: "Reliance Jio Infocomm Limited", short: "Jio", country: "IN", country_name: "India",
      region: "Maharashtra", city: "Navi Mumbai", latitude: 19.1258, longitude: 73.0004,
    });
    expect(await get(h, "/5.0.0.1").json()).toEqual({
      ip: "5.0.0.1", asn: null, name: null, short: null, country: "DE", country_name: "Germany", region: null, city: null, latitude: null, longitude: null,
    });
    expect(await get(h, "/73.1.2.3").json()).toMatchObject({ city: 'Denver, "Mile High"', region: "Colorado" });
    expect(await get(h, "/59.144.1.1").json()).toMatchObject({ asn: 9498, short: "Airtel" });
    expect(await get(h, "/2401:4900:21::5").json()).toMatchObject({ ip: "2401:4900:21::5", asn: 45609, country: "IN", city: "Patna" });
    const r = get(h, "/");
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("x-data-source")).toContain("DB-IP");
  });
  test("errors", async () => {
    const h = handler({ data: await data(), trustProxy: false });
    expect(get(h, "/nope").status).toBe(400);
    expect(get(h, "/192.168.1.1").status).toBe(404);
    expect(get(h, "/1.0.1.0").status).toBe(404);
    expect(get(h, "/", "49.36.1.2", { method: "POST" }).status).toBe(405);
    expect(handler({ data: new Data(""), trustProxy: false })(new Request("http://x/8.8.8.8"), "49.36.1.2").status).toBe(503);
    expect(get(h, "/9.9.9.9").status).toBe(404); // nothing known
    expect(get(h, "/healthz").status).toBe(200);
  });
  test("rate limit per client", async () => {
    const h = handler({ data: await data(), trustProxy: false, perMinute: 3 });
    const codes = [1, 2, 3, 4].map(() => get(h, "/", "1.0.0.9").status);
    expect(codes).toEqual([200, 200, 200, 429]);
    expect(get(h, "/", "1.0.0.10").status).toBe(200); // someone else
  });
});

describe("data", () => {
  test("this month's file, then last month's", () => {
    expect(sources("country", Date.UTC(2027, 0, 3))[0]).toBe("https://download.db-ip.com/free/dbip-country-lite-2027-01.csv.gz");
    expect(sources("asn", Date.UTC(2027, 0, 3))).toEqual([
      "https://download.db-ip.com/free/dbip-asn-lite-2027-01.csv.gz",
      "https://download.db-ip.com/free/dbip-asn-lite-2026-12.csv.gz",
    ]);
  });
  test("downloads when due, keeps a good table when a download is broken, reloads it after a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "isp-api-"));
    const big = Array.from({ length: 1200 }, (_, i) => `11.${i >> 8}.${i & 255}.0,11.${i >> 8}.${i & 255}.255,${100 + i},"Net ${i} Ltd"`).join("\n");
    let body = Bun.gzipSync(new TextEncoder().encode(big));
    let asked: string[] = [];
    const fake = (async (url: string) => (asked.push(url), asked.length === 1 ? new Response("", { status: 404 }) : new Response(body))) as unknown as typeof fetch;
    const d = new Kept("asn", IspTable.parse, dir, fake);
    await d.refresh();
    expect(asked.length).toBe(2); // this month's was not out yet: last month's
    expect(d.table.lookup(parseAddr("11.0.5.9")!)?.asn).toBe(105);
    asked = [];
    await d.refresh();
    expect(asked.length).toBe(0); // fresh: nothing asked
    body = Bun.gzipSync(new TextEncoder().encode("garbage"));
    await d.refresh(Date.now() + 8 * 24 * 3600 * 1000);
    expect(d.table.lookup(parseAddr("11.0.5.9")!)?.asn).toBe(105);
    expect(new Kept("asn", IspTable.parse, dir, fake).table.lookup(parseAddr("11.0.5.9")!)?.asn).toBe(105);
  });
});
