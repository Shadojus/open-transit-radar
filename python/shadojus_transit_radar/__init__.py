"""Open Transit Radar — zero-dependency offline & REST Python client."""

from .client import (
    EARTH_RADIUS_KM,
    TransitRadarClient,
    departures,
    haversine_km,
    list_feeds,
    load_seed,
    search_stops,
    stops_near,
)

__version__ = "1.0.0"

__all__ = [
    "EARTH_RADIUS_KM",
    "TransitRadarClient",
    "departures",
    "haversine_km",
    "list_feeds",
    "load_seed",
    "search_stops",
    "stops_near",
    "__version__",
]
