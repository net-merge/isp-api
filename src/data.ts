// Keeps the table fresh. DB-IP publishes a new "IP to ASN Lite" file each month; it is downloaded into the data folder
// when the stored one is a week old, and a broken download never replaces a good table.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { IspTable } from "./table";

const FILE = "dbip-asn-lite.csv.gz";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** This month's file, then last month's: a new one appears some days into the month. */
export function sources(nowMs: number): string[] {
  const d = new Date(nowMs);
  const url = (y: number, m: number) => `https://download.db-ip.com/free/dbip-asn-lite-${y}-${String(m + 1).padStart(2, "0")}.csv.gz`;
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  return [url(y, m), m === 0 ? url(y - 1, 11) : url(y, m - 1)];
}

function load(gz: Uint8Array): IspTable {
  const t = IspTable.parse(new TextDecoder().decode(Bun.gunzipSync(gz as Uint8Array<ArrayBuffer>)));
  Bun.gc(true); // the 40 MB of text and its pieces go now, not at some later collection
  return t;
}

export class Data {
  table = new IspTable();
  loadedAt = 0; // when the table in memory was downloaded (ms), 0 before any
  private busy = false;

  constructor(private dir: string, private fetchFn: typeof fetch = fetch) {
    const path = join(dir, FILE);
    if (dir && existsSync(path)) {
      try {
        this.table = load(readFileSync(path));
        this.loadedAt = statSync(path).mtimeMs;
      } catch (e) {
        console.error("stored table:", (e as Error).message);
      }
    }
  }

  /** Downloads a new table when the stored one is a week old or missing. */
  async refresh(nowMs = Date.now()): Promise<void> {
    if (this.busy || (this.table.size > 0 && nowMs - this.loadedAt < WEEK_MS)) return;
    this.busy = true;
    try {
      let res: Response | undefined;
      for (const url of sources(nowMs)) {
        res = await this.fetchFn(url, { signal: AbortSignal.timeout(120_000) });
        if (res.ok) break;
      }
      if (!res?.ok) throw new Error(`HTTP ${res?.status}`);
      const gz = new Uint8Array(await res.arrayBuffer());
      const table = load(gz);
      if (table.size < 1000) throw new Error(`only ${table.size} ranges`);
      if (this.dir) {
        mkdirSync(this.dir, { recursive: true });
        writeFileSync(join(this.dir, FILE + ".tmp"), gz);
        renameSync(join(this.dir, FILE + ".tmp"), join(this.dir, FILE));
      }
      this.table = table;
      this.loadedAt = nowMs;
    } catch (e) {
      console.error("table download:", (e as Error).message);
    } finally {
      this.busy = false;
    }
  }
}
