/**
 * Zero-dependency HTTP REST server for @shadojus/open-transit-radar.
 * Provides OpenAPI 3.1.0, SHA-256 ETag 304, CORS, and IPv6 /64 rate limiting.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  VERSION,
  loadSeed,
  listSources,
  stopsNear,
  searchStops,
  departures,
  listFeeds,
  loadWorldFeeds,
  loadWorldStations,
  listWorldFeeds,
  listWorldFeedCountries,
  searchWorldStations,
  worldStationsNear,
} from "./index.mjs";
import { readBoundedJson } from "./live.mjs";

/**
 * Expands an IPv6 string to 8 4-hex-digit groups and collapses it to its /64 subnet key.
 * Strips IPv4-mapped IPv6 prefixes (`::ffff:1.2.3.4` -> `1.2.3.4`).
 * @param {string} rawIp
 * @returns {string}
 */
export function normalizeClientKey(rawIp) {
  if (!rawIp) return "unknown";
  let ip = String(rawIp).trim().replace(/^\[|\]$/g, "");
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);

  if (ip.toLowerCase().startsWith("::ffff:")) {
    const v4 = ip.slice(7);
    if (net.isIPv4(v4)) return v4;
  }
  if (net.isIPv4(ip)) return ip;
  if (!net.isIPv6(ip)) return ip;

  // Handle embedded IPv4 in IPv6 if present
  const lastColon = ip.lastIndexOf(":");
  if (ip.includes(".")) {
    const v4Part = ip.slice(lastColon + 1);
    if (net.isIPv4(v4Part)) {
      const octets = v4Part.split(".").map((n) => Number.parseInt(n, 10));
      const h1 = ((octets[0] << 8) | octets[1]).toString(16);
      const h2 = ((octets[2] << 8) | octets[3]).toString(16);
      ip = `${ip.slice(0, lastColon)}:${h1}:${h2}`;
    }
  }

  const sides = ip.split("::");
  let groups;
  if (sides.length === 2) {
    const left = sides[0] ? sides[0].split(":") : [];
    const right = sides[1] ? sides[1].split(":") : [];
    const fill = Math.max(0, 8 - (left.length + right.length));
    groups = [...left, ...Array(fill).fill("0"), ...right];
  } else {
    groups = ip.split(":");
  }
  const padded = groups.slice(0, 8).map((g) => g.padStart(4, "0").toLowerCase());
  return `${padded.slice(0, 4).join(":")}::/64`;
}

export class RateLimiter {
  /**
   * @param {{ max?: number, windowMs?: number, maxBuckets?: number }} [options]
   */
  constructor({ max = 120, windowMs = 60_000, maxBuckets = 10_000 } = {}) {
    this.max = max;
    this.windowMs = windowMs;
    this.maxBuckets = maxBuckets;
    this.buckets = new Map();
  }

  /**
   * @param {string} rawIp
   * @param {number} [now]
   */
  check(rawIp, now = Date.now()) {
    const key = normalizeClientKey(rawIp);
    let bucket = this.buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      if (this.buckets.size >= this.maxBuckets) {
        for (const [k, b] of this.buckets) {
          if (now >= b.resetAt) this.buckets.delete(k);
        }
        if (this.buckets.size >= this.maxBuckets) {
          const oldestKey = this.buckets.keys().next().value;
          if (oldestKey !== undefined) this.buckets.delete(oldestKey);
        }
      }
      bucket = { count: 0, resetAt: now + this.windowMs };
      this.buckets.set(key, bucket);
    }

    bucket.count += 1;
    const allowed = bucket.count <= this.max;
    const remaining = Math.max(0, this.max - bucket.count);
    const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    return { key, allowed, limit: this.max, remaining, resetAt: bucket.resetAt, retryAfterSec };
  }
}

