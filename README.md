# `@shadojus/open-transit-radar`

Zero-dependency public transit toolkit: a GTFS → `node:sqlite` compiler with timezone-correct departure boards, live departures for Norway and Switzerland, a directory of open GTFS/GTFS-RT feeds worldwide, and a station gazetteer. The same data is reachable six ways: Node SDK (ESM + TypeScript types), REST server (OpenAPI 3.1), CLI, MCP stdio server, Python client, and a static explorer page.

**Live Tool:** <https://open-transit-radar.shadojus.com> (part of [shadojus.com/open](https://shadojus.com/open)) · **Demo of this repository:** <https://shadojus.github.io/open-transit-radar/>

- **Zero runtime dependencies** (`"dependencies": {}`; Node 22.5+, Python 3.9+ standard library only)
- **GTFS → SQLite compiler** for `agency.txt`, `stops.txt`, `routes.txt`, `trips.txt`, `stop_times.txt`, `calendar.txt` and `calendar_dates.txt`. Files are read in chunks, so nationwide feeds fit in memory. Departure boards honour the feed's timezone, service exceptions, trips past midnight and the platforms of a station.
- **Live departures** for Norway (`api.entur.io`) and Switzerland (`transport.opendata.ch`), behind a strict HTTPS allowlist
- **World feed directory:** about 2,900 GTFS and GTFS-RT feeds in 83 countries from the [Mobility Database](https://mobilitydatabase.org/) (CC0-1.0)
- **Station gazetteer:** about 2,000 stations in 41 countries (Europe, USA, Canada) with coordinates, timezone and UIC or Amtrak code
- **99 curated hubs** in `DE`, `AT`, `CH`, `FR`, `GB`, `NO`, `SE`, `FI`, `NL`, `US`, `JP`, `AU`, each with a sample departure board
- **41 curated official feeds and portals** (gtfs.de, DELFI, OpenTransportData.swiss, Entur, SNCF, TfL, Trafiklab, HSL, OVapi, MTA, MBTA and more) with licence and access notes

## What is real and what is a sample

| Source | What you get |
|---|---|
| Your own GTFS import (`importGtfsDirectory`, `--sqlite`) | The real timetable of that feed |
| `live: true` / `--live` for stops in Norway and Switzerland | Real departures with delays and platforms |
| Everything else (`source: "schedule"`) | **Illustrative samples**: real lines and plausible travel times, invented departure minutes. Never use them to catch a train. |

Germany and the other countries have no live source in this package. A live request there answers with the sample board and says so in `fallbackReason`.

## Quick Start (Node ESM)

```js
import {
  stopsNear,
  searchStops,
  departures,
  listFeeds,
  listWorldFeeds,
  searchWorldStations,
  importGtfsDirectory,
} from "@shadojus/open-transit-radar";

// Curated hubs near a coordinate (haversine km)
const nearby = stopsNear(52.52, 13.405, { radiusKm: 10, mode: "rail" });

// Tolerant search: "zurich", "Koeln", "Munich", "Frankfurt Hbf"
const matches = searchStops("zurich");

// Departures: live for CH/NO, otherwise the sample board
const board = await departures("ch-zrh-hb", { limit: 10, live: true });

// Curated feed directory and the worldwide Mobility Database catalog
const rtFeeds = listFeeds({ country: "DE", realtimeOnly: true });
const canada = listWorldFeeds({ country: "CA", realtimeOnly: true, limit: 20 });

// Station gazetteer
const prague = searchWorldStations("Praha hl");

// Compile any GTFS directory and read real departures from it
const stats = importGtfsDirectory("./my-gtfs-feed", "./transit.sqlite");
const real = await departures("STOP_1", { sqlitePath: "./transit.sqlite" });
```

The package is not published to npm. Use it from a clone, or install it from the repository: `npm install github:Shadojus/open-transit-radar`.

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
node src/cli.mjs world-feeds toronto --limit 5
node src/cli.mjs world-stations "Milano Centrale"
node src/cli.mjs world-stations --near 50.083,14.435 --radius-km 5
node src/cli.mjs import-gtfs ./gtfs-dir ./transit.sqlite
node src/cli.mjs departures STOP_1 --sqlite ./transit.sqlite
node src/cli.mjs serve --port 8787
```

## REST API (OpenAPI 3.1.0)

Start the server with `npm start` or `node src/cli.mjs serve --port 8787`. It binds to `127.0.0.1`.

| Method & Path | Description |
|---|---|
| `GET /health` | Service status and dataset counts |
| `GET /openapi.json` | OpenAPI 3.1.0 specification |
| `GET /v1/stops?q=&country=&mode=&limit=` | Search the curated hubs |
| `GET /v1/stops/near?lat=&lng=&radiusKm=&mode=&country=&limit=` | Curated hubs sorted by `distanceKm` |
| `GET /v1/stops/:id/departures?at=&limit=&live=` | Sample board, or live for CH/NO |
| `GET /v1/feeds?country=&realtimeOnly=&format=` | Curated feed directory |
| `GET /v1/sources` | Data sources, licences and the live host allowlist |
| `GET /v1/world/feeds?q=&country=&realtimeOnly=&limit=` | Mobility Database catalog |
| `GET /v1/world/feeds/countries` | Countries of that catalog with feed counts |
| `GET /v1/world/stations?q=&country=&limit=` | Station gazetteer search |
| `GET /v1/world/stations/near?lat=&lng=&radiusKm=&country=&limit=` | Gazetteer stations sorted by `distanceKm` |

Features: CORS headers, SHA-256 `ETag` with `If-None-Match` → `304 Not Modified`, rate limiting per address (IPv6 per `/64`, `429 Too Many Requests`), and a short cache in front of the live upstreams. The REST server does not read SQLite files; use the SDK or CLI for your own GTFS imports.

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

Tools: `stops_near`, `search_stops`, `departures`, `list_feeds`, `search_world_feeds`, `search_world_stations`, `world_stations_near`, `list_sources`. The server speaks stdio only, opens no port and takes no file paths or URLs.

## Python Client (`shadojus-transit-radar`)

Standard library only (Python 3.9+). Install from the clone with `pip install ./python`.

```python
from shadojus_transit_radar import stops_near, search_stops, departures, list_feeds, TransitRadarClient

print(stops_near(52.52, 13.405, radius_km=15))
print(search_stops("zurich"))
print(departures("de-ber-hbf", limit=5))          # sample board, same rows as the Node SDK
print(list_feeds(country="NO", realtime_only=True))

client = TransitRadarClient("http://127.0.0.1:8787")  # a running REST server
print(client.departure_board("no-osl-s", live=True))
print(client.world_stations("Praha hl"))
```

The package bundles the curated hubs, lines and feeds. Live departures, the world feed catalog and the station gazetteer are reached through `TransitRadarClient`. On Windows, install `tzdata` so that local times are correct; without it the client warns and computes in UTC.

## Explorer (`docs/`)

Static page served by GitHub Pages: world map of the hubs, split-flap departure board (live for Switzerland and Norway, otherwise marked `SAMPLE`), filterable feed directory, and copyable snippets. No CDN, no cookies, no tracking; a content security policy limits requests to this page and the two live hosts. The base map (`docs/world.js`) is derived from [Natural Earth](https://www.naturalearthdata.com/) 1:50m data (public domain). Drag pans the map; Ctrl/Cmd + wheel, pinch, the buttons or `+`/`-` zoom it.

## Data Sources & Attribution

See [data/SOURCES.json](data/SOURCES.json) for licences and attribution.

- **World feed directory** (`data/gtfs-feeds-world.json.gz`): Mobility Database catalog, CC0-1.0. Retired feeds are left out, and realtime feeds carry the country of the schedule they belong to. Each listed feed keeps its own licence.
- **Station gazetteer** (`data/stations-world.json.gz`): [Trainline EU Open Stations](https://github.com/trainline-eu/stations), which stays under the [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) as a database; [iRail stations](https://github.com/iRail/stations) (CC0); the Amtraker station list (no explicit data licence published); and the curated hubs.
- **Curated hubs, lines and feed notes** (`data/seed.json`, built from `tools/catalog.mjs`): MIT, like the code.

## Maintaining the data

```bash
npm run build:data                    # tools/catalog.mjs -> data/seed.json, docs/, python/
node tools/build-world.mjs feeds      # refresh the world feed directory from the Mobility Database
node tools/build-world.mjs stations   # remove duplicate stations, recount totals
node tools/check-feeds.mjs            # check that the curated feed links still answer
```

These tools are the only code that downloads anything, and the library never loads them.

## Testing

```bash
npm test
python -m unittest discover -s python/tests
```

The Node suite also compares the Python client's results with the SDK's when a Python interpreter is available.

## Security

See [SECURITY.md](SECURITY.md) for how to report a vulnerability.

## License

[MIT](LICENSE)
