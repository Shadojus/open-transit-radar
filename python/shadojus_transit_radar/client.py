"""Offline transit queries and REST client for Open Transit Radar."""

from datetime import datetime, timedelta, timezone
import json
import math
import os
from typing import Any, Dict, List, Optional, Tuple, Union
import unicodedata
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import Request, urlopen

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
    if not tz_name or ZoneInfo is None:
        return timezone.utc
    try:
        return ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, KeyError, ValueError):
        return timezone.utc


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
    data = seed if seed is not None else load_seed()
    mode_norm = mode.lower().strip() if mode else None
    country_norm = country.upper().strip() if country else None

    matches: List[Tuple[float, str, Dict[str, Any]]] = []
    for stop in data.get("stops", []):
        if country_norm and str(stop.get("country", "")).upper() != country_norm:
            continue
        if mode_norm:
            modes = [str(m).lower() for m in stop.get("modes", [])]
            if mode_norm not in modes:
                continue
        dist = haversine_km(lat, lng, float(stop["lat"]), float(stop["lng"]))
        if dist <= radius_km:
            item = dict(stop)
            item["distanceKm"] = round(dist, 3)
            matches.append((dist, str(stop.get("id", "")), item))

    matches.sort(key=lambda entry: (entry[0], entry[1]))
    results = [entry[2] for entry in matches]
    if limit is not None:
        return results[: max(0, int(limit))]
    return results


def search_stops(
    query: str,
    country: Optional[str] = None,
    limit: int = 25,
    seed: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Case- and diacritic-insensitive search across stop name, city, and id."""
    data = seed if seed is not None else load_seed()
    query = (query or "")[:_MAX_QUERY_CHARS]
    q_norm = _normalize_text(query)
    country_norm = country.upper().strip() if country else None

    ranked: List[Tuple[int, str, str, Dict[str, Any]]] = []
    for stop in data.get("stops", []):
        if country_norm and str(stop.get("country", "")).upper() != country_norm:
            continue
        name_norm = _normalize_text(str(stop.get("name", "")))
        city_norm = _normalize_text(str(stop.get("city", "")))
        id_norm = _normalize_text(str(stop.get("id", "")))

        if not q_norm:
            ranked.append((0, name_norm, id_norm, dict(stop)))
            continue

        if (
            name_norm.startswith(q_norm)
            or city_norm.startswith(q_norm)
            or id_norm.startswith(q_norm)
        ):
            ranked.append((0, name_norm, id_norm, dict(stop)))
        elif q_norm in name_norm or q_norm in city_norm or q_norm in id_norm:
            ranked.append((1, name_norm, id_norm, dict(stop)))
        elif _matches_words(f"{stop.get('name', '')} {stop.get('city', '')}", query):
            ranked.append((2, name_norm, id_norm, dict(stop)))

    ranked.sort(key=lambda entry: (entry[0], entry[1], entry[2]))
    results = [entry[3] for entry in ranked]
    if limit is not None:
        return results[: max(0, int(limit))]
    return results


def list_feeds(
    country: Optional[str] = None,
    realtime_only: bool = False,
    seed: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """List transit feeds from the seed, optionally filtered by country and realtime."""
    data = seed if seed is not None else load_seed()
    country_norm = country.upper().strip() if country else None

    results: List[Dict[str, Any]] = []
    for feed in data.get("feeds", []):
        if country_norm and str(feed.get("country", "")).upper() != country_norm:
            continue
        if realtime_only and not bool(feed.get("realtime", False)):
            continue
        results.append(dict(feed))
    return results


def departures(
    stop_id: str,
    at: Optional[Union[str, datetime]] = None,
    limit: int = 15,
    seed: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Compute upcoming scheduled departures for stop_id across today and tomorrow."""
    data = seed if seed is not None else load_seed()
    stop_map = {str(s["id"]): s for s in data.get("stops", [])}
    stop = stop_map.get(stop_id)
    if stop is None:
        return []

    tz = _resolve_tz(stop.get("tz"))
    at_utc = _parse_at(at)
    at_local = at_utc.astimezone(tz)
    base_date = at_local.date()

    results: List[Dict[str, Any]] = []
    for line in data.get("lines", []):
        stop_entry = None
        for entry in line.get("stops", []):
            if entry.get("id") == stop_id:
                stop_entry = entry
                break
        if stop_entry is None:
            continue

        days = set(int(d) for d in line.get("days", []))
        first_min = _parse_hhmm(str(line["first"]))
        last_min = _parse_hhmm(str(line["last"]))
        headway = int(line["headwayMin"])
        if headway <= 0:
            continue
        offset_min = int(stop_entry.get("offsetMin", 0))

        for day_offset in (0, 1):
            local_date = base_date + timedelta(days=day_offset)
            if local_date.isoweekday() not in days:
                continue

            origin_min = first_min
            while origin_min <= last_min:
                dep_min = origin_min + offset_min
                extra_days, rem_min = divmod(dep_min, 1440)
                dep_date = local_date + timedelta(days=extra_days)
                dep_local = datetime(
                    dep_date.year,
                    dep_date.month,
                    dep_date.day,
                    rem_min // 60,
                    rem_min % 60,
                    tzinfo=tz,
                )
                dep_utc = dep_local.astimezone(timezone.utc)
                if dep_utc >= at_utc:
                    results.append(
                        {
                            "stopId": stop_id,
                            "lineId": line["id"],
                            "line": line["short"],
                            "mode": line["mode"],
                            "headsign": line["headsign"],
                            "scheduled": dep_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                            "scheduledLocal": dep_local.strftime("%H:%M"),
                            "source": "schedule",
                            "realtime": False,
                        }
                    )
                origin_min += headway

    results.sort(key=lambda item: (item["scheduled"], item["lineId"]))
    if limit is not None:
        return results[: max(0, int(limit))]
    return results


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
                "User-Agent": "shadojus-transit-radar-python/1.0.0",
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
    ) -> List[Dict[str, Any]]:
        params: Dict[str, Any] = {
            "q": query,
            "country": country,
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
        payload = self._get_json(f"/v1/stops/{encoded_id}/departures", params)
        return list(payload.get("departures", []))

    def list_feeds(
        self,
        country: Optional[str] = None,
        realtime_only: bool = False,
    ) -> List[Dict[str, Any]]:
        params: Dict[str, Any] = {
            "country": country,
            "realtimeOnly": "true" if realtime_only else None,
        }
        payload = self._get_json("/v1/feeds", params)
        return list(payload.get("feeds", []))

    def sources(self) -> List[Dict[str, Any]]:
        payload = self._get_json("/v1/sources")
        return list(payload.get("sources", []))
