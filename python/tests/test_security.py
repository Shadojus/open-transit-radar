import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from shadojus_transit_radar import TransitRadarClient, search_stops  # noqa: E402


class BaseUrlTest(unittest.TestCase):
    def test_only_http_and_https_base_urls(self) -> None:
        for bad in ("file:///etc/passwd", "ftp://example.org", "example.org", ""):
            with self.assertRaises(ValueError):
                TransitRadarClient(base_url=bad)
        self.assertEqual(TransitRadarClient("https://example.org/").base_url, "https://example.org")


class SearchLimitTest(unittest.TestCase):
    def test_overlong_search_text_is_cut(self) -> None:
        self.assertEqual(search_stops("zurich".ljust(100) + "x" * 100_000), search_stops("zurich"))


if __name__ == "__main__":
    unittest.main()
