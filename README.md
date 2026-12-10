# isp-api

Which internet provider (ISP) and country an IP address (IPv4 or IPv6) belongs to. Free, no key, no sign-up, no
logs. Open source (MIT).

```
$ curl https://isp-api.net-merge.org/
{"ip":"49.36.1.2","asn":55836,"name":"Reliance Jio Infocomm Limited","short":"Jio","country":"IN","country_name":"India"}

$ curl https://isp-api.net-merge.org/2a00:1450:4001:80b::200e
{"ip":"2a00:1450:4001:80b::200e","asn":15169,"name":"Google LLC","short":"Google","country":"DE","country_name":"Germany"}
```

| Request | Answer |
|---|---|
| `GET /` | the provider of the address asking |
| `GET /<IPv4 or IPv6>` | the provider of that address |
| `GET /healthz` | `{"ok":true,"ranges":489858,"countries":711225,"updated":"2026-12-10"}` |

Fields: `asn` (the network's AS number), `name` (the registered organisation), `short` (the name people use),
`country` (ISO 3166 code) and `country_name` (in English). A field nobody knows is `null`. IPv6 addresses work the same way
in the path. The service itself is reachable over IPv4 only for now, so `GET /` answers for your IPv4 address. The location is the country only; city-level data is not offered.
Errors are JSON too: `400` not an address, `404` private address or nothing known about it, `429` more than 120
requests a minute from one address (`retry-after: 60`), `503` the table is still loading. Every answer allows
any origin (CORS), so a web page can call it.

[net-merge](https://github.com/net-merge/net-merge) and RoutEngine use it to show each network adapter's provider.

**Free for everyone.** If you use it in a business, a paid product or for a lot of traffic, please support it with a
donation: [Ko-fi](https://ko-fi.com/champdev) or [GitHub Sponsors](https://github.com/sponsors/rohit267). It pays
for the server and keeps the API free.

## Privacy

- Nothing is logged or stored. An address is looked up in memory and forgotten; the only thing kept per address
  is a request count for the current minute, for the rate limit, and that is dropped every minute.
- No cookies, no analytics, no third-party calls per request.
- No CDN or proxy service in between: `isp-api.net-merge.org` points straight at our own server, so no one else
  sees who asks.

## Data

[IP to ASN Lite](https://db-ip.com/db/download/ip-to-asn-lite) and
[IP to Country Lite](https://db-ip.com/db/download/ip-to-country-lite) by [DB-IP.com](https://db-ip.com), licensed
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). DB-IP publishes them monthly; the server checks every hour
and downloads a new file once its copy is a week old. Every answer carries an `x-data-source` header with this
credit.

## Run it

Needs [Bun](https://bun.sh).

```sh
bun install
bun test
PORT=8080 DATA_DIR=./data bun src/server.ts
```

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | where to listen |
| `HOST` | `0.0.0.0` | |
| `DATA_DIR` | `./data` | where the downloaded tables are kept between restarts |
| `TRUST_PROXY` | off | `1` behind Cloudflare and a reverse proxy: the client is found by walking `X-Forwarded-For` back across Cloudflare's and private ranges |
| `PER_MINUTE` | `120` | requests per client address (IPv6: per /64) per minute |

Or with Docker: `docker build -t isp-api . && docker run -p 8080:8080 -v isp-api-data:/data isp-api`.

## Speed

Every lookup is a binary search in memory, so there is no cache: there is nothing slower to put one in front of.

| Machine | Test (`wrk -t4 -c64 -d15s`) | Requests a second | Latency |
|---|---|---|---|
| Apple M-series laptop | one address | 89,000 | 0.7 ms |
| oracle-hyd (4 ARM cores, shared with ~30 other services, wrk on the same machine) | one address | 17,800 | 3.6 ms |
| same | random addresses | 18,200 | 3.5 ms |
| same, with a Valkey cache in front (`bench/valkey.ts`) | one address, every request a cache hit | 17,800 | 3.6 ms |
| same, with a Valkey cache in front | random addresses, mostly misses | 12,100 | 5.3 ms |

A Valkey or Redis cache gains nothing when it hits and costs a third of the speed when it misses. Memory: about
100 MB on Linux, with the whole table loaded (2026-12-10).

## License

MIT for the code. The data is DB-IP's, under CC BY 4.0.
