# `@shadojus/open-transit-radar`

Zero-dependency Worldwide Public Transit engine: global rail/metro hubs, GTFS CSV/TSV → `node:sqlite` compiler, curated official GTFS/GTFS-RT feed directory, allowlisted live departure adapters (`api.entur.io` Norway GraphQL & `transport.opendata.ch` Switzerland stationboard), REST OpenAPI 3.1 server, CLI, MCP `2024-11-05` stdio server, Python stdlib client, and Dark-Instrument Split-Flap Radar UI.

**Live Tool:** <https://open-transit-radar.shadojus.com> (part of [shadojus.com/open](https://shadojus.com/open)).

- **Zero runtime dependencies** (`"dependencies": {}` in Node 22.5+/24; Python 3.9+ stdlib only)
- **99 global rail/metro/tram/ferry hubs** across `DE`, `AT`, `CH`, `FR`, `GB`, `NO`, `SE`, `FI`, `NL`, `US`, `JP`, `AU`
- **41 curated official open transit feeds** (Mobility Database `CC0-1.0`, DELFI DE / `gtfs.de`, `transport.opendata.ch` / OpenTransportData.swiss, Entur NO, SNCF/PAN FR, TfL/BODS GB, Trafiklab SE, HSL/Digitransit FI, OVapi NL, MTA/MBTA/CTA/BART/KCM/WMATA US, GTFS-JP/ODPT JP, TfNSW/PTV/TransLink AU)
- **GTFS → `node:sqlite` compiler** (`stops.txt`, `routes.txt`, `trips.txt`, `stop_times.txt`, `calendar.txt`)
- **Strict HTTPS allowlist** for live departures (`api.entur.io`, `transport.opendata.ch`)

---

## Quick Start (Node ESM)

```js
import {
  stopsNear,
  searchStops,
  departures,
  listFeeds,
  importGtfsDirectory,
} from "@shadojus/open-transit-radar";

// 1. Nearby global transit hubs (haversine km)
const nearby = stopsNear(52.52, 13.405, { radiusKm: 10, mode: "rail" });

// 2. Diacritic-insensitive search
const matches = searchStops("zurich"); // finds Zürich HB

// 3. Upcoming departures (offline deterministic schedule, or live: true for CH/NO)
const board = await departures("ch-zrh-hb", { limit: 10, live: false });

// 4. Curated official open GTFS / GTFS-RT feed directory
const rtFeeds = listFeeds({ country: "DE", realtimeOnly: true });

// 5. Compile any local GTFS directory into node:sqlite
const stats = importGtfsDirectory("./my-gtfs-feed", "./transit.sqlite");
const fromSqlite = await departures("STOP_1", { sqlitePath: "./transit.sqlite" });
```

## CLI

There is nothing to install. Clone the repository and run it with Node 22.5+:

```bash
git clone https://github.com/Shadojus/open-transit-radar.git
cd open-transit-radar
```

```bash
node src/cli.mjs near 52.52 13.405 --radius-km 10 --json
node src/cli.mjs search zurich
node src/cli.mjs departures de-ber-hbf --limit 8
node src/cli.mjs departures no-osl-s --live
node src/cli.mjs feeds --country CH --realtime
node src/cli.mjs import-gtfs ./gtfs-dir ./transit.sqlite
node src/cli.mjs serve --port 8787
```

## REST API (OpenAPI 3.1.0)

Start the server (`npm start` or `open-transit-radar serve --port 8787`):

| Method & Path | Description |
|---|---|
| `GET /health` | Service status & dataset counts |
| `GET /openapi.json` | OpenAPI 3.1.0 specification |
| `GET /v1/stops?q=&country=&mode=&limit=` | Diacritic-insensitive stop search |
| `GET /v1/stops/near?lat=&lng=&radiusKm=&mode=&country=&limit=` | Nearby stops sorted by `distanceKm` |
| `GET /v1/stops/:id/departures?at=&limit=&live=` | Offline schedule or live Entur/CH departures |
| `GET /v1/feeds?country=&realtimeOnly=&format=` | Curated official GTFS/GTFS-RT feed directory |
| `GET /v1/sources` | Data sources, licenses, and live host allowlist |

Features: CORS headers, SHA-256 `ETag` with `If-None-Match` → `304 Not Modified`, and IPv6 `/64` subnet rate limiting (`429 Too Many Requests`).

## MCP Server (`2024-11-05` stdio)

```json
{
  "mcpServers": {
    "open-transit-radar": {
      "command": "node",
      "args": ["/path/to/open-transit-radar/src/cli.mjs", "--mcp"]
    }
  }
}
```

Exposed tools: `stops_near`, `search_stops`, `departures`, `list_feeds`, `list_sources`.

## Python Client (`shadojus-transit-radar`)

Zero external dependencies (Python 3.9+ stdlib only):

```python
from shadojus_transit_radar import stops_near, search_stops, departures, list_feeds, TransitRadarClient

print(stops_near(52.52, 13.405, radius_km=15))
print(search_stops("zurich"))
print(departures("de-ber-hbf", limit=5))
print(list_feeds(country="NO", realtime_only=True))
```

## Interactive Split-Flap Radar UI (`docs/`)

Static GitHub Pages application (`docs/index.html`) featuring a Dark-Instrument `#07090E` world hub radar, split-flap departure board (live `transport.opendata.ch` & `api.entur.io` with automatic offline schedule fallback), filterable feed directory, and copyable CLI/`curl`/MCP/Python snippets with zero external CDNs. The base map (`docs/world.js`) is derived from [Natural Earth](https://www.naturalearthdata.com/) 1:50m data (public domain). The live board refreshes every minute while visible and shows reported delays. Search accepts `Koeln`, `Munich` or `Frankfurt Hbf` as well as the official spelling, in the CLI, API, MCP and Python client too. Drag pans the map, Ctrl/Cmd + wheel, pinch, the buttons or `+`/`-` zoom it.

## Data Sources & Attribution

See [data/SOURCES.json](data/SOURCES.json) for full upstream licensing and attribution details. The world station catalog (`data/stations-world.json.gz`) contains station data from [Trainline EU Open Stations](https://github.com/trainline-eu/stations) and stays under the [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) as a database; it also draws on [iRail stations](https://github.com/iRail/stations) (CC0), Amtraker and the MBTA V3 API. Bundled timetable patterns in `data/seed.json` are illustrative offline samples; use `--live` or import an official GTFS feed via `importGtfsDirectory()` for authoritative schedules.

## Testing

```bash
node --test test/*.test.mjs
python -m unittest discover -s python/tests
```

## Security

See [SECURITY.md](SECURITY.md) for how to report a vulnerability.

## License

[MIT](LICENSE)
