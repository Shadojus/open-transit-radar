/**
 * @shadojus/open-transit-radar
 * Zero-dependency Worldwide Public Transit (GTFS Stops, Schedules, Feed Directory & Departures).
 */
import fs from "node:fs";
import zlib from "node:zlib";
import {
  parseDelimited,
  gtfsRouteTypeToMode,
  parseGtfsTimeSeconds,
  importGtfsDirectory,
  querySqliteDepartures,
} from "./gtfs.mjs";
import {
  ALLOWED_LIVE_HOSTS,
  isAllowedLiveUrl,
  assertAllowedLiveUrl,
  fetchEnturDepartures,
  fetchSwissStationboard,
} from "./live.mjs";

const EARTH_RADIUS_KM = 6371.0088;

const SEED_URL = new URL("../data/seed.json", import.meta.url);
const SOURCES_URL = new URL("../data/SOURCES.json", import.meta.url);

let _seedCache = null;
let _sourcesCache = null;
let _stopById = null;
let _linesByStopId = null;

export function loadSeed() {
  if (!_seedCache) {
    _seedCache = JSON.parse(fs.readFileSync(SEED_URL, "utf8"));
    _stopById = new Map();
    for (const stop of _seedCache.stops) {
      _stopById.set(stop.id, stop);
      if (stop.uic) _stopById.set(String(stop.uic), stop);
      if (stop.entur) _stopById.set(String(stop.entur), stop);
    }
    _linesByStopId = new Map();
    for (const line of _seedCache.lines) {
      for (const entry of line.stops) {
        let list = _linesByStopId.get(entry.id);
        if (!list) {
          list = [];
          _linesByStopId.set(entry.id, list);
        }
        list.push({ line, offsetMin: entry.offsetMin });
      }
    }
  }
  return _seedCache;
}

export function listSources() {
  if (!_sourcesCache) {
    _sourcesCache = JSON.parse(fs.readFileSync(SOURCES_URL, "utf8"));
  }
  return _sourcesCache;
}

/**
 * Great-circle Haversine distance in kilometers (R = 6371.0088 km).
 * @param {number} lat1
 * @param {number} lng1
 * @param {number} lat2
 * @param {number} lng2
 * @returns {number}
 */
export function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Longer search text matches no stop but costs time on every row
const MAX_QUERY_CHARS = 100;

function clampQuery(query) {
  return String(query ?? "").slice(0, MAX_QUERY_CHARS);
}

function normalizeText(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

// Search text: no accents or punctuation, "Hauptbahnhof" equals "Hbf"
function searchText(value) {
  return String(value || "").normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLowerCase()
    .replace(/ß/g, "ss").replace(/ø/g, "o").replace(/æ/g, "ae").replace(/ł/g, "l").replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/hauptbahnhof/g, "hbf").trim();
}

// Spelled-out umlauts: "Köln" -> "Koeln"
function expandUmlauts(value) {
  return String(value || "").normalize("NFC")
    .replace(/[äæÄÆ]/g, "ae").replace(/[öøÖØ]/g, "oe").replace(/[üÜ]/g, "ue").replace(/[åÅ]/g, "aa");
}

const CITY_ALIASES = {
  munich: "munchen", cologne: "koln", nuremberg: "nurnberg", vienna: "wien", geneva: "geneve", genf: "geneve",
  rome: "roma", rom: "roma", milan: "milano", mailand: "milano", venice: "venezia", venedig: "venezia",
  florence: "firenze", florenz: "firenze", naples: "napoli", neapel: "napoli", turin: "torino",
  prague: "praha", prag: "praha", warsaw: "warszawa", warschau: "warszawa", brussels: "bruxelles", brussel: "bruxelles",
  antwerp: "antwerpen", copenhagen: "kobenhavn", kopenhagen: "kobenhavn", gothenburg: "goteborg",
  lisbon: "lisboa", lissabon: "lisboa", seville: "sevilla", cracow: "krakow", krakau: "krakow"
};

/** True when every word of the query starts a word of the text, whatever the spelling variant. */
function matchesWords(text, query) {
  const tokens = searchText(query).split(" ").filter(Boolean);
  if (!tokens.length) return false;
  const words = `${searchText(text)} ${searchText(expandUmlauts(text))}`.split(" ");
  return tokens.every((t) => words.some((w) => w.startsWith(t) || (Object.hasOwn(CITY_ALIASES, t) && w.startsWith(CITY_ALIASES[t]))));
}

