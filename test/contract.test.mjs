import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  loadSeed,
  listSources,
  haversineKm,
  getStop,
  stopsNear,
  searchStops,
  departures,
  scheduledDepartures,
  listFeeds,
  parseDelimited,
  gtfsRouteTypeToMode,
  parseGtfsTimeSeconds,
  importGtfsDirectory,
  ALLOWED_LIVE_HOSTS,
  isAllowedLiveUrl,
  assertAllowedLiveUrl,
  searchWorldStations,
} from "../src/index.mjs";
import { createTransitServer, normalizeClientKey, RateLimiter } from "../src/server.mjs";
import { handleMcpMessage, MCP_PROTOCOL_VERSION } from "../src/mcp.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

test("seed & sources catalog integrity", () => {
  const seed = loadSeed();
  assert.equal(seed.schema, "open-transit-radar/seed@1");
  assert.ok(seed.stops.length >= 80, `expected >= 80 hubs, got ${seed.stops.length}`);
  assert.ok(seed.feeds.length >= 40, `expected >= 40 feeds, got ${seed.feeds.length}`);
  assert.ok(seed.lines.length >= 20, `expected >= 20 sample lines, got ${seed.lines.length}`);

  const requiredCountries = ["DE", "AT", "CH", "FR", "GB", "NO", "SE", "FI", "NL", "US", "JP", "AU"];
  const stopCountries = new Set(seed.stops.map((s) => s.country));
  for (const cc of requiredCountries) {
    assert.ok(stopCountries.has(cc), `missing hubs for country ${cc}`);
  }

  const sources = listSources();
  assert.equal(sources.schema, "open-transit-radar/sources@1");
  assert.ok(Array.isArray(sources.sources) && sources.sources.length >= 10);
});

test("haversineKm, stopsNear, searchStops, and listFeeds", () => {
  const berlinToMunich = haversineKm(52.525, 13.3694, 48.1403, 11.56);
  assert.ok(berlinToMunich > 495 && berlinToMunich < 515);

  const nearBerlin = stopsNear(52.52, 13.405, { radiusKm: 10, mode: "rail", country: "DE" });
  assert.equal(nearBerlin[0].id, "de-ber-hbf");
  assert.ok(nearBerlin[0].distanceKm < 5);

  // Validation
  assert.throws(() => stopsNear(95, 0), RangeError);
  assert.throws(() => stopsNear(0, -200), RangeError);

  // Diacritic-insensitive search
  const zurich = searchStops("zurich");
  assert.equal(zurich[0].id, "ch-zrh-hb");
  const munich = searchStops("munchen");
  assert.equal(munich[0].id, "de-muc-hbf");
  // Spelling variants, English city names and partial names
  for (const [q, id] of [["Koeln", "de-cgn-hbf"], ["Munich", "de-muc-hbf"], ["Frankfurt Hbf", "de-fra-hbf"], ["Zuerich", "ch-zrh-hb"], ["Kings Cross", "gb-lon-kgx"]]) {
    assert.equal(searchStops(q)[0]?.id, id, q);
    assert.ok(searchWorldStations(q).length > 0, q);
  }
  assert.equal(searchStops("constructor").length, 0);
  const byUic = searchStops("8503000");
  assert.equal(byUic[0].id, "ch-zrh-hb");

  // Feeds filtering
  const allFeeds = listFeeds();
  assert.ok(allFeeds.length >= 40);
  const deRt = listFeeds({ country: "DE", realtimeOnly: true });
  assert.ok(deRt.length >= 1);
  assert.ok(deRt.every((f) => f.country === "DE" && f.realtime === true));
  const mdb = allFeeds.find((f) => f.id === "mdb-catalog");
  assert.equal(mdb.license, "CC0-1.0");
});

