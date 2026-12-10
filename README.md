# isp-api

Which internet provider (ISP), country and city an IP address (IPv4 or IPv6) belongs to. Free, no key, no sign-up, no
logs. Open source (MIT).

```
$ curl https://isp-api.net-merge.org/
{"ip":"59.144.1.1","asn":9498,"name":"Bharti Airtel Limited","short":"Airtel","country":"IN","country_name":"India",
 "region":"Tamil Nadu","city":"Chennai","latitude":13.0827,"longitude":80.2707}

$ curl https://isp-api.net-merge.org/2a00:1450:4001:80b::200e
{"ip":"2a00:1450:4001:80b::200e","asn":15169,"name":"Google LLC","short":"Google","country":"DE","country_name":"Germany",
 "region":"Hesse","city":"Frankfurt am Main","latitude":50.1109,"longitude":8.68213}
```

| Request | Answer |
|---|---|
| `GET /` | the provider of the address asking |
| `GET /<IPv4 or IPv6>` | the provider of that address |
| `GET /healthz` | `{"ok":true,"ranges":489858,"countries":711225,"cities":7524257,"updated":"2026-12-10"}` |

Fields: `asn` (the network's AS number), `name` (the registered organisation), `short` (the name people use),
`country` (ISO 3166 code), `country_name` (in English), and `region`, `city`, `latitude`, `longitude`: where the
network is, to city level, not where a person is. A field nobody knows is `null`; city fields are `null` for the
first minute after a start while that table loads. IPv6 works the same way: `GET /`
answers for the address you connect with, IPv4 or IPv6, and any IPv6 address can be put in the path.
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
- Requests reach our server through Cloudflare, which gives the service IPv6 and handles the connection under
  [its privacy policy](https://www.cloudflare.com/privacypolicy/). The server reads your address only from
  Cloudflare's header, and only when the request really came through Cloudflare.

## Data

[IP to ASN Lite](https://db-ip.com/db/download/ip-to-asn-lite),
[IP to Country Lite](https://db-ip.com/db/download/ip-to-country-lite) and
[IP to City Lite](https://db-ip.com/db/download/ip-to-city-lite) by [DB-IP.com](https://db-ip.com), licensed
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). DB-IP publishes them monthly; the server checks every hour
and downloads a new file once its copy is a week old. The city file (85 MB, 7.5 million ranges) is turned into a
compact binary file by a short-lived child process (`src/city-build.ts`), so the server never holds the text, and a
restart reads the binary file in about a second. Every answer carries an `x-data-source` header with this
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
100 MB on Linux with the provider table; the city table adds about 200 MB to 300 MB, with all three tables loaded the
speed is the same (2026-12-10).

## License

MIT for the code. The data is DB-IP's, under CC BY 4.0.