function clampLimit(limit, fallback = 25, max = 200) {
  const n = Number(limit);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.floor(n));
}

/**
 * Returns a single stop by ID (or UIC / Entur StopPlace ID), or `null` if unknown.
 * @param {string} stopId
 */
export function getStop(stopId) {
  if (!stopId) return null;
  loadSeed();
  return _stopById.get(String(stopId).trim()) ?? null;
}

/**
 * Finds major transit stops within `radiusKm` of `(lat, lng)`, sorted ascending by distance.
 * @param {number} lat
 * @param {number} lng
 * @param {{ radiusKm?: number, mode?: string, country?: string, limit?: number }} [options]
 */
export function stopsNear(lat, lng, { radiusKm = 10, mode, country, limit = 25 } = {}) {
  if (lat === null || lat === undefined || typeof lat === "boolean" || String(lat).trim() === "") {
    throw new RangeError("lat must be a finite number between -90 and 90");
  }
  if (lng === null || lng === undefined || typeof lng === "boolean" || String(lng).trim() === "") {
    throw new RangeError("lng must be a finite number between -180 and 180");
  }
  const latNum = Number(lat);
  const lngNum = Number(lng);
  const radNum = Number(radiusKm);
  if (!Number.isFinite(latNum) || latNum < -90 || latNum > 90) {
    throw new RangeError("lat must be a finite number between -90 and 90");
  }
  if (!Number.isFinite(lngNum) || lngNum < -180 || lngNum > 180) {
    throw new RangeError("lng must be a finite number between -180 and 180");
  }
  if (!Number.isFinite(radNum) || radNum < 0) {
    throw new RangeError("radiusKm must be a non-negative finite number");
  }

  const modeNorm = mode ? String(mode).toLowerCase().trim() : null;
  const countryNorm = country ? String(country).toUpperCase().trim() : null;
  const maxItems = clampLimit(limit, 25);

  const { stops } = loadSeed();
  const matches = [];
  for (const stop of stops) {
    if (countryNorm && stop.country !== countryNorm) continue;
    if (modeNorm && !stop.modes.includes(modeNorm)) continue;
    const dist = haversineKm(latNum, lngNum, stop.lat, stop.lng);
    if (dist <= radNum) {
      matches.push({
        ...stop,
        distanceKm: Math.round(dist * 1000) / 1000,
      });
    }
  }
  matches.sort((a, b) => a.distanceKm - b.distanceKm || a.id.localeCompare(b.id));
  return matches.slice(0, maxItems);
}

/**
 * Diacritic- and case-insensitive stop search across name, city, ID, UIC, and Entur ID.
 * Also accepts spelled-out umlauts ("Koeln"), common English city names and loose word order.
 * Prefix matches rank ahead of substring matches.
 * @param {string} query
 * @param {{ country?: string, mode?: string, limit?: number }} [options]
 */
export function searchStops(query = "", { country, mode, limit = 25 } = {}) {
  query = clampQuery(query);
  const q = normalizeText(query);
  const countryNorm = country ? String(country).toUpperCase().trim() : null;
  const modeNorm = mode ? String(mode).toLowerCase().trim() : null;
  const maxItems = clampLimit(limit, 25);

  const { stops } = loadSeed();
  const scored = [];
  for (const stop of stops) {
    if (countryNorm && stop.country !== countryNorm) continue;
    if (modeNorm && !stop.modes.includes(modeNorm)) continue;

    if (!q) {
      scored.push({ rank: 3, stop });
      continue;
    }
    const name = normalizeText(stop.name);
    const city = normalizeText(stop.city);
    const id = normalizeText(stop.id);
    const uic = stop.uic ? normalizeText(stop.uic) : "";
    const entur = stop.entur ? normalizeText(stop.entur) : "";

    let rank = -1;
    if (id === q || name === q || uic === q || entur === q) {
      rank = 0;
    } else if (name.startsWith(q) || id.startsWith(q)) {
      rank = 1;
    } else if (city === q || city.startsWith(q)) {
      rank = 2;
    } else if (name.includes(q) || city.includes(q) || id.includes(q) || uic.includes(q) || entur.includes(q)) {
      rank = 3;
    } else if (matchesWords(`${stop.name} ${stop.city}`, query)) {
      rank = 4;
    }
    if (rank >= 0) {
      scored.push({ rank, stop });
    }
  }

  scored.sort((a, b) => a.rank - b.rank || a.stop.name.localeCompare(b.stop.name));
  return scored.slice(0, maxItems).map((x) => ({ ...x.stop }));
}

