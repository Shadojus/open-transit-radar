import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from shadojus_transit_radar import TransitRadarClient  # noqa: E402


class BaseUrlTest(unittest.TestCase):
    def test_only_http_and_https_base_urls(self) -> None:
        for bad in ("file:///etc/passwd", "ftp://example.org", "example.org", ""):
            with self.assertRaises(ValueError):
                TransitRadarClient(base_url=bad)
        self.assertEqual(TransitRadarClient("https://example.org/").base_url, "https://example.org")


if __name__ == "__main__":
    unittest.main()