export function buildOpenApiSpec(baseUrl = "http://127.0.0.1:8787") {
  return {
    openapi: "3.1.0",
    info: {
      title: "@shadojus/open-transit-radar API",
      version: VERSION,
      license: { name: "MIT", identifier: "MIT" },
      description:
        "Zero-dependency Worldwide Public Transit API: global rail/metro hubs, curated GTFS/GTFS-RT feed catalog, and offline/live departures.",
    },
    servers: [{ url: baseUrl }],
    paths: {
      "/health": {
        get: {
          summary: "Service health and dataset summary",
          responses: { "200": { description: "Healthy service metadata" } },
        },
      },
      "/openapi.json": {
        get: {
          summary: "OpenAPI 3.1.0 specification",
          responses: { "200": { description: "OpenAPI JSON document" } },
        },
      },
      "/v1/stops": {
        get: {
          summary: "Search transit stops by name, city, ID, UIC, or Entur ID",
          parameters: [
            { name: "q", in: "query", schema: { type: "string" } },
            { name: "country", in: "query", schema: { type: "string" } },
            { name: "mode", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 25 } },
          ],
          responses: { "200": { description: "Matching transit stops" } },
        },
      },
      "/v1/stops/near": {
        get: {
          summary: "Find transit stops near a WGS84 coordinate",
          parameters: [
            { name: "lat", in: "query", required: true, schema: { type: "number" } },
            { name: "lng", in: "query", required: true, schema: { type: "number" } },
            { name: "radiusKm", in: "query", schema: { type: "number", default: 10 } },
            { name: "mode", in: "query", schema: { type: "string" } },
            { name: "country", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 25 } },
          ],
          responses: {
            "200": { description: "Nearby stops sorted by distanceKm" },
            "400": { description: "Invalid coordinates or parameters" },
          },
        },
      },
      "/v1/stops/{id}/departures": {
        get: {
          summary: "Upcoming departures for a stop (offline schedule or live api.entur.io / transport.opendata.ch)",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "at", in: "query", schema: { type: "string", format: "date-time" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 15 } },
            { name: "live", in: "query", schema: { type: "boolean", default: false } },
          ],
          responses: {
            "200": { description: "Departure board envelope" },
            "404": { description: "Unknown stop ID" },
          },
        },
      },
      "/v1/feeds": {
        get: {
          summary: "Curated official open GTFS & GTFS-RT feed catalog",
          parameters: [
            { name: "country", in: "query", schema: { type: "string" } },
            { name: "realtimeOnly", in: "query", schema: { type: "boolean", default: false } },
            { name: "format", in: "query", schema: { type: "string" } },
          ],
          responses: { "200": { description: "Filtered transit feed directory" } },
        },
      },
      "/v1/sources": {
        get: {
          summary: "Upstream open transit data sources and licensing metadata",
          responses: { "200": { description: "Sources and attribution metadata" } },
        },
      },
      "/v1/world/feeds": {
        get: {
          summary: "Search the bundled Mobility Database catalog of GTFS and GTFS-RT feeds",
          parameters: [
            { name: "q", in: "query", schema: { type: "string" } },
            { name: "country", in: "query", schema: { type: "string" } },
            { name: "realtimeOnly", in: "query", schema: { type: "boolean", default: false } },
            { name: "limit", in: "query", schema: { type: "integer", default: 100, maximum: 500 } },
          ],
          responses: { "200": { description: "Matching feeds" } },
        },
      },
      "/v1/world/feeds/countries": {
        get: {
          summary: "Countries of the world feed catalog with feed counts",
          responses: { "200": { description: "Country codes and counts, largest first" } },
        },
      },
      "/v1/world/stations": {
        get: {
          summary: "Search the station gazetteer by name, city, ID, UIC or Amtrak code",
          parameters: [
            { name: "q", in: "query", schema: { type: "string" } },
            { name: "country", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 25, maximum: 200 } },
          ],
          responses: { "200": { description: "Matching stations" } },
        },
      },
      "/v1/world/stations/near": {
        get: {
          summary: "Find gazetteer stations near a WGS84 coordinate",
          parameters: [
            { name: "lat", in: "query", required: true, schema: { type: "number" } },
            { name: "lng", in: "query", required: true, schema: { type: "number" } },
            { name: "radiusKm", in: "query", schema: { type: "number", default: 50 } },
            { name: "country", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 25, maximum: 200 } },
          ],
          responses: {
            "200": { description: "Nearby stations sorted by distanceKm" },
            "400": { description: "Invalid coordinates or parameters" },
          },
        },
      },
    },
  };
}

