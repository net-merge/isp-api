// Keeps the tables fresh. DB-IP publishes new "IP to ASN Lite" and "IP to Country Lite" files each month; each is
// downloaded into the data folder when the stored one is a week old, and a broken download never replaces a good table.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CountryTable, IspTable } from "./table";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export type Kind = "asn" | "country";

/** This month's file, then last month's: a new one appears some days into the month. */
export function sources(kind: Kind, nowMs: number): string[] {
  const d = new Date(nowMs);
  const url = (y: number, m: number) => `https://download.db-ip.com/free/dbip-${kind}-lite-${y}-${String(m + 1).padStart(2, "0")}.csv.gz`;
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  return [url(y, m), m === 0 ? url(y - 1, 11) : url(y, m - 1)];
}

const unzip = (gz: Uint8Array) => new TextDecoder().decode(Bun.gunzipSync(gz as Uint8Array<ArrayBuffer>));

/** One table, kept in the data folder as dbip-<kind>-lite.csv.gz. */
export class Kept<T extends { size: number }> {
  table: T;
  loadedAt = 0; // when the table in memory was downloaded (ms), 0 before any
  private busy = false;

  constructor(private kind: Kind, private parse: (text: string) => T, private dir: string, private fetchFn: typeof fetch = fetch) {
    this.table = parse("");
    if (dir && existsSync(this.path())) {
      try {
        this.table = parse(unzip(readFileSync(this.path())));
        this.loadedAt = statSync(this.path()).mtimeMs;
      } catch (e) {
        console.error(`stored ${kind} table:`, (e as Error).message);
      }
      Bun.gc(true); // the text of the file and its pieces go now, not at some later collection
    }
  }

  private path(): string {
    return join(this.dir, `dbip-${this.kind}-lite.csv.gz`);
  }

  /** Downloads a new table when the stored one is a week old or missing. */
  async refresh(nowMs = Date.now()): Promise<void> {
    if (this.busy || (this.table.size > 0 && nowMs - this.loadedAt < WEEK_MS)) return;
    this.busy = true;
    try {
      let res: Response | undefined;
      for (const url of sources(this.kind, nowMs)) {
        res = await this.fetchFn(url, { signal: AbortSignal.timeout(120_000) });
        if (res.ok) break;
      }
      if (!res?.ok) throw new Error(`HTTP ${res?.status}`);
      const gz = new Uint8Array(await res.arrayBuffer());
      const table = this.parse(unzip(gz));
      if (table.size < 1000) throw new Error(`only ${table.size} ranges`);
      if (this.dir) {
        mkdirSync(this.dir, { recursive: true });
        writeFileSync(this.path() + ".tmp", gz);
        renameSync(this.path() + ".tmp", this.path());
      }
      this.table = table;
      this.loadedAt = nowMs;
      Bun.gc(true);
    } catch (e) {
      console.error(`${this.kind} table download:`, (e as Error).message);
    } finally {
      this.busy = false;
    }
  }
}

/** Both tables. */
export class Data {
  asn: Kept<IspTable>;
  country: Kept<CountryTable>;

  constructor(dir: string, fetchFn: typeof fetch = fetch) {
    this.asn = new Kept("asn", IspTable.parse, dir, fetchFn);
    this.country = new Kept("country", CountryTable.parse, dir, fetchFn);
  }

  async refresh(nowMs = Date.now()): Promise<void> {
    await this.asn.refresh(nowMs);
    await this.country.refresh(nowMs);
  }
}
