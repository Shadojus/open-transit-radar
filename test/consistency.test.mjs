import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

import * as sdk from "../src/index.mjs";
import {
  VERSION,
  loadSeed,
  departures,
  scheduledDepartures,
  searchStops,
  importGtfsDirectory,
  querySqliteDepartures,
  parseDelimited,
  readDelimitedFile,
  fetchEnturDepartures,
  fetchSwissStationboard,
  listWorldFeeds,
  listWorldFeedCountries,
  loadWorldFeeds,
  loadWorldStations,
  searchWorldStations,
  worldStationsNear,
} from "../src/index.mjs";
import { createTransitServer, buildOpenApiSpec } from "../src/server.mjs";
import { handleMcpMessage, MCP_TOOLS } from "../src/mcp.mjs";
import { runCli } from "../src/cli.mjs";
import { buildWorldFeeds, curateWorldStations } from "../tools/build-world.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const jsonResponse = (payload) => ({ ok: true, status: 200, json: async () => payload });

function writeGtfs(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "otr-gtfs-"));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}

async function captureCli(args) {
  const chunks = [];
  const original = process.stdout.write;
  process.stdout.write = (chunk) => (chunks.push(String(chunk)), true);
  try {
    await runCli(args);
  } finally {
    process.stdout.write = original;
  }
  return chunks.join("");
}