const VALID_HOST = /^(?:[a-z0-9_][a-z0-9._-]{0,252}|\[[0-9a-f:.]{2,45}\])(?::\d{1,5})?$/i;

/**
 * Picks the client address. Behind a trusted proxy the last X-Forwarded-For entry is the
 * one that proxy appended; earlier entries are supplied by the client and can be forged.
 */
function resolveClientIp(req, trustProxy) {
  if (trustProxy) {
    const last = String(req.headers["x-forwarded-for"] || "").split(",").at(-1).trim();
    if (net.isIP(last)) return last;
  }
  return req.socket?.remoteAddress || "unknown";
}

/**
 * Wraps fetch so identical live requests share one upstream call for `ttlMs`, and at most
 * `maxInFlight` upstream calls run at once.
 */
function createLiveFetch(fetchImpl, { ttlMs = 15_000, maxEntries = 200, maxInFlight = 8 } = {}) {
  const cache = new Map();
  let inFlight = 0;

  return async (url, init = {}) => {
    const key = `${init.method || "GET"} ${url} ${init.body || ""}`;
    const now = Date.now();
    let entry = cache.get(key);
    if (!entry || now >= entry.expiresAt) {
      if (inFlight >= maxInFlight) throw new Error("Live upstream busy, try again shortly");
      for (const [k, e] of cache) {
        if (now >= e.expiresAt) cache.delete(k);
      }
      if (cache.size >= maxEntries) cache.delete(cache.keys().next().value);

      inFlight++;
      const text = (async () => {
        try {
          const res = await fetchImpl(url, init);
          if (!res?.ok) throw new Error(`Live upstream returned HTTP ${res ? res.status : "unknown"}`);
          return JSON.stringify(await readBoundedJson(res));
        } finally {
          inFlight--;
        }
      })();
      entry = { text, expiresAt: now + ttlMs };
      cache.set(key, entry);
      text.catch(() => {
        if (cache.get(key) === entry) cache.delete(key);
      });
    }
    const body = await entry.text;
    return { ok: true, status: 200, json: async () => JSON.parse(body) };
  };
}

function parseBool(v) {
  if (!v) return false;
  const s = String(v).toLowerCase().trim();
  return s === "1" || s === "true" || s === "yes";
}

function sendJson(req, res, statusCode, payload, { cacheControl = "public, max-age=30", etag = true } = {}) {
  const body = JSON.stringify(payload);
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": cacheControl,
  };

  if (etag && statusCode === 200) {
    const hash = crypto.createHash("sha256").update(body).digest("hex").slice(0, 32);
    const tag = `"${hash}"`;
    headers.ETag = tag;
    const inm = req.headers["if-none-match"];
    if (inm && (inm === tag || inm === `W/${tag}` || inm.split(",").map((s) => s.trim()).includes(tag))) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
  }

  headers["Content-Length"] = Buffer.byteLength(body);
  res.writeHead(statusCode, headers);
  if (req.method === "HEAD") {
    res.end();
  } else {
    res.end(body);
  }
}

/**
 * Creates the HTTP server instance (not yet listening).
 * @param {{ rateLimitMax?: number, rateLimitWindowMs?: number, fetchImpl?: typeof fetch, trustProxy?: boolean }} [options]
 */
