"""Unit tests for shadojus_transit_radar (offline mode, REST client, and CLI)."""

from http.server import BaseHTTPRequestHandler, HTTPServer
import contextlib
import io
import json
import os
import re
import sys
import threading
import unittest
from contextlib import redirect_stdout
from typing import Any, Dict, List, Tuple
from urllib.parse import parse_qs, urlparse

_PKG_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if _PKG_ROOT not in sys.path:
    sys.path.insert(0, _PKG_ROOT)

from shadojus_transit_radar import (  # noqa: E402
    TransitRadarClient,
    departures,
    haversine_km,
    list_feeds,
    load_seed,
    search_stops,
    stops_near,
)
from shadojus_transit_radar.cli import main as cli_main  # noqa: E402


class TestOfflineSeed(unittest.TestCase):
    def test_seed_schema_loaded(self) -> None:
        seed = load_seed()
        self.assertEqual(seed.get("schema"), "open-transit-radar/seed@1")
        self.assertGreaterEqual(len(seed.get("stops", [])), 50)
        self.assertGreaterEqual(len(seed.get("lines", [])), 10)
        self.assertGreaterEqual(len(seed.get("feeds", [])), 10)

    def test_haversine_berlin_to_potsdam_sanity(self) -> None:
        # Berlin Hbf (52.525, 13.3694) -> Potsdam Hbf (52.3917, 13.0668) ~ 25.3 km
        dist = haversine_km(52.525, 13.3694, 52.3917, 13.0668)
        self.assertGreater(dist, 24.0)
        self.assertLess(dist, 27.0)
        self.assertAlmostEqual(haversine_km(52.525, 13.3694, 52.525, 13.3694), 0.0, places=6)

    def test_stops_near_berlin_and_filters(self) -> None:
        # From Potsdam region with 35 km radius, Berlin Hbf should be found
        near = stops_near(52.3917, 13.0668, radius_km=35.0, country="DE", mode="rail")
        ids = [s["id"] for s in near]
        self.assertIn("de-ber-hbf", ids)
        # Sorted ascending by distanceKm and rounded to 3 decimals
        dists = [s["distanceKm"] for s in near]
        self.assertEqual(dists, sorted(dists))
        for s in near:
            self.assertEqual(s["country"], "DE")
            self.assertIn("rail", s["modes"])
            self.assertEqual(round(s["distanceKm"], 3), s["distanceKm"])
            self.assertLessEqual(s["distanceKm"], 35.0)

        # Limit respected
        limited = stops_near(52.525, 13.3694, radius_km=500.0, limit=3)
        self.assertEqual(len(limited), 3)
        self.assertEqual(limited[0]["id"], "de-ber-hbf")
        self.assertEqual(limited[0]["distanceKm"], 0.0)

    def test_search_stops_diacritics_and_prefix_ranking(self) -> None:
        results = search_stops("zurich")
        names = [s["name"] for s in results]
        self.assertIn("Zürich HB", names)
        self.assertEqual(results[0]["name"], "Zürich HB")

        # Diacritic-insensitive search for München
        munich = search_stops("munchen", country="DE")
        self.assertTrue(any(s["id"] == "de-muc-hbf" for s in munich))

        # Spelling variants, English city names and partial names
        for query, stop_id in (("Koeln", "de-cgn-hbf"), ("Munich", "de-muc-hbf"), ("Frankfurt Hbf", "de-fra-hbf"), ("Zuerich", "ch-zrh-hb"), ("Kings Cross", "gb-lon-kgx")):
            self.assertEqual(search_stops(query)[0]["id"], stop_id, query)

        # Prefix matches rank before substring matches
        synthetic_seed = {
            "stops": [
                {"id": "x-2", "name": "Central Bern South", "city": "Other", "country": "CH", "lat": 0.0, "lng": 0.0, "modes": ["rail"], "tz": "UTC"},
                {"id": "x-1", "name": "Bern", "city": "Bern", "country": "CH", "lat": 0.0, "lng": 0.0, "modes": ["rail"], "tz": "UTC"},
            ]
        }
        ranked = search_stops("bern", seed=synthetic_seed)
        self.assertEqual([s["id"] for s in ranked], ["x-1", "x-2"])

    def test_list_feeds_filters(self) -> None:
        all_feeds = list_feeds()
        self.assertGreater(len(all_feeds), 0)

        de_feeds = list_feeds(country="de")
        self.assertGreater(len(de_feeds), 0)
        self.assertTrue(all(f["country"] == "DE" for f in de_feeds))

        rt_feeds = list_feeds(realtime_only=True)
        self.assertGreater(len(rt_feeds), 0)
        self.assertTrue(all(f["realtime"] is True for f in rt_feeds))
        self.assertLess(len(rt_feeds), len(all_feeds))

        de_rt = list_feeds(country="DE", realtime_only=True)
        self.assertTrue(all(f["country"] == "DE" and f["realtime"] is True for f in de_rt))

    def test_departures_ordering_and_determinism(self) -> None:
        fixed_at = "2026-06-01T08:00:00Z"
        deps1 = departures("de-ber-hbf", at=fixed_at, limit=10)
        deps2 = departures("de-ber-hbf", at=fixed_at, limit=10)

        self.assertEqual(deps1, deps2)
        self.assertGreater(len(deps1), 0)
        self.assertLessEqual(len(deps1), 10)

        expected_keys = {
            "stopId",
            "lineId",
            "line",
            "mode",
            "agency",
            "headsign",
            "scheduled",
            "scheduledLocal",
            "platform",
            "source",
            "realtime",
        }
        # Same form as the Node SDK, with milliseconds
        iso_z_re = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$")
        hhmm_re = re.compile(r"^\d{2}:\d{2}$")

        timestamps = [d["scheduled"] for d in deps1]
        self.assertEqual(timestamps, sorted(timestamps))

        for dep in deps1:
            self.assertEqual(set(dep.keys()), expected_keys)
            self.assertEqual(dep["stopId"], "de-ber-hbf")
            self.assertEqual(dep["source"], "schedule")
            self.assertIs(dep["realtime"], False)
            self.assertRegex(dep["scheduled"], iso_z_re)
            self.assertRegex(dep["scheduledLocal"], hhmm_re)
            self.assertGreaterEqual(dep["scheduled"], "2026-06-01T08:00:00.000Z")

    def test_departures_tomorrow_rollover_and_unknown_stop(self) -> None:
        # Late at night, departures should roll into tomorrow's local day
        late_deps = departures("de-ber-hbf", at="2026-06-01T23:55:00Z", limit=5)
        self.assertGreater(len(late_deps), 0)
        self.assertTrue(all(d["scheduled"] >= "2026-06-01T23:55:00.000Z" for d in late_deps))

        # Unknown stop returns empty list
        self.assertEqual(departures("nonexistent-stop-id", at="2026-06-01T08:00:00Z"), [])

    def test_departures_of_lines_running_past_midnight(self) -> None:
        # T13 runs 05:00 to 00:50: it has departures by day and still after midnight
        by_day = departures("se-sto-tcentralen", at="2026-06-01T08:00:00Z", limit=5)
        self.assertEqual(len(by_day), 5)
        after_midnight = departures("se-sto-tcentralen", at="2026-06-01T22:20:00Z", limit=3)
        self.assertEqual([d["scheduledLocal"] for d in after_midnight], ["00:20", "00:30", "00:40"])
        self.assertEqual(after_midnight[0]["scheduled"], "2026-06-01T22:20:00.000Z")

    def test_every_hub_has_a_board_and_lookup_by_code(self) -> None:
        for stop in load_seed()["stops"]:
            self.assertEqual(len(departures(stop["id"], at="2026-06-03T10:00:00Z", limit=2)), 2, stop["id"])
        self.assertEqual(departures("8503000", at="2026-06-03T10:00:00Z", limit=1)[0]["stopId"], "ch-zrh-hb")
        self.assertEqual(search_stops("8503000")[0]["id"], "ch-zrh-hb")
        self.assertTrue(all("metro" in s["modes"] for s in search_stops("", mode="metro", limit=200)))
        self.assertEqual([f["format"] for f in list_feeds(country="DE", format="gtfs-rt")], ["GTFS-RT"])

    def test_invalid_input_is_refused_or_defaulted(self) -> None:
        for lat, lng in ((95, 0), (0, 200), ("abc", 0), (None, 0), (True, 0)):
            with self.assertRaises(ValueError):
                stops_near(lat, lng)  # type: ignore[arg-type]
        with self.assertRaises(ValueError):
            stops_near(52.5, 13.4, radius_km=-1)
        # A missing or senseless limit means the default, as in the Node SDK
        self.assertEqual(len(stops_near(52.5, 13.4, radius_km=20000, limit=-3)), 25)
        self.assertEqual(len(departures("de-ber-hbf", at="2026-06-01T08:00:00Z", limit=0)), 15)


