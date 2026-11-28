"""Command-line interface for shadojus-transit-radar."""

import argparse
import json
import sys
from typing import Any, List, Optional

from .client import (
    TransitRadarClient,
    departures,
    list_feeds,
    search_stops,
    stops_near,
)


def _add_common_flags(parser: argparse.ArgumentParser, suppress_defaults: bool = False) -> None:
    default_server = argparse.SUPPRESS if suppress_defaults else None
    default_json = argparse.SUPPRESS if suppress_defaults else True
    parser.add_argument(
        "--server",
        default=default_server,
        help="Use REST client against an Open Transit Radar server URL instead of offline seed",
    )
    parser.add_argument(
        "--json",
        dest="as_json",
        action="store_true",
        default=default_json,
        help="Output JSON (default)",
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="shadojus-transit-radar",
        description="Query public transit stops, feeds, and departures (offline or via REST).",
    )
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
    p_search.add_argument("q", help="Search query")
    p_search.add_argument("--country", default=None, help="Filter by ISO country code")
    p_search.add_argument("--limit", type=int, default=25, help="Maximum number of results")
    _add_common_flags(p_search, suppress_defaults=True)

    p_feeds = subparsers.add_parser("feeds", help="List transit feeds")
    p_feeds.add_argument("--country", default=None, help="Filter by ISO country code")
    p_feeds.add_argument(
        "--realtime",
        action="store_true",
        default=False,
        help="Only include feeds with realtime support",
    )
    _add_common_flags(p_feeds, suppress_defaults=True)

    p_deps = subparsers.add_parser("departures", help="List upcoming departures for a stop")
    p_deps.add_argument("stopId", help="Stop ID (e.g. de-ber-hbf)")
    p_deps.add_argument("--limit", type=int, default=15, help="Maximum number of departures")
    p_deps.add_argument("--at", default=None, help="ISO-8601 reference timestamp (default: now)")
    _add_common_flags(p_deps, suppress_defaults=True)

    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    server_url: Optional[str] = getattr(args, "server", None)
    client: Optional[TransitRadarClient] = (
        TransitRadarClient(base_url=server_url) if server_url else None
    )

    result: Any
    if args.command == "near":
        if client is not None:
            result = client.stops_near(
                args.lat,
                args.lng,
                radius_km=args.radius_km,
                mode=args.mode,
                country=args.country,
                limit=args.limit,
            )
        else:
            result = stops_near(
                args.lat,
                args.lng,
                radius_km=args.radius_km,
                mode=args.mode,
                country=args.country,
                limit=args.limit,
            )
    elif args.command == "search":
        if client is not None:
            result = client.search_stops(
                args.q,
                country=args.country,
                limit=args.limit,
            )
        else:
            result = search_stops(
                args.q,
                country=args.country,
                limit=args.limit,
            )
    elif args.command == "feeds":
        if client is not None:
            result = client.list_feeds(
                country=args.country,
                realtime_only=args.realtime,
            )
        else:
            result = list_feeds(
                country=args.country,
                realtime_only=args.realtime,
            )
    elif args.command == "departures":
        if client is not None:
            result = client.departures(
                args.stopId,
                limit=args.limit,
                at=args.at,
            )
        else:
            result = departures(
                args.stopId,
                at=args.at,
                limit=args.limit,
            )
    else:  # pragma: no cover
        parser.error(f"Unknown command: {args.command}")
        return 2

    sys.stdout.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
