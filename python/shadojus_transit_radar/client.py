"""Offline transit queries and REST client for Open Transit Radar."""

from datetime import datetime, timedelta, timezone
import json
import math
import os
from typing import Any, Dict, List, Optional, Tuple, Union
import unicodedata
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import Request, urlopen
import warnings

from ._version import __version__

try:
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
except ImportError:  # pragma: no cover
    ZoneInfo = None  # type: ignore
    ZoneInfoNotFoundError = Exception  # type: ignore


EARTH_RADIUS_KM = 6371.0088
MAX_RESPONSE_BYTES = 10_000_000

_SEED_CACHE: Optional[Dict[str, Any]] = None


def _default_seed_path() -> str:
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "seed.json")


def load_seed(path: Optional[str] = None) -> Dict[str, Any]:
    """Load the bundled seed.json (or a custom seed path)."""
    global _SEED_CACHE
    if path is None:
        if _SEED_CACHE is None:
            with open(_default_seed_path(), "r", encoding="utf-8") as fh:
                _SEED_CACHE = json.load(fh)
        return _SEED_CACHE
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in kilometers using mean Earth radius R=6371.0088 km."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lng2 - lng1)
    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return EARTH_RADIUS_KM * c


def _normalize_text(text: str) -> str:
    """Lowercase and strip combining diacritical marks via NFKD."""
    decomposed = unicodedata.normalize("NFKD", text)
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return stripped.lower().strip()


# Longer search text matches no stop but costs time on every row
_MAX_QUERY_CHARS = 100

_CITY_ALIASES = {
    "munich": "munchen", "cologne": "koln", "nuremberg": "nurnberg", "vienna": "wien", "geneva": "geneve", "genf": "geneve",
    "rome": "roma", "rom": "roma", "milan": "milano", "mailand": "milano", "venice": "venezia", "venedig": "venezia",
    "florence": "firenze", "florenz": "firenze", "naples": "napoli", "neapel": "napoli", "turin": "torino",
    "prague": "praha", "prag": "praha", "warsaw": "warszawa", "warschau": "warszawa", "brussels": "bruxelles", "brussel": "bruxelles",
    "antwerp": "antwerpen", "copenhagen": "kobenhavn", "kopenhagen": "kobenhavn", "gothenburg": "goteborg",
    "lisbon": "lisboa", "lissabon": "lisboa", "seville": "sevilla", "cracow": "krakow", "krakau": "krakow",
}

_UMLAUTS = str.maketrans(
    {"ä": "ae", "æ": "ae", "ö": "oe", "ø": "oe", "ü": "ue", "å": "aa", "Ä": "ae", "Æ": "ae", "Ö": "oe", "Ø": "oe", "Ü": "ue", "Å": "aa"}
)


def _search_text(text: str) -> str:
    """Search form: no accents or punctuation, "Hauptbahnhof" equals "Hbf"."""
    plain = _normalize_text(text)
    for src, dst in (("ß", "ss"), ("ø", "o"), ("æ", "ae"), ("ł", "l"), ("'", ""), ("’", "")):
        plain = plain.replace(src, dst)
    words = "".join(ch if ch.isalnum() else " " for ch in plain).split()
    return " ".join(words).replace("hauptbahnhof", "hbf")


def _matches_words(text: str, query: str) -> bool:
    """True when every word of the query starts a word of the text, whatever the spelling variant."""
    tokens = _search_text(query).split()
    if not tokens:
        return False
    expanded = unicodedata.normalize("NFC", text).translate(_UMLAUTS)
    words = (_search_text(text) + " " + _search_text(expanded)).split()
    return all(
        any(w.startswith(t) or (t in _CITY_ALIASES and w.startswith(_CITY_ALIASES[t])) for w in words) for t in tokens
    )


def _resolve_tz(tz_name: Optional[str]) -> Any:
    """Resolve an IANA timezone name, falling back to UTC if tzdata is missing."""
    if not tz_name:
        return timezone.utc
    if ZoneInfo is not None:
        try:
            return ZoneInfo(tz_name)
        except (ZoneInfoNotFoundError, KeyError, ValueError):
            pass
    # Windows ships no timezone database; without it local times would silently be UTC
    warnings.warn(
        f"No timezone data for {tz_name!r}; departure times are computed in UTC. "
        "Install the 'tzdata' package to fix this.",
        RuntimeWarning,
        stacklevel=3,
    )
    return timezone.utc


def _clamp_limit(limit: Any, fallback: int, maximum: int) -> int:
    """Same rule as the Node SDK: a missing or invalid limit means the default."""
    try:
        number = float(limit)
    except (TypeError, ValueError):
        return fallback
    if not math.isfinite(number) or number <= 0:
        return fallback
    return min(maximum, int(number))


