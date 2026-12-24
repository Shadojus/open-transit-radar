"""Command-line interface for shadojus-transit-radar."""

import argparse
import json
import sys
from typing import Any, List, Optional

from ._version import __version__
from .client import (
    TransitRadarClient,
    departures,
    list_feeds,
    search_stops,
    stops_near,
)


def _add_common_flags(parser: argparse.ArgumentParser, suppress_defaults: bool = False) -> None:
    # On a subcommand the defaults are suppressed so they do not overwrite a flag given before it
    default = argparse.SUPPRESS if suppress_defaults else None
    parser.add_argument(
        "--server",
        default=default,
        help="Ask an Open Transit Radar REST server at this URL instead of the bundled data",
    )
    parser.add_argument(
        "--json",
        dest="as_json",
        action="store_true",
        default=argparse.SUPPRESS if suppress_defaults else True,
        help="Accepted for compatibility with the Node CLI; output is always JSON",
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="shadojus-transit-radar",
        description="Query public transit stops, feeds, and departures (bundled data or a REST server).",
    )
    parser.add_argument("--version", action="version", version=__version__)
    _add_common_flags(parser, suppress_defaults=False)

    subparsers = parser.add_subparsers(dest="command", required=True)

    p_near = subparsers.add_parser("near", help="Find stops near coordinates")
    p_near.add_argument("lat", type=float, help="Latitude in decimal degrees")
    p_near.add_argument("lng", type=float, help="Longitude in decimal degrees")
    p_near.add_argument("--radius-km", type=float, default=10.0, help="Search radius in km")
    p_near.add_argument("--mode", default=None, help="Filter by transport mode (e.g. rail, metro, tram)")
    p_near.add_argument("--country", default=None, help="Filter by ISO country code (e.g. DE)")
    p_near.add_argument("--limit", type=int, default=25, help="Maximum number of results")
    _add_common_flags(p_near, suppress_defaults=True)

    p_search = subparsers.add_parser("search", help="Search stops by name, city, or id")
    p_search.add_argument("q", nargs="+", help="Search query")
    p_search.add_argument("--country", default=None, help="Filter by ISO country code")
    p_search.add_argument("--mode", default=None, help="Filter by transport mode")
    p_search.add_argument("--limit", type=int, default=25, help="Maximum number of results")
    _add_common_flags(p_search, suppress_defaults=True)

    p_feeds = subparsers.add_parser("feeds", help="List curated transit feeds")
    p_feeds.add_argument("--country", default=None, help="Filter by ISO country code")
    p_feeds.add_argument("--realtime", action="store_true", default=False, help="Only feeds with realtime support")
    p_feeds.add_argument("--format", default=None, help="Filter by format (GTFS, GTFS-RT, API, CATALOG)")
    _add_common_flags(p_feeds, suppress_defaults=True)

    p_deps = subparsers.add_parser(
        "departures",
        help="Upcoming departures for a stop (illustrative samples unless --server and --live are given)",
    )
    p_deps.add_argument("stopId", help="Stop ID (e.g. de-ber-hbf)")
    p_deps.add_argument("--limit", type=int, default=15, help="Maximum number of departures")
    p_deps.add_argument("--at", default=None, help="ISO-8601 reference timestamp (default: now)")
    p_deps.add_argument("--live", action="store_true", default=False, help="Live departures (needs --server; Norway and Switzerland)")
    _add_common_flags(p_deps, suppress_defaults=True)

    p_sources = subparsers.add_parser("sources", help="Data sources and licences (needs --server)")
    _add_common_flags(p_sources, suppress_defaults=True)

    p_wfeeds = subparsers.add_parser("world-feeds", help="Search the worldwide feed catalog (needs --server)")
    p_wfeeds.add_argument("q", nargs="*", help="Search query")
    p_wfeeds.add_argument("--country", default=None, help="Filter by ISO country code")
    p_wfeeds.add_argument("--realtime", action="store_true", default=False, help="Only GTFS-RT feeds")
    p_wfeeds.add_argument("--limit", type=int, default=25, help="Maximum number of results")
    _add_common_flags(p_wfeeds, suppress_defaults=True)

    p_wstations = subparsers.add_parser("world-stations", help="Search the station gazetteer (needs --server)")
    p_wstations.add_argument("q", nargs="+", help="Search query")
    p_wstations.add_argument("--country", default=None, help="Filter by ISO country code")
    p_wstations.add_argument("--limit", type=int, default=25, help="Maximum number of results")
    _add_common_flags(p_wstations, suppress_defaults=True)

    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    server_url: Optional[str] = getattr(args, "server", None)
    client: Optional[TransitRadarClient] = TransitRadarClient(base_url=server_url) if server_url else None

    def need_server(what: str) -> TransitRadarClient:
        if client is None:
            parser.error(f"{what} needs --server URL (the Python package bundles only the curated seed)")
        return client  # type: ignore[return-value]

    result: Any
    if args.command == "near":
        source = client.stops_near if client is not None else stops_near
        result = source(
            args.lat,
            args.lng,
            radius_km=args.radius_km,
            mode=args.mode,
            country=args.country,
            limit=args.limit,
        )
    elif args.command == "search":
        source = client.search_stops if client is not None else search_stops
        result = source(" ".join(args.q), country=args.country, mode=args.mode, limit=args.limit)
    elif args.command == "feeds":
        source = client.list_feeds if client is not None else list_feeds
        result = source(country=args.country, realtime_only=args.realtime, format=args.format)
    elif args.command == "departures":
        if args.live:
            result = need_server("--live").departures(args.stopId, limit=args.limit, at=args.at, live=True)
        elif client is not None:
            result = client.departures(args.stopId, limit=args.limit, at=args.at)
        else:
            result = departures(args.stopId, at=args.at, limit=args.limit)
    elif args.command == "sources":
        result = need_server("sources").sources()
    elif args.command == "world-feeds":
        result = need_server("world-feeds").world_feeds(
            " ".join(args.q), country=args.country, realtime_only=args.realtime, limit=args.limit
        )
    elif args.command == "world-stations":
        result = need_server("world-stations").world_stations(" ".join(args.q), country=args.country, limit=args.limit)
    else:  # pragma: no cover
        parser.error(f"Unknown command: {args.command}")
        return 2

    sys.stdout.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