test("one version across package.json, SDK, REST, MCP, CLI and Python", async () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(VERSION, pkg.version);
  assert.equal(buildOpenApiSpec().info.version, pkg.version);
  const init = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(init.result.serverInfo.version, pkg.version);
  assert.equal((await captureCli(["--version"])).trim(), pkg.version);
  assert.match(read("python/shadojus_transit_radar/_version.py"), new RegExp(`__version__ = "${pkg.version.replaceAll(".", "\\.")}"`));
  assert.match(read("python/pyproject.toml"), /dynamic = \["version"\]/);
  for (const file of ["src/cli.mjs", "src/server.mjs", "src/mcp.mjs", "python/shadojus_transit_radar/client.py"]) {
    assert.doesNotMatch(read(file), /["'/]1\.0\.0/, `${file} repeats the version`);
  }
});

test("TypeScript definitions name exactly the SDK's exports", () => {
  const declared = new Set([...read("src/index.d.ts").matchAll(/^export (?:function|const) (\w+)/gm)].map((m) => m[1]));
  assert.deepEqual([...declared].sort(), Object.keys(sdk).sort());
});

test("every hub has sample departures and no line crosses a timezone", () => {
  const seed = loadSeed();
  const zone = new Map(seed.stops.map((s) => [s.id, s.tz]));
  for (const line of seed.lines) {
    assert.equal(new Set(line.stops.map((s) => zone.get(s.id))).size, 1, `${line.id} crosses timezones`);
    assert.match(line.first, /^\d{2}:\d{2}$/);
    assert.ok(line.headwayMin >= 1);
  }
  for (const stop of seed.stops) {
    const rows = scheduledDepartures(stop.id, { at: "2026-06-03T10:00:00Z", limit: 3 });
    assert.equal(rows.length, 3, `${stop.id} has an empty board`);
    for (const row of rows) assert.notEqual(row.headsign, stop.name, `${stop.id} departs towards itself`);
  }
});

test("live rows: planned and forecast times are kept apart, rows without a time are dropped", async () => {
  const entur = await fetchEnturDepartures("NSR:StopPlace:59872", {
    fetchImpl: async () =>
      jsonResponse({
        data: {
          stopPlace: {
            estimatedCalls: [
              {
                realtime: true,
                aimedDepartureTime: "2026-11-28T09:10:00+01:00",
                expectedDepartureTime: "2026-11-28T09:12:00+01:00",
                destinationDisplay: { frontText: "Oslo lufthavn" },
                serviceJourney: { line: { id: "FLY:Line:FLY1", publicCode: "FLY1", transportMode: "rail" } },
              },
              { realtime: false, destinationDisplay: { frontText: "No time at all" } },
              null,
            ],
          },
        },
      }),
  });
  assert.equal(entur.length, 1);
  assert.equal(entur[0].scheduled, "2026-11-28T08:10:00.000Z");
  assert.equal(entur[0].expected, "2026-11-28T08:12:00.000Z");
  assert.equal(entur[0].scheduledLocal, "09:10");
  assert.equal(entur[0].expectedLocal, "09:12");
  assert.equal(entur[0].delaySec, 120);

  // The Swiss API often gives a delay in minutes without a forecast time
  const swiss = await fetchSwissStationboard("8503000", {
    fetchImpl: async () =>
      jsonResponse({
        stationboard: [
          { category: "IC", number: "1", to: "Bern", stop: { departure: "2026-01-05T23:58:00+0100", delay: 4, prognosis: {} } },
          { category: "T", number: "4", to: "Bahnhof Tiefenbrunnen", stop: { departure: "2026-01-05T12:00:00+0100", delay: null } },
          { category: "BAT", number: "3730", to: "Rapperswil", stop: { departure: "2026-01-05T12:05:00+0100" } },
        ],
      }),
  });
  assert.equal(swiss[0].scheduledLocal, "23:58");
  assert.equal(swiss[0].expectedLocal, "00:02");
  assert.equal(swiss[0].expected, "2026-01-05T23:02:00.000Z");
  assert.equal(swiss[0].delaySec, 240);
  assert.equal(swiss[0].realtime, true);
  assert.deepEqual([swiss[1].mode, swiss[1].realtime, swiss[1].delaySec], ["tram", false, 0]);
  assert.equal(swiss[2].mode, "ferry");

  const swissMalformed = await fetchSwissStationboard("8503000", {
    fetchImpl: async () =>
      jsonResponse({
        stationboard: [
          null,
          { category: "IC", number: "2", to: "Basel", stop: { departure: "2026-01-05T12:00:00+0100", delay: 1e15, prognosis: {} } },
          { category: "IC", number: "3", to: "Chur", stop: { departure: "2026-01-05T12:10:00+0100", delay: 5, prognosis: { departure: "not-a-date" } } },
        ],
      }),
  });
  assert.equal(swissMalformed.length, 2);
  assert.equal(swissMalformed[0].scheduled, "2026-01-05T11:00:00.000Z");
  assert.equal(swissMalformed[0].expected, "2026-01-05T11:00:00.000Z");
  assert.equal(swissMalformed[1].expected, "2026-01-05T11:15:00.000Z");
  assert.equal(swissMalformed[1].expectedLocal, "12:15");
});

test("a UIC code outside Switzerland does not reach the Swiss live API", async () => {
  const calls = [];
  const fetchImpl = async (url) => (calls.push(url), jsonResponse({ stationboard: [] }));
  const seed = loadSeed();
  const berlin = seed.stops.find((s) => s.id === "de-ber-hbf");
  berlin.uic = "8011160";
  try {
    const res = await departures("de-ber-hbf", { live: true, fetchImpl, at: "2026-06-03T10:00:00Z", limit: 2 });
    assert.equal(res.isLive, false);
    assert.equal(res.fallback, true);
    assert.match(res.fallbackReason, /CH and NO/);
    assert.deepEqual(calls, []);
  } finally {
    delete berlin.uic;
  }
  await departures("ch-zrh-hb", { live: true, fetchImpl, limit: 2 });
  assert.equal(calls.length, 1);
  // A missing timestamp from a JSON client means "now", not 1970
  const now = await departures("de-ber-hbf", { at: null, limit: 1 });
  assert.ok(Math.abs(new Date(now.at).getTime() - Date.now()) < 60_000);
});

test("GTFS import: feed timezone, service exceptions, trips past midnight, platforms of a station", () => {
  const dir = writeGtfs({
    "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\nNYC,Example Transit,https://example.org,America/New_York\n",
    "stops.txt":
      "stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station,platform_code\n" +
      "HUB,Hub Station,40.75,-73.99,1,,\nHUB_1,Hub Station,40.75,-73.99,0,HUB,1\nHUB_2,Hub Station,40.75,-73.99,0,HUB,2\nEND,End,40.8,-73.9,0,,\n",
    "routes.txt": "route_id,route_short_name,route_long_name,route_type\nA,A,Example Line,1\n",
    "calendar.txt":
      "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
      "WEEKDAY,1,1,1,1,1,0,0,20260101,20261231\n",
    "calendar_dates.txt":
      "service_id,date,exception_type\nWEEKDAY,20260703,2\nHOLIDAY,20260703,1\nBROKEN,2026-07-03,1\n",
    "trips.txt":
      "route_id,service_id,trip_id,trip_headsign\nA,WEEKDAY,morning,Uptown\nA,WEEKDAY,night,Uptown\nA,HOLIDAY,holiday,Downtown\n",
    "stop_times.txt":
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
      "morning,08:00:00,08:00:00,HUB_1,1\nmorning,08:20:00,08:20:00,END,2\n" +
      "night,25:10:00,25:10:00,HUB_2,1\nholiday,10:00:00,10:00:00,HUB_2,1\n",
  });
  const db = path.join(dir, "feed.sqlite");
  try {
    const stats = importGtfsDirectory(dir, db);
    assert.equal(stats.timezone, "America/New_York");
    assert.deepEqual(stats.tables, { agency: 1, stops: 4, routes: 1, trips: 3, stop_times: 4, calendar: 1, calendar_dates: 2 });

    // Wednesday 1 July 2026, 07:30 in New York (EDT, UTC-4)
    const wed = querySqliteDepartures(db, "HUB", { at: "2026-07-01T11:30:00Z", limit: 5 });
    assert.equal(wed.timezone, "America/New_York");
    assert.deepEqual(
      wed.departures.map((d) => [d.tripId, d.scheduled, d.scheduledLocal, d.platform]),
      [
        ["morning", "2026-07-01T12:00:00.000Z", "08:00", "1"],
        ["night", "2026-07-02T05:10:00.000Z", "01:10", "2"],
        ["morning", "2026-07-02T12:00:00.000Z", "08:00", "1"],
        ["night", "2026-07-03T05:10:00.000Z", "01:10", "2"],
      ]
    );

    // Thursday 00:30 local: Wednesday's 25:10 trip is still ahead
    const afterMidnight = querySqliteDepartures(db, "HUB", { at: "2026-07-02T04:30:00Z", limit: 1 });
    assert.equal(afterMidnight.departures[0].scheduled, "2026-07-02T05:10:00.000Z");

    // Friday 3 July: the weekday service is cancelled, the holiday service runs
    const fri = querySqliteDepartures(db, "HUB", { at: "2026-07-03T10:00:00Z", limit: 5 });
    assert.deepEqual(fri.departures.map((d) => [d.tripId, d.scheduled]), [["holiday", "2026-07-03T14:00:00.000Z"]]);

    assert.equal(querySqliteDepartures(db, "HUB_1", { at: "2026-07-01T11:30:00Z" }).departures[0].tripId, "morning");
    assert.deepEqual(querySqliteDepartures(db, "nope").departures, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("GTFS import still reads a database written by version 1", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "otr-v1-"));
  const file = path.join(dir, "old.sqlite");
  try {
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE stops (stop_id TEXT PRIMARY KEY, stop_code TEXT, stop_name TEXT NOT NULL, stop_lat REAL NOT NULL, stop_lon REAL NOT NULL, location_type INTEGER NOT NULL DEFAULT 0, parent_station TEXT, stop_timezone TEXT);
      CREATE TABLE routes (route_id TEXT PRIMARY KEY, agency_id TEXT, route_short_name TEXT, route_long_name TEXT, route_type INTEGER NOT NULL DEFAULT 3, route_color TEXT);
      CREATE TABLE calendar (service_id TEXT PRIMARY KEY, monday INTEGER, tuesday INTEGER, wednesday INTEGER, thursday INTEGER, friday INTEGER, saturday INTEGER, sunday INTEGER, start_date TEXT NOT NULL, end_date TEXT NOT NULL);
      CREATE TABLE trips (trip_id TEXT PRIMARY KEY, route_id TEXT NOT NULL, service_id TEXT NOT NULL, trip_headsign TEXT, direction_id INTEGER);
      CREATE TABLE stop_times (trip_id TEXT NOT NULL, arrival_time TEXT, departure_time TEXT NOT NULL, departure_sec INTEGER, stop_id TEXT NOT NULL, stop_sequence INTEGER NOT NULL, PRIMARY KEY (trip_id, stop_sequence));
      INSERT INTO metadata VALUES ('schema', 'open-transit-radar/gtfs-sqlite@1');
      INSERT INTO stops VALUES ('S', NULL, 'Stop', 52.5, 13.4, 0, NULL, 'Europe/Berlin');
      INSERT INTO routes VALUES ('R', NULL, 'RE1', NULL, 2, NULL);
      INSERT INTO trips VALUES ('T', 'R', 'ANY', 'Potsdam', 0);
      INSERT INTO stop_times VALUES ('T', '08:16:00', '08:16:00', 29760, 'S', 1);
    `);
    db.close();
    const res = querySqliteDepartures(file, "S", { at: "2026-11-28T07:00:00Z", limit: 1 });
    assert.equal(res.departures[0].scheduled, "2026-11-28T07:16:00.000Z");
    assert.equal(res.departures[0].platform, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CSV reading in chunks equals reading in one piece", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "otr-csv-"));
  const file = path.join(dir, "big.txt");
  try {
    // Quotes, doubled quotes, CRLF and multi-byte characters land on chunk borders at 1 MiB
    const row = (i) => `${i},"Zürich ""HB"", Gleis ${i}",multi\r\n`;
    let text = "\uFEFFid,name,kind\r\n";
    for (let i = 0; text.length < 2_300_000; i++) text += row(i);
    fs.writeFileSync(file, text);
    const streamed = [...readDelimitedFile(file)];
    const whole = parseDelimited(text);
    assert.equal(streamed.length, whole.length);
    assert.deepEqual(streamed.at(-1), whole.at(-1));
    assert.deepEqual(streamed[40_000], whole[40_000]);
    assert.equal(whole[7].name, 'Zürich "HB", Gleis 7');
    assert.deepEqual(Object.keys(parseDelimited("__proto__,a\n1,2\n")[0]), ["a"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("world catalogs: totals are true, realtime feeds have a country, duplicates are gone", () => {
  const feeds = loadWorldFeeds();
  assert.equal(feeds.feeds.length, feeds.totalFeeds);
  assert.equal(feeds.feeds.filter((f) => f.rt).length, feeds.realtimeFeeds);
  assert.equal(Object.keys(feeds.countryCounts).length, feeds.totalCountries);
  assert.equal(
    Object.values(feeds.countryCounts).reduce((a, b) => a + b, 0),
    feeds.feeds.filter((f) => f.c !== "INT").length
  );
  const realtime = feeds.feeds.filter((f) => f.rt);
  assert.ok(realtime.filter((f) => f.c !== "INT").length / realtime.length > 0.9, "realtime feeds lost their country");
  assert.ok(listWorldFeeds({ country: "CA", realtimeOnly: true, limit: 5 }).every((f) => f.country === "CA" && f.realtime));
  assert.ok(listWorldFeeds({ country: "CA", realtimeOnly: true }).length > 10);
  assert.equal(listWorldFeedCountries()[0].code, "US");
  assert.ok(feeds.feeds.every((f) => /^https?:\/\//.test(f.u)));

  const world = loadWorldStations();
  assert.equal(world.stations.length, world.totalStations);
  assert.equal(curateWorldStations(world).totalStations, world.totalStations, "run: node tools/build-world.mjs stations");
  assert.equal(new Set(world.stations.map((s) => s.id)).size, world.stations.length);
  assert.deepEqual(searchWorldStations("bern", { country: "CH" }).map((s) => s.name), ["Bern"]);
  assert.equal(searchWorldStations("NYP")[0].id, "us-nyc-penn");
  assert.equal(worldStationsNear(50.083, 14.435, { radiusKm: 2 })[0].name, "Praha hl.n.");
  assert.throws(() => worldStationsNear("x", 0), RangeError);

  // The catalog builder keeps retired feeds out and gives realtime feeds the place of their schedule
  const built = buildWorldFeeds(
    [
      { mdb_source_id: "1", data_type: "gtfs", provider: "Agency", "location.country_code": "ca", "location.subdivision_name": "Ontario", "urls.direct_download": "https://example.org/gtfs.zip", status: "" },
      { mdb_source_id: "2", data_type: "gtfs-rt", entity_type: "vp|tu", provider: "Agency", static_reference: "1", "urls.direct_download": "https://example.org/rt.pb", "urls.authentication_type": "2", status: "active" },
      { mdb_source_id: "3", data_type: "gtfs", provider: "Gone", "location.country_code": "US", "urls.direct_download": "https://example.org/old.zip", status: "deprecated" },
      { mdb_source_id: "4", data_type: "gtfs", provider: "Odd", "location.country_code": "unknown", "urls.direct_download": "ftp://example.org/x.zip", status: "" },
    ],
    "2026-01-01T00:00:00.000Z"
  );
  assert.deepEqual(built.feeds.map((f) => [f.id, f.c, f.r, f.rt, f.a ?? 0, f.e ?? []]), [
    ["mdb-1", "CA", "Ontario", 0, 0, []],
    ["mdb-2", "CA", "Ontario", 1, 1, ["vp", "tu"]],
  ]);
  assert.deepEqual(built.countryCounts, { CA: 2 });
});

test("world catalogs on REST, MCP and CLI; every documented path answers", async () => {
  const server = createTransitServer({ rateLimitMax: 500 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const get = async (p) => {
      const res = await fetch(base + p);
      return { status: res.status, body: await res.json() };
    };
    const feeds = await get("/v1/world/feeds?q=toronto&limit=3");
    assert.equal(feeds.body.count, 3);
    assert.equal(feeds.body.totalFeeds, loadWorldFeeds().totalFeeds);
    assert.ok((await get("/v1/world/feeds/countries")).body.countries.length > 50);
    assert.equal((await get("/v1/world/stations?q=Praha%20hl")).body.stations[0].country, "CZ");
    const near = await get("/v1/world/stations/near?lat=50.083&lng=14.435&radiusKm=2");
    assert.equal(near.body.stations[0].name, "Praha hl.n.");
    assert.equal((await get("/v1/world/stations/near?lat=95&lng=0")).status, 400);
    assert.equal((await get("/health")).body.worldStations, loadWorldStations().totalStations);

    const spec = (await get("/openapi.json")).body;
    for (const route of Object.keys(spec.paths)) {
      const url = route.replace("{id}", "ch-zrh-hb") + (route.endsWith("/near") ? "?lat=47.38&lng=8.54" : "");
      assert.equal((await get(url)).status, 200, route);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const call = async (name, args) => {
    const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    assert.ok(!res.result.isError, res.result.content[0].text);
    return JSON.parse(res.result.content[0].text);
  };
  assert.deepEqual(MCP_TOOLS.map((t) => t.name), [
    "stops_near",
    "search_stops",
    "departures",
    "list_feeds",
    "search_world_feeds",
    "search_world_stations",
    "world_stations_near",
    "list_sources",
  ]);
  assert.equal((await call("search_world_stations", { query: "Milano Centrale" })).stations[0].country, "IT");
  assert.equal((await call("world_stations_near", { lat: 50.083, lng: 14.435, radiusKm: 2 })).stations[0].name, "Praha hl.n.");
  assert.ok((await call("search_world_feeds", { country: "DE", limit: 5 })).feeds.every((f) => f.country === "DE"));
  const bad = await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "stops_near", arguments: null } });
  assert.equal(bad.result.isError, true);

  assert.equal(JSON.parse(await captureCli(["world-stations", "praha", "hl", "--json"])).stations[0].country, "CZ");
  assert.equal(JSON.parse(await captureCli(["world-stations", "--near", "50.083,14.435", "--radius-km", "2", "--json"])).stations[0].name, "Praha hl.n.");
  assert.ok(JSON.parse(await captureCli(["world-feeds", "--country", "NO", "--realtime", "--json"])).feeds.every((f) => f.realtime));
  await assert.rejects(runCli(["near", "52.5", "13.4", "--limit"]), /--limit needs a number/);
  assert.match(await captureCli(["departures", "de-ber-hbf", "--at", "2026-06-03T10:00:00Z", "--limit", "1"]), /sample schedule/);
});

test("README, sources file and explorer agree with the data", () => {
  const seed = loadSeed();
  const readme = read("README.md");
  assert.ok(readme.includes(`**${seed.stops.length} `), "README hub count");
  assert.ok(readme.includes(`**${seed.feeds.length} curated`), "README feed count");
  for (const route of Object.keys(buildOpenApiSpec().paths)) {
    assert.ok(readme.includes(route.replace("{id}", ":id")), `README lacks ${route}`);
  }
  for (const tool of MCP_TOOLS) assert.ok(readme.includes(`\`${tool.name}\``), `README lacks MCP tool ${tool.name}`);

  const sources = sdk.listSources();
  assert.deepEqual(sources.allowlistedLiveHosts, [...sdk.ALLOWED_LIVE_HOSTS]);
  assert.deepEqual(sources.liveCountries, [...sdk.LIVE_COUNTRIES]);
  const used = new Set(loadWorldStations().stations.map((s) => s.src));
  for (const [src, id] of [["trainline", "trainline-stations"], ["irail", "irail-stations"]]) {
    assert.equal(used.has(src), sources.sources.some((s) => s.id === id), `sources file and stations disagree on ${id}`);
  }
  assert.ok(!sources.sources.some((s) => s.id === "mbta-v3"), "no station comes from the MBTA API");
  assert.deepEqual([...used].sort(), ["irail", "seed", "trainline"], "every station source has a data licence");

  const sandbox = { module: { exports: {} }, URL, Intl, console };
  vm.runInNewContext(read("docs/explorer.js"), sandbox);
  const { buildSnippets, liveSource, FIXTURE } = sandbox.module.exports;
  const zurich = seed.stops.find((s) => s.id === "ch-zrh-hb");
  const python = buildSnippets(zurich).find((s) => s.title.startsWith("Python")).code;
  for (const key of python.matchAll(/\["(\w+)"\]/g)) {
    assert.ok(key[1] in { ...zurich, distanceKm: 0, ...scheduledDepartures("ch-zrh-hb", { limit: 1 })[0] }, `snippet key ${key[1]}`);
  }
  assert.equal(liveSource(zurich), "ch");
  assert.equal(liveSource({ uic: "8011160", country: "DE" }), null);
  assert.equal(liveSource(seed.stops.find((s) => s.id === "no-osl-s")), "entur");
  assert.equal(FIXTURE.license, seed.license);
  assert.equal(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, "data", "stations-world.json.gz"))).length > 1000, true);
});