export function createTransitServer({
  rateLimitMax = 120,
  rateLimitWindowMs = 60_000,
  fetchImpl,
  trustProxy = false,
} = {}) {
  const limiter = new RateLimiter({ max: rateLimitMax, windowMs: rateLimitWindowMs });
  const liveFetch = createLiveFetch(fetchImpl ?? globalThis.fetch);

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
          "Access-Control-Max-Age": "86400",
        });
        res.end();
        return;
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(req, res, 405, { error: "Method Not Allowed" }, { etag: false });
        return;
      }

      const rl = limiter.check(resolveClientIp(req, trustProxy));
      res.setHeader("X-RateLimit-Limit", String(rl.limit));
      res.setHeader("X-RateLimit-Remaining", String(rl.remaining));
      res.setHeader("X-RateLimit-Reset", String(Math.ceil(rl.resetAt / 1000)));
      if (!rl.allowed) {
        res.setHeader("Retry-After", String(rl.retryAfterSec));
        sendJson(
          req,
          res,
          429,
          { error: "Too Many Requests", retryAfterSec: rl.retryAfterSec, bucket: rl.key },
          { etag: false, cacheControl: "no-store" }
        );
        return;
      }

      const host = req.headers.host || "127.0.0.1:8787";
      if (!VALID_HOST.test(host)) {
        sendJson(req, res, 400, { error: "Invalid Host header" }, { etag: false, cacheControl: "no-store" });
        return;
      }
      let url;
      try {
        url = new URL(req.url || "/", "http://localhost");
      } catch {
        sendJson(req, res, 400, { error: "Invalid request URL" }, { etag: false, cacheControl: "no-store" });
        return;
      }
      const pathname = url.pathname.replace(/\/+$/, "") || "/";

      if (pathname === "/health") {
        const seed = loadSeed();
        sendJson(
          req,
          res,
          200,
          {
            status: "ok",
            service: "@shadojus/open-transit-radar",
            version: VERSION,
            stops: seed.stops.length,
            lines: seed.lines.length,
            feeds: seed.feeds.length,
            worldFeeds: loadWorldFeeds().totalFeeds,
            worldStations: loadWorldStations().totalStations,
          },
          { cacheControl: "no-cache" }
        );
        return;
      }

      if (pathname === "/openapi.json") {
        res.setHeader("Vary", "Host");
        sendJson(req, res, 200, buildOpenApiSpec(`http://${host}`), { cacheControl: "public, max-age=300" });
        return;
      }

      if (pathname === "/v1/sources") {
        sendJson(req, res, 200, listSources(), { cacheControl: "public, max-age=300" });
        return;
      }

      if (pathname === "/v1/feeds") {
        const country = url.searchParams.get("country") || undefined;
        const realtimeOnly = parseBool(url.searchParams.get("realtimeOnly") || url.searchParams.get("realtime"));
        const format = url.searchParams.get("format") || undefined;
        const feeds = listFeeds({ country, realtimeOnly, format });
        sendJson(req, res, 200, { count: feeds.length, feeds });
        return;
      }

      if (pathname === "/v1/stops") {
        const q = url.searchParams.get("q") || "";
        const country = url.searchParams.get("country") || undefined;
        const mode = url.searchParams.get("mode") || undefined;
        const limit = url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : 25;
        const stops = searchStops(q, { country, mode, limit });
        sendJson(req, res, 200, { count: stops.length, stops });
        return;
      }

      if (pathname === "/v1/stops/near" || pathname === "/v1/world/stations/near") {
        const world = pathname.startsWith("/v1/world/");
        const latStr = url.searchParams.get("lat");
        const lngStr = url.searchParams.get("lng");
        if (latStr === null || lngStr === null || latStr === "" || lngStr === "") {
          sendJson(req, res, 400, { error: "Query parameters 'lat' and 'lng' are required" }, { etag: false });
          return;
        }
        const lat = Number(latStr);
        const lng = Number(lngStr);
        const radiusKm = url.searchParams.get("radiusKm") ? Number(url.searchParams.get("radiusKm")) : world ? 50 : 10;
        const mode = url.searchParams.get("mode") || undefined;
        const country = url.searchParams.get("country") || undefined;
        const limit = url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : 25;
        try {
          if (world) {
            const stations = worldStationsNear(lat, lng, { radiusKm, country, limit });
            sendJson(req, res, 200, { lat, lng, radiusKm, count: stations.length, stations }, { cacheControl: "public, max-age=300" });
          } else {
            const stops = stopsNear(lat, lng, { radiusKm, mode, country, limit });
            sendJson(req, res, 200, { lat, lng, radiusKm, count: stops.length, stops });
          }
        } catch (err) {
          sendJson(req, res, 400, { error: err.message }, { etag: false });
        }
        return;
      }

      if (pathname === "/v1/world/feeds") {
        const feeds = listWorldFeeds({
          q: url.searchParams.get("q") || "",
          country: url.searchParams.get("country") || "",
          realtimeOnly: parseBool(url.searchParams.get("realtimeOnly") || url.searchParams.get("realtime")),
          limit: url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : 100,
        });
        const { totalFeeds, harvestedAt } = loadWorldFeeds();
        sendJson(req, res, 200, { count: feeds.length, totalFeeds, harvestedAt, feeds }, { cacheControl: "public, max-age=300" });
        return;
      }

      if (pathname === "/v1/world/feeds/countries") {
        const countries = listWorldFeedCountries();
        sendJson(req, res, 200, { count: countries.length, countries }, { cacheControl: "public, max-age=300" });
        return;
      }

      if (pathname === "/v1/world/stations") {
        const stations = searchWorldStations(url.searchParams.get("q") || "", {
          country: url.searchParams.get("country") || "",
          limit: url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : 25,
        });
        const { totalStations } = loadWorldStations();
        sendJson(req, res, 200, { count: stations.length, totalStations, stations }, { cacheControl: "public, max-age=300" });
        return;
      }

      const depMatch = pathname.match(/^\/v1\/stops\/([^/]+)\/departures$/);
      if (depMatch) {
        let stopId;
        try {
          stopId = decodeURIComponent(depMatch[1]);
        } catch {
          sendJson(req, res, 400, { error: "Invalid stop ID encoding" }, { etag: false });
          return;
        }
        const atParam = url.searchParams.get("at");
        const at = atParam || new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
        const limit = url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : 15;
        const live = parseBool(url.searchParams.get("live"));
        try {
          const result = await departures(stopId, { at, limit, live, fetchImpl: liveFetch });
          if (!result.stop) {
            sendJson(req, res, 404, { error: `Unknown stop: ${stopId}` }, { etag: false });
            return;
          }
          sendJson(req, res, 200, result, { cacheControl: live ? "no-cache" : "public, max-age=30" });
        } catch (err) {
          sendJson(req, res, 400, { error: err.message }, { etag: false });
        }
        return;
      }

      sendJson(req, res, 404, { error: "Not Found", path: pathname }, { etag: false });
    } catch (err) {
      process.stderr.write(`open-transit-radar request failed: ${err instanceof Error ? err.stack : String(err)}\n`);
      if (res.headersSent) res.destroy();
      else sendJson(req, res, 500, { error: "Internal Server Error" }, { etag: false, cacheControl: "no-store" });
    }
  });

  // Slow clients must not hold sockets open.
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.rateLimiter = limiter;
  return server;
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return (
      pathToFileURL(fs.realpathSync(process.argv[1])).href ===
      pathToFileURL(fs.realpathSync(fileURLToPath(import.meta.url))).href
    );
  } catch {
    return false;
  }
})();

if (isMain) {
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || "127.0.0.1";
  const server = createTransitServer({ trustProxy: process.env.TRUST_PROXY === "1" });
  server.listen(port, host, () => {
    const addr = server.address();
    process.stderr.write(`open-transit-radar listening on http://${host}:${addr.port}\n`);
  });
}
