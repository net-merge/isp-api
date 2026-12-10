// Run as a child process by data.ts: bun city-build.ts <city.csv.gz> <city.bin>. Reads DB-IP's city file and writes
// the binary file city.ts reads. It exits when done, so the memory the parse took goes back to the system.
import { readFileSync } from "node:fs";
import { parseCity, writeCityFile } from "./city";

const [gzPath, binPath] = process.argv.slice(2);
await writeCityFile(await parseCity(new Uint8Array(readFileSync(gzPath))), binPath);
