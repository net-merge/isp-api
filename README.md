# isp-api

Which internet provider (ISP) an IP address belongs to. Free, no key, no sign-up, no logs. Open source (MIT).

```
$ curl https://isp-api.net-merge.org/
{"ip":"49.36.1.2","asn":55836,"name":"Reliance Jio Infocomm Limited","short":"Jio"}

$ curl https://isp-api.net-merge.org/2401:4900:21::5
{"ip":"2401:4900:21::5","asn":45609,"name":"Bharti Airtel Limited","short":"Airtel"}
```

| Request | Answer |
|---|---|
| `GET /` | the provider of the address asking |
| `GET /<IPv4 or IPv6>` | the provider of that address |
| `GET /healthz` | `{"ok":true,"ranges":489858,"updated":"2026-12-10"}` |

Fields: `asn` (the network's AS number), `name` (the registered organisation), `short` (the name people use).
Errors are JSON too: `400` not an address, `404` private address or no provider known, `429` more than 120
requests a minute from one address (`retry-after: 60`), `503` the table is still loading. Every answer allows
any origin (CORS), so a web page can call it.

[net-merge](https://github.com/net-merge/net-merge) and RoutEngine use it to show each network adapter's provider.

## Privacy

- Nothing is logged or stored. An address is looked up in memory and forgotten; the only thing kept per address
  is a request count for the current minute, for the rate limit, and that is dropped every minute.
- No cookies, no analytics, no third-party calls per request.
- No CDN or proxy service in between: `isp-api.net-merge.org` points straight at our own server, so no one else
  sees who asks.

## Data

[IP to ASN Lite](https://db-ip.com/db/download/ip-to-asn-lite) by [DB-IP.com](https://db-ip.com), licensed
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). DB-IP publishes it monthly; the server checks every hour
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
| `DATA_DIR` | `./data` | where the downloaded table is kept between restarts |
| `TRUST_PROXY` | off | `1` behind Cloudflare and a reverse proxy: the client is found by walking `X-Forwarded-For` back across Cloudflare's and private ranges |
| `PER_MINUTE` | `120` | requests per client address (IPv6: per /64) per minute |

Or with Docker: `docker build -t isp-api . && docker run -p 8080:8080 -v isp-api-data:/data isp-api`.

Speed: about 89,000 requests a second on a laptop (Apple M-series, `wrk -c64`), 0.7 ms each. It uses about
250 MB of memory, most of it left over from reading the 40 MB table.

## License

MIT for the code. The data is DB-IP's, under CC BY 4.0.