test("offline deterministic scheduledDepartures & timezone handling", async () => {
  const fixedAt = "2026-11-28T07:00:00.000Z";
  const a = scheduledDepartures("de-ber-hbf", { at: fixedAt, limit: 6 });
  const b = scheduledDepartures("de-ber-hbf", { at: fixedAt, limit: 6 });
  assert.deepEqual(a, b);
  assert.equal(a.length, 6);
  for (let i = 0; i < a.length; i++) {
    assert.ok(new Date(a[i].scheduled).getTime() >= new Date(fixedAt).getTime());
    if (i > 0) {
      assert.ok(new Date(a[i].scheduled).getTime() >= new Date(a[i - 1].scheduled).getTime());
    }
    assert.equal(a[i].source, "schedule");
    assert.equal(a[i].realtime, false);
  }

  // Overnight wrap (Oslo FLY1 runs 04:40..00:10)
  const lateOslo = await departures("no-osl-s", { at: "2026-11-28T22:55:00Z", limit: 5 });
  assert.equal(lateOslo.source, "schedule");
  assert.equal(lateOslo.departures.length, 5);

  // Unknown stop returns empty cleanly
  const unknown = await departures("does-not-exist", { at: fixedAt });
  assert.equal(unknown.stop, null);
  assert.equal(unknown.count, 0);
});

test("HTTPS allowlist & live adapters (Entur GraphQL + transport.opendata.ch + fallback)", async () => {
  assert.deepEqual([...ALLOWED_LIVE_HOSTS], ["api.entur.io", "transport.opendata.ch"]);
  assert.equal(isAllowedLiveUrl("https://api.entur.io/journey-planner/v3/graphql"), true);
  assert.equal(isAllowedLiveUrl("https://transport.opendata.ch/v1/stationboard?id=8503000"), true);
  assert.equal(isAllowedLiveUrl("https://api.opentransportdata.swiss/"), false);
  assert.equal(isAllowedLiveUrl("http://api.entur.io/journey-planner/v3/graphql"), false);
  assert.equal(isAllowedLiveUrl("https://user:pass@api.entur.io/journey-planner/v3/graphql"), false);
  assert.equal(isAllowedLiveUrl("https://evil.example.com/v1/stationboard"), false);
  assert.equal(isAllowedLiveUrl("https://127.0.0.1/graphql"), false);
  assert.throws(() => assertAllowedLiveUrl("https://evil.example.com/"), /allowlist/i);

  // Mock Entur GraphQL
  const mockEnturFetch = async (url, init) => {
    assert.equal(url, "https://api.entur.io/journey-planner/v3/graphql");
    assert.equal(init.method, "POST");
    assert.equal(init.headers["ET-Client-Name"], "shadojus-open-transit-radar");
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          data: {
            stopPlace: {
              id: "NSR:StopPlace:59872",
              name: "Oslo S",
              estimatedCalls: [
                {
                  realtime: true,
                  aimedDepartureTime: "2026-11-28T09:10:00+01:00",
                  expectedDepartureTime: "2026-11-28T09:12:00+01:00",
                  destinationDisplay: { frontText: "Oslo lufthavn" },
                  quay: { publicCode: "13" },
                  serviceJourney: {
                    line: { id: "FLY:Line:FLY1", publicCode: "FLY1", transportMode: "rail" },
                  },
                },
              ],
            },
          },
        };
      },
    };
  };

  const osloLive = await departures("no-osl-s", { live: true, fetchImpl: mockEnturFetch, limit: 5 });
  assert.equal(osloLive.source, "entur-graphql");
  assert.equal(osloLive.realtime, true);
  assert.equal(osloLive.isLive, true);
  assert.equal(osloLive.fallback, false);
  assert.equal(osloLive.fallbackReason, null);
  assert.equal(osloLive.departures[0].line, "FLY1");
  assert.equal(osloLive.departures[0].delaySec, 120);
  assert.equal(osloLive.departures[0].platform, "13");

  // Mock Swiss transport.opendata.ch stationboard
  const mockSwissFetch = async (url) => {
    assert.ok(url.startsWith("https://transport.opendata.ch/v1/stationboard?"));
    assert.ok(url.includes("id=8503000"));
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          stationboard: [
            {
              name: "IC 1 714",
              category: "IC",
              number: "1",
              to: "Genève-Aéroport",
              stop: {
                departure: "2026-11-28T09:32:00+0100",
                delay: 2,
                platform: "31",
                prognosis: { departure: "2026-11-28T09:34:00+0100", platform: "31" },
              },
            },
          ],
        };
      },
    };
  };

  const zrhLive = await departures("ch-zrh-hb", { live: true, fetchImpl: mockSwissFetch, limit: 5 });
  assert.equal(zrhLive.source, "opentransportdata-ch");
  assert.equal(zrhLive.realtime, true);
  assert.equal(zrhLive.isLive, true);
  assert.equal(zrhLive.fallback, false);
  assert.equal(zrhLive.fallbackReason, null);
  assert.equal(zrhLive.departures[0].line, "IC 1");
  assert.equal(zrhLive.departures[0].platform, "31");
  assert.equal(zrhLive.departures[0].delaySec, 120);

  // Live error gracefully falls back to schedule with explicit honesty fields
  const failingFetch = async () => {
    throw new Error("simulated network outage");
  };
  const fallback = await departures("ch-zrh-hb", {
    at: "2026-11-28T08:00:00Z",
    live: true,
    fetchImpl: failingFetch,
    limit: 3,
  });
  assert.equal(fallback.source, "schedule");
  assert.equal(fallback.isLive, false);
  assert.equal(fallback.fallback, true);
  assert.match(fallback.fallbackReason, /simulated network outage/);
  assert.equal(fallback.liveFallback, true);
  assert.match(fallback.liveError, /simulated network outage/);
  assert.equal(fallback.departures.length, 3);

  // Live requested on offline-only country stop (e.g. DE) reports explicit fallback
  const deLive = await departures("de-ber-hbf", {
    at: "2026-11-28T08:00:00Z",
    live: true,
    limit: 3,
  });
  assert.equal(deLive.source, "schedule");
  assert.equal(deLive.isLive, false);
  assert.equal(deLive.fallback, true);
  assert.ok(typeof deLive.fallbackReason === "string" && deLive.fallbackReason.length > 0);
  assert.equal(deLive.departures.length, 3);

  // Offline schedule request has isLive: false, fallback: false
  const offline = await departures("de-ber-hbf", { at: "2026-11-28T08:00:00Z", live: false, limit: 2 });
  assert.equal(offline.isLive, false);
  assert.equal(offline.fallback, false);
  assert.equal(offline.fallbackReason, null);
});