/**
 * Filters the curated directory of official open GTFS / GTFS-RT / API transit feeds.
 * @param {{ country?: string, realtimeOnly?: boolean, format?: string }} [options]
 */
export function listFeeds({ country, realtimeOnly = false, format } = {}) {
  const countryNorm = country ? String(country).toUpperCase().trim() : null;
  const formatNorm = format ? String(format).toUpperCase().trim() : null;
  const { feeds } = loadSeed();

  return feeds
    .filter((feed) => {
      if (countryNorm && feed.country !== countryNorm) return false;
      if (realtimeOnly && !feed.realtime) return false;
      if (formatNorm && feed.format.toUpperCase() !== formatNorm) return false;
      return true;
    })
    .map((f) => ({ ...f }));
}

// --- Timezone-aware offline departure scheduler ---

const _dtfCache = new Map();

function getFormatter(tz) {
  let fmt = _dtfCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    _dtfCache.set(tz, fmt);
  }
  return fmt;
}

function getLocalParts(ms, tz) {
  const parts = getFormatter(tz).formatToParts(new Date(ms));
  const map = Object.create(null);
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = Number.parseInt(p.value, 10);
  }
  // Treat hour 24 edge case safely
  const hour = map.hour === 24 ? 0 : map.hour;
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour,
    minute: map.minute,
    second: map.second,
  };
}

function localDateTimeToUtcMs(year, month, day, totalMinutes, tz) {
  const guess = Date.UTC(year, month - 1, day, 0, totalMinutes, 0, 0);
  const p1 = getLocalParts(guess, tz);
  const asUtc1 = Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, p1.second);
  let utcMs = guess - (asUtc1 - guess);
  const p2 = getLocalParts(utcMs, tz);
  const asUtc2 = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, p2.second);
  utcMs = guess - (asUtc2 - utcMs);
  return utcMs;
}

function parseHmMinutes(hm) {
  const [h, m] = String(hm).split(":").map((x) => Number.parseInt(x, 10));
  return h * 60 + m;
}

function formatHm(totalMinutes) {
  const wrapped = ((totalMinutes % 1440) + 1440) % 1440;
  const h = String(Math.floor(wrapped / 60)).padStart(2, "0");
  const m = String(wrapped % 60).padStart(2, "0");
  return `${h}:${m}`;
}

function addDaysToYmd(year, month, day, deltaDays) {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const dow = d.getUTCDay(); // 0=Sun..6=Sat
  const isoWeekday = dow === 0 ? 7 : dow; // 1=Mon..7=Sun
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    isoWeekday,
  };
}

/**
 * Synchronously computes deterministic scheduled departures for a seed stop.
 * @param {string} stopId
 * @param {{ at?: Date|string|number, limit?: number }} [options]
 */
export function scheduledDepartures(stopId, { at = new Date(), limit = 15 } = {}) {
  const stop = getStop(stopId);
  if (!stop) return [];

  const refDate = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(refDate.getTime())) {
    throw new RangeError("Invalid 'at' timestamp");
  }
  const refMs = refDate.getTime();
  const maxItems = clampLimit(limit, 15, 100);
  const tz = stop.tz || "UTC";

  const bindings = _linesByStopId.get(stop.id) || [];
  if (bindings.length === 0) return [];

  const localNow = getLocalParts(refMs, tz);
  const results = [];

  for (const dayDelta of [-1, 0, 1, 2]) {
    const calDay = addDaysToYmd(localNow.year, localNow.month, localNow.day, dayDelta);
    for (const { line, offsetMin } of bindings) {
      if (!line.days.includes(calDay.isoWeekday)) continue;
      const firstMin = parseHmMinutes(line.first);
      let lastMin = parseHmMinutes(line.last);
      if (lastMin < firstMin) lastMin += 1440;
      const headway = Math.max(1, Number(line.headwayMin) || 60);

      for (let origMin = firstMin; origMin <= lastMin; origMin += headway) {
        const stopMin = origMin + offsetMin;
        const depMs = localDateTimeToUtcMs(calDay.year, calDay.month, calDay.day, stopMin, tz);
        if (depMs < refMs) continue;
        results.push({
          stopId: stop.id,
          lineId: line.id,
          line: line.short,
          mode: line.mode,
          agency: line.agency,
          headsign: line.headsign,
          scheduled: new Date(depMs).toISOString(),
          scheduledLocal: formatHm(stopMin),
          platform: null,
          source: "schedule",
          realtime: false,
          _ms: depMs,
        });
      }
    }
  }

  results.sort((a, b) => a._ms - b._ms || a.line.localeCompare(b.line) || a.lineId.localeCompare(b.lineId));
  return results.slice(0, maxItems).map(({ _ms, ...rest }) => rest);
}

