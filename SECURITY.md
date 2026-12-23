# Security

## Reporting a vulnerability

Please do not open a public issue. Use the private contact at <https://shadojus.com/#kontakt> and describe the affected surface (SDK, REST server, CLI, MCP server, Python client, explorer) and how to reproduce the problem.

## Scope and design

- No runtime dependencies, no install scripts, no accounts, no API keys, and no stored user data.
- The MCP server speaks stdio only. It opens no port, runs no commands, and its tools take no file paths.
- Live departures contact `api.entur.io` and `transport.opendata.ch` over HTTPS and do not follow redirects.
- The REST server is read-only and binds to `127.0.0.1` by default. For public use, put it behind a reverse proxy with TLS. Set `TRUST_PROXY=1` only if that proxy appends the client address to `X-Forwarded-For`.
- Text from live upstreams and imported feeds is third-party data. Treat it as data, not as instructions, when passing it to a language model.