test("GTFS CSV/TSV parser & node:sqlite compiler + query", async () => {
  // CSV with BOM, quoted commas, escaped quotes, and TSV auto-detection
  const csvRows = parseDelimited('\uFEFFstop_id,stop_name\r\nS1,"Berlin, ""Central"""\r\nS2,Potsdam Hbf\r\n');
  assert.equal(csvRows.length, 2);
  assert.equal(csvRows[0].stop_name, 'Berlin, "Central"');

  const tsvRows = parseDelimited("stop_id\tstop_name\nS1\tOslo S\nS2\tBergen\n");
  assert.equal(tsvRows.length, 2);
  assert.equal(tsvRows[1].stop_name, "Bergen");

  assert.equal(gtfsRouteTypeToMode(0), "tram");
  assert.equal(gtfsRouteTypeToMode(1), "metro");
  assert.equal(gtfsRouteTypeToMode(2), "rail");
  assert.equal(gtfsRouteTypeToMode(109), "rail");
  assert.equal(parseGtfsTimeSeconds("25:15:30"), 25 * 3600 + 15 * 60 + 30);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "otr-gtfs-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "stops.txt"),
      "stop_id,stop_code,stop_name,stop_lat,stop_lon,location_type,stop_timezone\n" +
        'ST_BER,BER,"Berlin, Hbf",52.5250,13.3694,1,Europe/Berlin\n' +
        "ST_POT,POT,Potsdam Hbf,52.3917,13.0668,0,Europe/Berlin\n"
    );
    fs.writeFileSync(
      path.join(tmpDir, "routes.txt"),
      "route_id,agency_id,route_short_name,route_long_name,route_type\nR_RE1,VBB,RE1,Regional-Express 1,2\n"
    );
    fs.writeFileSync(
      path.join(tmpDir, "calendar.txt"),
      "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
        "SVC_DAILY,1,1,1,1,1,1,1,20260101,20261231\n"
    );
    fs.writeFileSync(
      path.join(tmpDir, "trips.txt"),
      "route_id,service_id,trip_id,trip_headsign,direction_id\nR_RE1,SVC_DAILY,T1,Magdeburg Hbf,0\nR_RE1,SVC_DAILY,T2,Brandenburg Hbf,0\n"
    );
    fs.writeFileSync(
      path.join(tmpDir, "stop_times.txt"),
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
        "T1,08:15:00,08:16:00,ST_BER,1\n" +
        "T1,08:40:00,08:41:00,ST_POT,2\n" +
        "T2,09:15:00,09:16:00,ST_BER,1\n"
    );

    const dbPath = path.join(tmpDir, "gtfs.sqlite");
    const stats = importGtfsDirectory(tmpDir, dbPath);
    assert.deepEqual(stats.tables, { agency: 0, stops: 2, routes: 1, trips: 2, stop_times: 3, calendar: 1, calendar_dates: 0 });
    assert.ok(fs.existsSync(dbPath));

    // 07:00 UTC is 08:00 in Berlin, the stop's timezone
    const res = await departures("ST_BER", {
      at: "2026-11-28T07:00:00Z",
      sqlitePath: dbPath,
      limit: 5,
    });
    assert.equal(res.source, "gtfs-sqlite");
    // Today's two trips and tomorrow's
    assert.equal(res.count, 4);
    assert.equal(res.departures[0].line, "RE1");
    assert.equal(res.departures[0].headsign, "Magdeburg Hbf");
    assert.equal(res.departures[0].mode, "rail");
    assert.equal(res.departures[0].scheduled, "2026-11-28T07:16:00.000Z");
    assert.equal(res.departures[0].scheduledLocal, "08:16");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("IPv6 /64 RateLimiter normalization & REST HTTP server (OpenAPI 3.1, ETag 304, 429)", async () => {
  assert.equal(normalizeClientKey("::ffff:192.0.2.10"), "192.0.2.10");
  assert.equal(normalizeClientKey("2001:db8:85a3:1::1"), "2001:0db8:85a3:0001::/64");
  assert.equal(normalizeClientKey("2001:db8:85a3:1:ffff:abcd:1234:5678"), "2001:0db8:85a3:0001::/64");

  const rl = new RateLimiter({ max: 2, windowMs: 60_000 });
  assert.equal(rl.check("2001:db8:1:2::1").allowed, true);
  assert.equal(rl.check("2001:db8:1:2::9999").allowed, true);
  assert.equal(rl.check("2001:db8:1:2:dead:beef::1").allowed, false);
  assert.equal(rl.check("2001:db8:1:3::1").allowed, true);

  const server = createTransitServer({ rateLimitMax: 20, rateLimitWindowMs: 60_000 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // /health
    const h = await fetch(`${base}/health`);
    assert.equal(h.status, 200);
    assert.equal(h.headers.get("access-control-allow-origin"), "*");
    const hJson = await h.json();
    assert.equal(hJson.status, "ok");
    assert.ok(hJson.stops >= 80);

    // /openapi.json + ETag 304
    const oa = await fetch(`${base}/openapi.json`);
    assert.equal(oa.status, 200);
    const etag = oa.headers.get("etag");
    assert.ok(etag && etag.startsWith('"'));
    const oaJson = await oa.json();
    assert.equal(oaJson.openapi, "3.1.0");
    assert.ok(oaJson.paths["/v1/stops/near"]);
    assert.ok(oaJson.paths["/v1/stops/{id}/departures"]);

    const oa304 = await fetch(`${base}/openapi.json`, { headers: { "If-None-Match": etag } });
    assert.equal(oa304.status, 304);

    // /v1/stops, /v1/stops/near, /v1/stops/:id/departures, /v1/feeds, /v1/sources
    const searchRes = await fetch(`${base}/v1/stops?q=zurich`).then((r) => r.json());
    assert.equal(searchRes.stops[0].id, "ch-zrh-hb");

    const nearRes = await fetch(`${base}/v1/stops/near?lat=52.52&lng=13.405&radiusKm=15`).then((r) => r.json());
    assert.equal(nearRes.stops[0].id, "de-ber-hbf");

    const badNear = await fetch(`${base}/v1/stops/near?lat=999&lng=0`);
    assert.equal(badNear.status, 400);

    const depRes = await fetch(`${base}/v1/stops/de-ber-hbf/departures?at=2026-11-28T07:00:00Z&limit=4`).then((r) =>
      r.json()
    );
    assert.equal(depRes.stopId, "de-ber-hbf");
    assert.equal(depRes.count, 4);

    // Default `at` is bucketed to minutes so ETag 304 works on consecutive calls without `?at=`
    const depAuto1 = await fetch(`${base}/v1/stops/de-ber-hbf/departures?limit=4`);
    assert.equal(depAuto1.status, 200);
    const depEtag = depAuto1.headers.get("etag");
    assert.ok(depEtag && depEtag.startsWith('"'));
    const depAuto2 = await fetch(`${base}/v1/stops/de-ber-hbf/departures?limit=4`, {
      headers: { "If-None-Match": depEtag },
    });
    assert.equal(depAuto2.status, 304);

    const dep404 = await fetch(`${base}/v1/stops/unknown-stop/departures`);
    assert.equal(dep404.status, 404);

    const feedsRes = await fetch(`${base}/v1/feeds?country=NO&realtimeOnly=true`).then((r) => r.json());
    assert.ok(feedsRes.count >= 1);

    const srcRes = await fetch(`${base}/v1/sources`).then((r) => r.json());
    assert.equal(srcRes.schema, "open-transit-radar/sources@1");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // Trigger 429 on tight rate limit
  const tightServer = createTransitServer({ rateLimitMax: 2, rateLimitWindowMs: 60_000 });
  await new Promise((resolve) => tightServer.listen(0, "127.0.0.1", resolve));
  const tightBase = `http://127.0.0.1:${tightServer.address().port}`;
  try {
    assert.equal((await fetch(`${tightBase}/health`)).status, 200);
    assert.equal((await fetch(`${tightBase}/health`)).status, 200);
    const blocked = await fetch(`${tightBase}/health`);
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers.get("retry-after"));
  } finally {
    await new Promise((resolve) => tightServer.close(resolve));
  }
});

test("MCP protocol 2024-11-05 (in-process & stdio subprocess) + CLI smoke", async () => {
  const initResp = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(initResp.result.protocolVersion, MCP_PROTOCOL_VERSION);
  assert.equal(initResp.result.serverInfo.name, "open-transit-radar");

  const listResp = await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const toolNames = listResp.result.tools.map((t) => t.name);
  assert.ok(toolNames.includes("stops_near"));
  assert.ok(toolNames.includes("departures"));
  assert.ok(toolNames.includes("list_feeds"));

  const callResp = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "stops_near", arguments: { lat: 47.3779, lng: 8.5403, radiusKm: 5 } },
  });
  const parsed = JSON.parse(callResp.result.content[0].text);
  assert.equal(parsed.stops[0].id, "ch-zrh-hb");

  // Subprocess MCP stdio test
  const mcpLines = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, "src", "cli.mjs"), "--mcp"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d.toString("utf8")));
    child.stderr.on("data", (d) => (err += d.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`MCP exited ${code}: ${err}`));
      resolve(out.trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)));
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 10, method: "initialize", params: {} }) + "\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "search_stops", arguments: { query: "oslo s" } },
      }) + "\n"
    );
    child.stdin.end();
  });
  assert.equal(mcpLines.length, 2);
  assert.equal(mcpLines[0].result.protocolVersion, "2024-11-05");
  assert.equal(JSON.parse(mcpLines[1].result.content[0].text).stops[0].id, "no-osl-s");

  // CLI smoke tests: space-separated, comma-separated, and boolean flags in any position
  const runCliJson = (args) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(ROOT, "src", "cli.mjs"), ...args], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d.toString("utf8")));
      child.stderr.on("data", (d) => (err += d.toString("utf8")));
      child.on("close", (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(err || `exit ${code}`))));
    });

  const cliOut = await runCliJson(["near", "52.52", "13.405", "--json"]);
  assert.equal(cliOut.stops[0].id, "de-ber-hbf");

  const cliComma = await runCliJson(["near", "47.378,8.540", "--json"]);
  assert.equal(cliComma.stops[0].id, "ch-zrh-hb");

  const cliFlagsBefore = await runCliJson(["--json", "near", "47.378", "8.540"]);
  assert.equal(cliFlagsBefore.stops[0].id, "ch-zrh-hb");

  const cliLiveFlagBeforeArg = await runCliJson(["--json", "departures", "--live", "de-ber-hbf", "--limit", "2"]);
  assert.equal(cliLiveFlagBeforeArg.stopId, "de-ber-hbf");
  assert.equal(cliLiveFlagBeforeArg.fallback, true);
  assert.equal(cliLiveFlagBeforeArg.departures.length, 2);

  // Direct `node src/server.mjs` entrypoint test
  const directServerOut = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, "src", "server.mjs")], {
      env: { ...process.env, PORT: "0", HOST: "127.0.0.1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`server.mjs timed out starting: ${err}`));
    }, 5000);
    child.stderr.on("data", async (d) => {
      err += d.toString("utf8");
      const m = err.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        try {
          const r = await fetch(`http://127.0.0.1:${m[1]}/health`);
          const j = await r.json();
          child.kill();
          resolve(j);
        } catch (e) {
          child.kill();
          reject(e);
        }
      }
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
  assert.equal(directServerOut.status, "ok");
});