class TestTransitRadarClientAndCLI(unittest.TestCase):
    server: HTTPServer
    thread: threading.Thread
    base_url: str
    recorded_requests: List[Tuple[str, Dict[str, List[str]]]]

    @classmethod
    def setUpClass(cls) -> None:
        cls.recorded_requests = []

        class StubHandler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                pass

            def do_GET(self) -> None:  # noqa: N802
                parsed = urlparse(self.path)
                qs = parse_qs(parsed.query)
                cls.recorded_requests.append((parsed.path, qs))

                if parsed.path == "/v1/stops/near":
                    body: Dict[str, Any] = {
                        "count": 1,
                        "stops": [
                            {
                                "id": "de-ber-hbf",
                                "name": "Berlin Hbf",
                                "city": "Berlin",
                                "country": "DE",
                                "distanceKm": 0.123,
                            }
                        ],
                    }
                elif parsed.path == "/v1/stops":
                    body = {
                        "count": 1,
                        "stops": [
                            {
                                "id": "ch-zrh-hb",
                                "name": "Zürich HB",
                                "city": "Zürich",
                                "country": "CH",
                            }
                        ],
                    }
                elif parsed.path == "/v1/stops/de-ber-hbf/departures":
                    body = {
                        "stopId": "de-ber-hbf",
                        "stop": {"id": "de-ber-hbf", "name": "Berlin Hbf"},
                        "at": "2026-06-01T08:00:00Z",
                        "source": "schedule",
                        "count": 1,
                        "departures": [
                            {
                                "stopId": "de-ber-hbf",
                                "lineId": "de-ice-bm",
                                "line": "ICE 28",
                                "mode": "rail",
                                "headsign": "München Hbf",
                                "scheduled": "2026-06-01T08:30:00Z",
                                "scheduledLocal": "10:30",
                                "source": "schedule",
                                "realtime": False,
                            }
                        ],
                    }
                elif parsed.path == "/v1/feeds":
                    body = {
                        "count": 1,
                        "feeds": [
                            {
                                "id": "de-gtfs-rt",
                                "name": "Germany GTFS-RT",
                                "country": "DE",
                                "realtime": True,
                            }
                        ],
                    }
                elif parsed.path == "/v1/world/feeds":
                    body = {"count": 1, "feeds": [{"id": "mdb-1", "country": "CA", "realtime": True}]}
                elif parsed.path == "/v1/world/feeds/countries":
                    body = {"count": 1, "countries": [{"code": "US", "count": 900}]}
                elif parsed.path in ("/v1/world/stations", "/v1/world/stations/near"):
                    body = {"count": 1, "stations": [{"id": "tl-17509", "name": "Praha hl.n.", "country": "CZ"}]}
                elif parsed.path == "/v1/sources":
                    body = {
                        "count": 1,
                        "sources": [{"id": "seed", "name": "Bundled Seed"}],
                    }
                else:
                    self.send_response(404)
                    self.end_headers()
                    return

                raw = json.dumps(body).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        cls.server = HTTPServer(("127.0.0.1", 0), StubHandler)
        host, port = cls.server.server_address
        cls.base_url = f"http://{host}:{port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def setUp(self) -> None:
        self.recorded_requests.clear()
        self.client = TransitRadarClient(base_url=self.base_url, timeout=5)

    def test_client_stops_near(self) -> None:
        stops = self.client.stops_near(
            52.525, 13.3694, radius_km=15, mode="rail", country="DE", limit=5
        )
        self.assertEqual(len(stops), 1)
        self.assertEqual(stops[0]["id"], "de-ber-hbf")
        path, qs = self.recorded_requests[-1]
        self.assertEqual(path, "/v1/stops/near")
        self.assertEqual(qs["radiusKm"], ["15"])
        self.assertEqual(qs["mode"], ["rail"])
        self.assertEqual(qs["country"], ["DE"])
        self.assertEqual(qs["limit"], ["5"])

    def test_client_search_stops(self) -> None:
        stops = self.client.search_stops("zurich", country="CH", limit=10)
        self.assertEqual(len(stops), 1)
        self.assertEqual(stops[0]["id"], "ch-zrh-hb")
        path, qs = self.recorded_requests[-1]
        self.assertEqual(path, "/v1/stops")
        self.assertEqual(qs["q"], ["zurich"])
        self.assertEqual(qs["country"], ["CH"])
        self.assertEqual(qs["limit"], ["10"])

    def test_client_departures(self) -> None:
        deps = self.client.departures(
            "de-ber-hbf", limit=5, at="2026-06-01T08:00:00Z", live=True
        )
        self.assertIsInstance(deps, list)
        self.assertEqual(len(deps), 1)
        self.assertEqual(deps[0]["line"], "ICE 28")
        path, qs = self.recorded_requests[-1]
        self.assertEqual(path, "/v1/stops/de-ber-hbf/departures")
        self.assertEqual(qs["limit"], ["5"])
        self.assertEqual(qs["at"], ["2026-06-01T08:00:00Z"])
        self.assertEqual(qs["live"], ["true"])

    def test_client_list_feeds_and_sources(self) -> None:
        feeds = self.client.list_feeds(country="DE", realtime_only=True)
        self.assertEqual(len(feeds), 1)
        self.assertEqual(feeds[0]["id"], "de-gtfs-rt")
        path, qs = self.recorded_requests[-1]
        self.assertEqual(path, "/v1/feeds")
        self.assertEqual(qs["country"], ["DE"])
        self.assertEqual(qs["realtimeOnly"], ["true"])

        srcs = self.client.sources()
        self.assertEqual(len(srcs), 1)
        self.assertEqual(srcs[0]["id"], "seed")
        self.assertEqual(self.recorded_requests[-1][0], "/v1/sources")

    def test_client_board_and_world_catalogs(self) -> None:
        board = self.client.departure_board("de-ber-hbf", limit=5)
        self.assertEqual(board["source"], "schedule")
        self.assertEqual(board["departures"][0]["line"], "ICE 28")

        self.assertEqual(self.client.world_feeds("toronto", country="CA", realtime_only=True, limit=5)[0]["id"], "mdb-1")
        path, qs = self.recorded_requests[-1]
        self.assertEqual((path, qs["q"], qs["country"], qs["realtimeOnly"], qs["limit"]), ("/v1/world/feeds", ["toronto"], ["CA"], ["true"], ["5"]))
        self.assertEqual(self.client.world_feed_countries()[0]["code"], "US")
        self.assertEqual(self.client.world_stations("Praha hl", limit=3)[0]["country"], "CZ")
        self.assertEqual(self.client.world_stations_near(50.083, 14.435, radius_km=2)[0]["name"], "Praha hl.n.")
        path, qs = self.recorded_requests[-1]
        self.assertEqual((path, qs["lat"], qs["radiusKm"]), ("/v1/world/stations/near", ["50.083"], ["2"]))

    def test_cli_commands_that_need_a_server(self) -> None:
        for argv in (["sources"], ["world-feeds", "toronto"], ["world-stations", "praha"], ["departures", "no-osl-s", "--live"]):
            with self.assertRaises(SystemExit), redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                cli_main(argv)
        buf = io.StringIO()
        with redirect_stdout(buf):
            self.assertEqual(cli_main(["--server", self.base_url, "world-stations", "praha", "hl"]), 0)
        self.assertEqual(json.loads(buf.getvalue())[0]["country"], "CZ")
        self.assertEqual(self.recorded_requests[-1][1]["q"], ["praha hl"])
        buf = io.StringIO()
        with redirect_stdout(buf):
            self.assertEqual(cli_main(["search", "frankfurt", "hbf", "--mode", "rail"]), 0)
        self.assertEqual(json.loads(buf.getvalue())[0]["id"], "de-fra-hbf")

    def test_cli_offline_and_server_modes(self) -> None:
        # Offline search
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = cli_main(["search", "zurich"])
        self.assertEqual(rc, 0)
        parsed = json.loads(buf.getvalue())
        self.assertTrue(any(s["name"] == "Zürich HB" for s in parsed))

        # Offline near
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = cli_main(["near", "52.525", "13.3694", "--radius-km", "10", "--limit", "5"])
        self.assertEqual(rc, 0)
        parsed = json.loads(buf.getvalue())
        self.assertEqual(parsed[0]["id"], "de-ber-hbf")

        # Offline feeds
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = cli_main(["feeds", "--country", "DE", "--realtime"])
        self.assertEqual(rc, 0)
        parsed = json.loads(buf.getvalue())
        self.assertTrue(all(f["country"] == "DE" and f["realtime"] for f in parsed))

        # Offline departures
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = cli_main(["departures", "de-ber-hbf", "--limit", "3", "--at", "2026-06-01T08:00:00Z"])
        self.assertEqual(rc, 0)
        parsed = json.loads(buf.getvalue())
        self.assertEqual(len(parsed), 3)

        # REST --server mode (flag before subcommand and after subcommand)
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = cli_main(["--server", self.base_url, "search", "zurich"])
        self.assertEqual(rc, 0)
        parsed = json.loads(buf.getvalue())
        self.assertEqual(parsed[0]["id"], "ch-zrh-hb")

        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = cli_main(["departures", "de-ber-hbf", "--limit", "5", "--server", self.base_url])
        self.assertEqual(rc, 0)
        parsed = json.loads(buf.getvalue())
        self.assertEqual(parsed[0]["line"], "ICE 28")


if __name__ == "__main__":
    unittest.main()