def _coordinate(value: Any, name: str, bound: float) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        number = math.nan
    if isinstance(value, bool) or not math.isfinite(number) or abs(number) > bound:
        raise ValueError(f"{name} must be a finite number between {-bound:g} and {bound:g}")
    return number


def _iso_ms(moment: datetime) -> str:
    """UTC timestamp in the same form the Node SDK prints: 2026-06-01T08:00:00.000Z."""
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"


def _parse_at(at: Optional[Union[str, datetime]]) -> datetime:
    """Parse an ISO-8601 string or datetime into a timezone-aware UTC datetime."""
    if at is None:
        return datetime.now(timezone.utc)
    if isinstance(at, datetime):
        if at.tzinfo is None:
            return at.replace(tzinfo=timezone.utc)
        return at.astimezone(timezone.utc)
    text = str(at).strip()
    if text.endswith("Z") or text.endswith("z"):
        text = text[:-1] + "+00:00"
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _parse_hhmm(hhmm: str) -> int:
    parts = hhmm.split(":")
    return int(parts[0]) * 60 + int(parts[1])


def stops_near(
    lat: float,
    lng: float,
    radius_km: float = 10.0,
    mode: Optional[str] = None,
    country: Optional[str] = None,
    limit: int = 25,
    seed: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Find stops within radius_km of (lat, lng), sorted ascending by distanceKm."""
    lat = _coordinate(lat, "lat", 90.0)
    lng = _coordinate(lng, "lng", 180.0)
    try:
        radius = float(radius_km)
    except (TypeError, ValueError):
        radius = math.nan
    if not math.isfinite(radius) or radius < 0:
        raise ValueError("radius_km must be a non-negative finite number")

    data = seed if seed is not None else load_seed()
    mode_norm = mode.lower().strip() if mode else None
    country_norm = country.upper().strip() if country else None

    matches: List[Tuple[float, str, Dict[str, Any]]] = []
    for stop in data.get("stops", []):
        if country_norm and str(stop.get("country", "")).upper() != country_norm:
            continue
        if mode_norm and mode_norm not in stop.get("modes", []):
            continue
        dist = haversine_km(lat, lng, float(stop["lat"]), float(stop["lng"]))
        if dist <= radius:
            item = dict(stop)
            item["distanceKm"] = round(dist, 3)
            matches.append((item["distanceKm"], str(stop.get("id", "")), item))

    matches.sort(key=lambda entry: (entry[0], entry[1]))
    return [entry[2] for entry in matches[: _clamp_limit(limit, 25, 200)]]


def search_stops(
    query: str = "",
    country: Optional[str] = None,
    limit: int = 25,
    seed: Optional[Dict[str, Any]] = None,
    mode: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Case- and diacritic-insensitive search across stop name, city, id, UIC and Entur id.

    Ranks like the Node SDK: exact match, then name or id prefix, then city prefix,
    then any mention, then spelling variants ("Koeln", "Munich", loose word order).
    """
    data = seed if seed is not None else load_seed()
    query = str(query or "")[:_MAX_QUERY_CHARS]
    q_norm = _normalize_text(query)
    country_norm = country.upper().strip() if country else None
    mode_norm = mode.lower().strip() if mode else None

    ranked: List[Tuple[int, str, Dict[str, Any]]] = []
    for stop in data.get("stops", []):
        if country_norm and str(stop.get("country", "")).upper() != country_norm:
            continue
        if mode_norm and mode_norm not in stop.get("modes", []):
            continue
        name = str(stop.get("name", ""))
        if not q_norm:
            ranked.append((3, name, dict(stop)))
            continue

        name_norm = _normalize_text(name)
        city_norm = _normalize_text(str(stop.get("city", "")))
        id_norm = _normalize_text(str(stop.get("id", "")))
        uic = _normalize_text(str(stop.get("uic") or ""))
        entur = _normalize_text(str(stop.get("entur") or ""))

        if q_norm in (id_norm, name_norm, uic, entur):
            rank = 0
        elif name_norm.startswith(q_norm) or id_norm.startswith(q_norm):
            rank = 1
        elif city_norm.startswith(q_norm):
            rank = 2
        elif any(q_norm in field for field in (name_norm, city_norm, id_norm, uic, entur)):
            rank = 3
        elif _matches_words(f"{name} {stop.get('city', '')}", query):
            rank = 4
        else:
            continue
        ranked.append((rank, name, dict(stop)))

    ranked.sort(key=lambda entry: (entry[0], _normalize_text(entry[1]), entry[1]))
    return [entry[2] for entry in ranked[: _clamp_limit(limit, 25, 200)]]


def list_feeds(
    country: Optional[str] = None,
    realtime_only: bool = False,
    seed: Optional[Dict[str, Any]] = None,
    format: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """List curated feeds from the seed, optionally filtered by country, realtime and format."""
    data = seed if seed is not None else load_seed()
    country_norm = country.upper().strip() if country else None
    format_norm = format.upper().strip() if format else None

    results: List[Dict[str, Any]] = []
    for feed in data.get("feeds", []):
        if country_norm and str(feed.get("country", "")).upper() != country_norm:
            continue
        if realtime_only and not bool(feed.get("realtime", False)):
            continue
        if format_norm and str(feed.get("format", "")).upper() != format_norm:
            continue
        results.append(dict(feed))
    return results


def get_stop(stop_id: str, seed: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    """Return one stop by id, UIC code or Entur StopPlace id, or None if unknown."""
    data = seed if seed is not None else load_seed()
    wanted = str(stop_id or "").strip()
    if not wanted:
        return None
    for stop in data.get("stops", []):
        if wanted in (str(stop.get("id")), str(stop.get("uic") or ""), str(stop.get("entur") or "")):
            return stop
    return None


def departures(
    stop_id: str,
    at: Optional[Union[str, datetime]] = None,
    limit: int = 15,
    seed: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Upcoming sample departures for a stop, computed from the seed's line patterns.

    These are illustrative samples, not the real timetable. The rows equal those of the
    Node SDK's scheduledDepartures().
    """
    data = seed if seed is not None else load_seed()
    stop = get_stop(stop_id, data)
    if stop is None:
        return []

    tz = _resolve_tz(stop.get("tz"))
    at_utc = _parse_at(at)
    base_date = at_utc.astimezone(tz).date()

    results: List[Tuple[datetime, Dict[str, Any]]] = []
    for line in data.get("lines", []):
        offset_min = next((int(e.get("offsetMin", 0)) for e in line.get("stops", []) if e.get("id") == stop["id"]), None)
        if offset_min is None:
            continue

        days = set(int(d) for d in line.get("days", []))
        first_min = _parse_hhmm(str(line["first"]))
        last_min = _parse_hhmm(str(line["last"]))
        if last_min < first_min:
            # Service runs past midnight, e.g. 04:40 to 00:10
            last_min += 1440
        headway = max(1, int(line.get("headwayMin") or 60))

        # Yesterday's late runs still leave after midnight; the next days fill a late board
        for day_offset in (-1, 0, 1, 2):
            service_date = base_date + timedelta(days=day_offset)
            if service_date.isoweekday() not in days:
                continue
            for origin_min in range(first_min, last_min + 1, headway):
                extra_days, rem_min = divmod(origin_min + offset_min, 1440)
                dep_date = service_date + timedelta(days=extra_days)
                dep_local = datetime(dep_date.year, dep_date.month, dep_date.day, rem_min // 60, rem_min % 60, tzinfo=tz)
                dep_utc = dep_local.astimezone(timezone.utc)
                if dep_utc < at_utc:
                    continue
                results.append(
                    (
                        dep_utc,
                        {
                            "stopId": stop["id"],
                            "lineId": line["id"],
                            "line": line["short"],
                            "mode": line["mode"],
                            "agency": line.get("agency"),
                            "headsign": line["headsign"],
                            "scheduled": _iso_ms(dep_utc),
                            "scheduledLocal": f"{rem_min // 60:02d}:{rem_min % 60:02d}",
                            "platform": None,
                            "source": "schedule",
                            "realtime": False,
                        },
                    )
                )

    results.sort(key=lambda item: (item[0], item[1]["line"], item[1]["lineId"]))
    return [row for _, row in results[: _clamp_limit(limit, 15, 100)]]


class TransitRadarClient:
    """HTTP REST client for an Open Transit Radar server."""

    def __init__(
        self,
        base_url: str = "http://127.0.0.1:8787",
        timeout: float = 10.0,
    ) -> None:
        # urlopen also accepts file:// and ftp://, which a REST base URL never needs.
        parts = urlsplit(base_url)
        if parts.scheme not in ("http", "https") or not parts.netloc:
            raise ValueError("base_url must be an http:// or https:// URL")
        self.base_url = base_url.rstrip("/")
        self.timeout = float(timeout)

    def _get_json(
        self, path: str, params: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        url = self.base_url + path
        if params:
            clean_params = {
                k: v for k, v in params.items() if v is not None
            }
            if clean_params:
                url = url + "?" + urlencode(clean_params)
        req = Request(
            url,
            headers={
                "Accept": "application/json",
                "User-Agent": f"shadojus-transit-radar-python/{__version__}",
            },
            method="GET",
        )
        with urlopen(req, timeout=self.timeout) as resp:
            raw = resp.read(MAX_RESPONSE_BYTES + 1)
        if len(raw) > MAX_RESPONSE_BYTES:
            raise ValueError("Server response too large")
        return json.loads(raw.decode("utf-8"))

    def stops_near(
        self,
        lat: float,
        lng: float,
        radius_km: float = 10.0,
        mode: Optional[str] = None,
        country: Optional[str] = None,
        limit: int = 25,
    ) -> List[Dict[str, Any]]:
        params: Dict[str, Any] = {
            "lat": lat,
            "lng": lng,
            "radiusKm": radius_km,
            "mode": mode,
            "country": country,
            "limit": limit,
        }
        payload = self._get_json("/v1/stops/near", params)
        return list(payload.get("stops", []))

    def search_stops(
        self,
        query: str,
        country: Optional[str] = None,
        limit: int = 25,
        mode: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        params: Dict[str, Any] = {
            "q": query,
            "country": country,
            "mode": mode,
            "limit": limit,
        }
        payload = self._get_json("/v1/stops", params)
        return list(payload.get("stops", []))

    def departures(
        self,
        stop_id: str,
        limit: int = 15,
        at: Optional[Union[str, datetime]] = None,
        live: Optional[bool] = None,
    ) -> List[Dict[str, Any]]:
        """Departure rows only. Use departure_board() to also learn the source and any live fallback."""
        return list(self.departure_board(stop_id, limit=limit, at=at, live=live).get("departures", []))

    def departure_board(
        self,
        stop_id: str,
        limit: int = 15,
        at: Optional[Union[str, datetime]] = None,
        live: Optional[bool] = None,
    ) -> Dict[str, Any]:
        """The server's full answer: stop, source, isLive, fallbackReason and the departures."""
        at_str: Optional[str] = None
        if isinstance(at, datetime):
            at_str = _parse_at(at).strftime("%Y-%m-%dT%H:%M:%SZ")
        elif at is not None:
            at_str = str(at)

        live_str: Optional[str] = None
        if live is not None:
            live_str = "true" if live else "false"

        params: Dict[str, Any] = {
            "limit": limit,
            "at": at_str,
            "live": live_str,
        }
        encoded_id = quote(stop_id, safe="")
        return self._get_json(f"/v1/stops/{encoded_id}/departures", params)

    def list_feeds(
        self,
        country: Optional[str] = None,
        realtime_only: bool = False,
        format: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        params: Dict[str, Any] = {
            "country": country,
            "realtimeOnly": "true" if realtime_only else None,
            "format": format,
        }
        payload = self._get_json("/v1/feeds", params)
        return list(payload.get("feeds", []))

    def sources(self) -> List[Dict[str, Any]]:
        payload = self._get_json("/v1/sources")
        return list(payload.get("sources", []))

    def world_feeds(
        self,
        query: str = "",
        country: Optional[str] = None,
        realtime_only: bool = False,
        limit: int = 100,
    ) -> List[Dict[str, Any]]:
        """Search the server's Mobility Database catalog of GTFS and GTFS-RT feeds."""
        params: Dict[str, Any] = {
            "q": query or None,
            "country": country,
            "realtimeOnly": "true" if realtime_only else None,
            "limit": limit,
        }
        return list(self._get_json("/v1/world/feeds", params).get("feeds", []))

    def world_feed_countries(self) -> List[Dict[str, Any]]:
        """Countries of the world feed catalog with their feed counts."""
        return list(self._get_json("/v1/world/feeds/countries").get("countries", []))

    def world_stations(
        self,
        query: str,
        country: Optional[str] = None,
        limit: int = 25,
    ) -> List[Dict[str, Any]]:
        """Search the server's station gazetteer by name, city, UIC or Amtrak code."""
        params: Dict[str, Any] = {"q": query, "country": country, "limit": limit}
        return list(self._get_json("/v1/world/stations", params).get("stations", []))

    def world_stations_near(
        self,
        lat: float,
        lng: float,
        radius_km: float = 50.0,
        country: Optional[str] = None,
        limit: int = 25,
    ) -> List[Dict[str, Any]]:
        """Gazetteer stations within radius_km of (lat, lng), nearest first."""
        params: Dict[str, Any] = {"lat": lat, "lng": lng, "radiusKm": radius_km, "country": country, "limit": limit}
        return list(self._get_json("/v1/world/stations/near", params).get("stations", []))