test("data quality: no departures to the stop itself, no agencies among stations", async () => {
  const { loadWorldStations } = await import("../src/index.mjs");
  const { isTerminus } = await import("../tools/build-data.mjs");
  const seed = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "seed.json"), "utf8"));
  const names = new Map(seed.stops.map((s) => [s.id, s.name]));
  for (const line of seed.lines) {
    assert.ok(line.stops.length > 0, `${line.id} has no stops`);
    const last = names.get(line.stops.at(-1).id);
    assert.ok(!isTerminus(last, line.headsign), `${line.id}: ${last} -> ${line.headsign}`);
  }

  const world = loadWorldStations();
  assert.equal(world.stations.length, world.totalStations);
  assert.equal(new Set(world.stations.map((s) => s.c)).size, world.totalCountries);
  assert.deepEqual(world.stations.filter((s) => s.src === "mdb-gtfs"), []);
});

test("zero dependencies, seed sync parity across data/docs/python, and required repo files", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.name, "@shadojus/open-transit-radar");
  assert.deepEqual(pkg.dependencies, {});

  const dataSeed = fs.readFileSync(path.join(ROOT, "data", "seed.json"), "utf8");
  const docsSeed = fs.readFileSync(path.join(ROOT, "docs", "transit.json"), "utf8");
  const pySeed = fs.readFileSync(path.join(ROOT, "python", "shadojus_transit_radar", "seed.json"), "utf8");
  assert.equal(docsSeed, dataSeed, "docs/transit.json must match data/seed.json");
  assert.equal(pySeed, dataSeed, "python seed.json must match data/seed.json");

  for (const rel of [
    "LICENSE",
    "README.md",
    "data/SOURCES.json",
    "docs/.nojekyll",
    "docs/index.html",
    "docs/explorer.css",
    "docs/explorer.js",
    "docs/world.js",
    ".github/workflows/ci.yml",
    ".github/workflows/pages.yml",
    "python/pyproject.toml",
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing required file: ${rel}`);
  }
});

test("explorer: diacritic-insensitive filters and bounded map camera", async () => {
  const vm = await import("node:vm");
  const sandbox = { module: { exports: {} }, URL, Intl, console };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "docs", "explorer.js"), "utf8"), sandbox);
  const { filterStops, clampView, zoomView, normalizeOpendataCh } = sandbox.module.exports;
  const { stops } = JSON.parse(fs.readFileSync(path.join(ROOT, "docs", "transit.json"), "utf8"));

  assert.ok(filterStops(stops, { query: "zurich" }).some((s) => s.id === "ch-zrh-hb"));
  assert.ok(filterStops(stops, { query: "Koeln" }).some((s) => s.id === "de-cgn-hbf"));
  assert.ok(filterStops(stops, { query: "Frankfurt Hbf" }).some((s) => s.id === "de-fra-hbf"));
  const [late] = normalizeOpendataCh(
    { stationboard: [{ category: "IC", number: "1", to: "Bern", stop: { departure: "2026-01-05T12:00:00+0100", delay: 4, prognosis: {} } }] },
    "Europe/Zurich"
  );
  assert.equal(late.time, "12:04");
  assert.equal(late.delayMin, 4);
  assert.equal(filterStops(stops, {}).length, stops.length);
  assert.equal(filterStops(stops, { modes: [] }).length, 0);

  assert.deepEqual({ ...clampView({ x: -500, y: 900, w: 100 }) }, { x: 0, y: 310, w: 100, h: 50 });
  const z = zoomView({ x: 0, y: 0, w: 720, h: 360 }, 0.5, 400, 80);
  assert.deepEqual({ ...z }, { x: 200, y: 40, w: 360, h: 180 });
  assert.equal(zoomView(z, 100).w, 720);
});
