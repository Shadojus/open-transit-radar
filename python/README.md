# shadojus-transit-radar

Zero-dependency Python (>=3.9) stdlib package and CLI for **Open Transit Radar**.

Supports two modes:
- **Offline mode**: queries the bundled `open-transit-radar/seed@1` dataset (`shadojus_transit_radar/seed.json`) for stops, feeds, and deterministic timetable departures.
- **REST client mode**: talks to a running Open Transit Radar HTTP server via `TransitRadarClient`.

## Installation

```bash
pip install ./python
```

## Python API

### Offline mode

```python
from shadojus_transit_radar import (
    stops_near,
    search_stops,
    list_feeds,
    departures,
)

nearby = stops_near(52.525, 13.3694, radius_km=10, mode="rail", country="DE")
matches = search_stops("zurich")
feeds = list_feeds(country="DE", realtime_only=True)
deps = departures("de-ber-hbf", at="2026-06-01T08:00:00Z", limit=10)
```

### REST client mode

```python
from shadojus_transit_radar import TransitRadarClient

client = TransitRadarClient(base_url="http://127.0.0.1:8787", timeout=10)
nearby = client.stops_near(52.525, 13.3694, radius_km=10, mode="rail")
matches = client.search_stops("zurich")
deps = client.departures("de-ber-hbf", limit=10, at="2026-06-01T08:00:00Z")
feeds = client.list_feeds(country="DE", realtime_only=True)
sources = client.sources()
```

## CLI

```bash
shadojus-transit-radar near 52.525 13.3694 --radius-km 10 --mode rail
shadojus-transit-radar search zurich
shadojus-transit-radar feeds --country DE --realtime
shadojus-transit-radar departures de-ber-hbf --limit 5 --at 2026-06-01T08:00:00Z

# Query a live Open Transit Radar REST server instead of the bundled seed:
shadojus-transit-radar --server http://127.0.0.1:8787 near 52.525 13.3694
```

## License

MIT