/**
 * Returns upcoming departures for a stop (from live api.entur.io / transport.opendata.ch if `live: true`,
 * an imported GTFS SQLite database if `sqlitePath` is provided, or offline seed schedules).
 *
 * @param {string} stopId
 * @param {{ at?: Date|string|number, limit?: number, live?: boolean, fetchImpl?: typeof fetch, sqlitePath?: string, timeoutMs?: number }} [options]
 */
export async function departures(
  stopId,
  { at = new Date(), limit = 15, live = false, fetchImpl, sqlitePath, timeoutMs = 15000 } = {}
) {
  const refDate = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(refDate.getTime())) {
    throw new RangeError("Invalid 'at' timestamp");
  }
  const atIso = refDate.toISOString();
  const maxItems = clampLimit(limit, 15, 100);

  if (sqlitePath) {
    const res = querySqliteDepartures(sqlitePath, stopId, { at: refDate, limit: maxItems });
    return {
      stopId,
      stop: res.stop,
      at: atIso,
      source: "gtfs-sqlite",
      realtime: false,
      isLive: false,
      fallback: false,
      fallbackReason: null,
      count: res.departures.length,
      departures: res.departures,
    };
  }

  const stop = getStop(stopId);
  if (!stop) {
    return {
      stopId,
      stop: null,
      at: atIso,
      source: "none",
      realtime: false,
      isLive: false,
      fallback: false,
      fallbackReason: null,
      count: 0,
      departures: [],
    };
  }

  let liveError = null;
  let noLiveAdapter = false;
  if (live) {
    if (!stop.entur && !stop.uic) {
      noLiveAdapter = true;
    } else {
      try {
        if (stop.entur) {
          const liveRows = await fetchEnturDepartures(stop.entur, {
            stopId: stop.id,
            limit: maxItems,
            fetchImpl: fetchImpl ?? globalThis.fetch,
            timeoutMs,
          });
          return {
            stopId: stop.id,
            stop,
            at: atIso,
            source: "entur-graphql",
            realtime: liveRows.some((r) => r.realtime),
            isLive: true,
            fallback: false,
            fallbackReason: null,
            count: liveRows.length,
            departures: liveRows,
          };
        }
        if (stop.uic) {
          const liveRows = await fetchSwissStationboard(stop.uic, {
            stopId: stop.id,
            limit: maxItems,
            fetchImpl: fetchImpl ?? globalThis.fetch,
            timeoutMs,
          });
          return {
            stopId: stop.id,
            stop,
            at: atIso,
            source: "opentransportdata-ch",
            realtime: liveRows.some((r) => r.realtime),
            isLive: true,
            fallback: false,
            fallbackReason: null,
            count: liveRows.length,
            departures: liveRows,
          };
        }
      } catch (err) {
        liveError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  const sched = scheduledDepartures(stop.id, { at: refDate, limit: maxItems });
  const isFallback = Boolean(live && (liveError || noLiveAdapter));
  const fallbackReason = !isFallback
    ? null
    : liveError || `No live adapter for ${stop.country || "stop"} (${stop.id}); returning offline schedule`;
  const envelope = {
    stopId: stop.id,
    stop,
    at: atIso,
    source: "schedule",
    realtime: false,
    isLive: false,
    fallback: isFallback,
    fallbackReason,
    count: sched.length,
    departures: sched,
  };
  if (isFallback) {
    envelope.liveFallback = true;
    if (liveError) envelope.liveError = liveError;
  }
  return envelope;
}

export {
  parseDelimited,
  gtfsRouteTypeToMode,
  parseGtfsTimeSeconds,
  importGtfsDirectory,
  querySqliteDepartures,
  ALLOWED_LIVE_HOSTS,
  isAllowedLiveUrl,
  assertAllowedLiveUrl,
  fetchEnturDepartures,
  fetchSwissStationboard,
};

// ---------- Worldwide Mobility Database GTFS (2,844+ feeds / 82 countries) & World Stations (2,101+ / 41 countries) ----------
const WORLD_FEEDS_URL = new URL("../data/gtfs-feeds-world.json.gz", import.meta.url);
const WORLD_STATIONS_URL = new URL("../data/stations-world.json.gz", import.meta.url);

let _worldFeedsCache = null;
let _worldStationsCache = null;

export function loadWorldFeeds() {
  if (!_worldFeedsCache) {
    _worldFeedsCache = fs.existsSync(WORLD_FEEDS_URL)
      ? JSON.parse(zlib.gunzipSync(fs.readFileSync(WORLD_FEEDS_URL)).toString("utf8"))
      : { totalFeeds: 0, totalCountries: 0, countryCounts: {}, feeds: [] };
  }
  return _worldFeedsCache;
}

export function listWorldFeedCountries() {
  const wf = loadWorldFeeds();
  return Object.entries(wf.countryCounts || {})
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
}

export function listWorldFeeds({ q = "", country = "", realtimeOnly = false, limit = 100 } = {}) {
  const wf = loadWorldFeeds();
  const qn = normalizeText(clampQuery(q));
  const cc = country ? String(country).toUpperCase().trim() : "";
  const max = clampLimit(limit, 100, 500);
  const out = [];
  for (const f of wf.feeds || []) {
    if (cc && cc !== "ALL" && f.c !== cc) continue;
    if (realtimeOnly && !f.rt) continue;
    if (qn && !normalizeText(`${f.n} ${f.p || ""} ${f.c || ""} ${f.r || ""} ${f.m || ""} ${f.id}`).includes(qn)) continue;
    out.push({
      id: f.id,
      name: f.n,
      provider: f.p || "",
      country: f.c || "INT",
      region: f.r || "",
      city: f.m || "",
      format: f.f || "GTFS",
      realtime: Boolean(f.rt),
      url: f.u || "",
      bbox: f.b || null,
    });
    if (out.length >= max) break;
  }
  return out;
}

export function loadWorldStations() {
  if (!_worldStationsCache) {
    _worldStationsCache = fs.existsSync(WORLD_STATIONS_URL)
      ? JSON.parse(zlib.gunzipSync(fs.readFileSync(WORLD_STATIONS_URL)).toString("utf8"))
      : { totalStations: 0, totalCountries: 0, stations: [] };
  }
  return _worldStationsCache;
}

export function searchWorldStations(query = "", { country = "", limit = 25 } = {}) {
  const ws = loadWorldStations();
  query = clampQuery(query);
  const qn = normalizeText(query);
  const cc = country ? String(country).toUpperCase().trim() : "";
  const max = clampLimit(limit, 25, 200);
  const out = [];
  for (const s of ws.stations || []) {
    if (cc && cc !== "ALL" && s.c !== cc) continue;
    if (
      qn &&
      !normalizeText(`${s.n} ${s.city || ""} ${s.id} ${s.uic || ""} ${s.amtrak || ""}`).includes(qn) &&
      !matchesWords(`${s.n} ${s.city || ""}`, query)
    ) continue;
    out.push({ id: s.id, name: s.n, city: s.city || "", country: s.c, lat: s.lat, lng: s.lon, tz: s.tz, modes: s.m || ["rail"], uic: s.uic, amtrak: s.amtrak });
    if (out.length >= max) break;
  }
  return out;
}

export function worldStationsNear(lat, lng, { radiusKm = 50, country = "", limit = 25 } = {}) {
  const ws = loadWorldStations();
  const cc = country ? String(country).toUpperCase().trim() : "";
  const max = clampLimit(limit, 25, 200);
  const hits = [];
  for (const s of ws.stations || []) {
    if (cc && cc !== "ALL" && s.c !== cc) continue;
    const d = haversineKm(Number(lat), Number(lng), s.lat, s.lon);
    if (d <= radiusKm) {
      hits.push({ id: s.id, name: s.n, city: s.city || "", country: s.c, lat: s.lat, lng: s.lon, tz: s.tz, modes: s.m || ["rail"], distanceKm: Math.round(d * 10) / 10 });
    }
  }
  hits.sort((a, b) => a.distanceKm - b.distanceKm || a.name.localeCompare(b.name));
  return hits.slice(0, max);
}
