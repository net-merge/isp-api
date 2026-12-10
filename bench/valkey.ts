// The same lookup with a Valkey (Redis) cache in front, for the benchmark in README.md: GET isp:<address>, and on a
// miss the in-memory lookup plus SET ... EX 3600. Run: VALKEY=redis://127.0.0.1:16379 PORT=18081 bun bench/valkey.ts
import { RedisClient } from "bun";
import { Data } from "../src/data";
import { parseAddr } from "../src/table";

const data = new Data(process.env.DATA_DIR ?? "./data");
await data.refresh();
const valkey = new RedisClient(process.env.VALKEY ?? "redis://127.0.0.1:6379");
await valkey.connect();
const json = { headers: { "content-type": "application/json" } };

Bun.serve({
  port: Number(process.env.PORT) || 18081,
  async fetch(req) {
    const ip = new URL(req.url).pathname.slice(1);
    const hit = await valkey.get("isp:" + ip);
    if (hit) return new Response(hit, json);
    const a = parseAddr(ip);
    const isp = a && data.asn.table.lookup(a);
    if (!isp) return new Response('{"error":"unknown"}', { status: 404, ...json });
    const body = JSON.stringify({ ip, asn: isp.asn, name: isp.name, short: isp.short });
    await valkey.send("SET", ["isp:" + ip, body, "EX", "3600"]);
    return new Response(body, json);
  },
});
console.log(`valkey variant on :${process.env.PORT || 18081}, ${data.asn.table.size} ranges`);
