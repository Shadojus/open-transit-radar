# shadojus-transit-radar

Zero-dependency Python (>=3.9) stdlib package and CLI for **Open Transit Radar**.

Two modes:
- **Bundled data**: queries the curated `open-transit-radar/seed@1` dataset (`shadojus_transit_radar/seed.json`): hubs, feed directory and sample departure boards. The results equal those of the Node SDK.
- **REST client**: `TransitRadarClient` talks to a running Open Transit Radar server, which adds live departures (Norway, Switzerland), the worldwide feed catalog and the station gazetteer.

Departures from the bundled data are **illustrative samples**: real lines and plausible travel times, invented departure minutes.

## Installation

```bash
pip install ./python
```

On Windows also `pip install tzdata`. Without a timezone database the client warns and computes departure times in UTC.

## Python API

### Bundled data

```python
from shadojus_transit_radar import stops_near, search_stops, list_feeds, departures, get_stop

nearby = stops_near(52.525, 13.3694, radius_km=10, mode="rail", country="DE")
matches = search_stops("zurich")            # also "Koeln", "Munich", "Frankfurt Hbf", a UIC code
feeds = list_feeds(country="DE", realtime_only=True, format="GTFS-RT")
deps = departures("de-ber-hbf", at="2026-06-01T08:00:00Z", limit=10)
stop = get_stop("8503000")                  # by id, UIC or Entur id
```

### REST client

```python
from shadojus_transit_radar import TransitRadarClient

client = TransitRadarClient(base_url="http://127.0.0.1:8787", timeout=10)
nearby = client.stops_near(52.525, 13.3694, radius_km=10, mode="rail")
matches = client.search_stops("zurich")
rows = client.departures("no-osl-s", limit=10, live=True)        # rows only
board = client.departure_board("no-osl-s", limit=10, live=True)  # with source, isLive, fallbackReason
feeds = client.list_feeds(country="DE", realtime_only=True)
sources = client.sources()
world = client.world_feeds("toronto", country="CA", realtime_only=True)
stations = client.world_stations("Praha hl")
around = client.world_stations_near(50.083, 14.435, radius_km=5)
```

## CLI

```bash
shadojus-transit-radar near 52.525 13.3694 --radius-km 10 --mode rail
shadojus-transit-radar search zurich
shadojus-transit-radar feeds --country DE --realtime
shadojus-transit-radar departures de-ber-hbf --limit 5 --at 2026-06-01T08:00:00Z

# Ask a running REST server (start one with: node src/cli.mjs serve)
shadojus-transit-radar --server http://127.0.0.1:8787 departures no-osl-s --live
shadojus-transit-radar --server http://127.0.0.1:8787 world-stations Praha hl
shadojus-transit-radar --server http://127.0.0.1:8787 world-feeds toronto --realtime
shadojus-transit-radar --server http://127.0.0.1:8787 sources
```

## License

MIT