test("Python client returns the same rows as the Node SDK", (t) => {
  const python = ["python3", "python"].find((bin) => spawnSync(bin, ["--version"]).status === 0);
  if (!python) return t.skip("no Python interpreter");
  const stops = ["de-ber-hbf", "no-osl-s", "se-sto-tcentralen", "us-lax-union", "au-syd-central", "8503000"];
  const times = ["2026-06-03T10:00:00Z", "2026-03-29T00:30:00Z", "2026-11-28T22:55:00Z"];
  const queries = ["bern", "Koeln", "london", "8503000", "paris est", ""];
  const script = `
import json, sys, warnings
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, "python"))})
from shadojus_transit_radar import departures, search_stops, stops_near, list_feeds
with warnings.catch_warnings(record=True) as caught:
    warnings.simplefilter("always")
    out = {
        "departures": [[departures(s, at=t, limit=8) for t in ${JSON.stringify(times)}] for s in ${JSON.stringify(stops)}],
        "search": [[x["id"] for x in search_stops(q, limit=10)] for q in ${JSON.stringify(queries)}],
        "near": [x["id"] + ":" + str(x["distanceKm"]) for x in stops_near(48.86, 2.35, radius_km=300, limit=50)],
        "feeds": [x["id"] for x in list_feeds(country="de", format="gtfs-rt")],
    }
    out["tzdata"] = not caught
print(json.dumps(out))
`;
  const run = spawnSync(python, ["-c", script], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const py = JSON.parse(run.stdout);
  if (!py.tzdata) return t.skip("Python has no timezone database (pip install tzdata)");

  const node = {
    departures: stops.map((s) => times.map((at) => scheduledDepartures(s, { at, limit: 8 }))),
    search: queries.map((q) => searchStops(q, { limit: 10 }).map((x) => x.id)),
    near: sdk.stopsNear(48.86, 2.35, { radiusKm: 300, limit: 50 }).map((x) => `${x.id}:${x.distanceKm}`),
    feeds: sdk.listFeeds({ country: "de", format: "gtfs-rt" }).map((x) => x.id),
  };
  assert.deepEqual(py.departures, node.departures);
  assert.deepEqual(py.search, node.search);
  assert.deepEqual(py.near, node.near);
  assert.deepEqual(py.feeds, node.feeds);
});
