"""Open Transit Radar — zero-dependency offline & REST Python client."""

from .client import (
    EARTH_RADIUS_KM,
    TransitRadarClient,
    departures,
    get_stop,
    haversine_km,
    list_feeds,
    load_seed,
    search_stops,
    stops_near,
)
from ._version import __version__

__all__ = [
    "EARTH_RADIUS_KM",
    "TransitRadarClient",
    "departures",
    "get_stop",
    "haversine_km",
    "list_feeds",
    "load_seed",
    "search_stops",
    "stops_near",
    "__version__",
]
