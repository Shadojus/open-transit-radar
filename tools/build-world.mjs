#!/usr/bin/env node
/**
 * Maintains the two bundled world catalogs. Developer tool: it is the only code in this
 * repository that downloads anything, and it is never loaded by the library.
 *
 *   node tools/build-world.mjs feeds [--from sources.csv]
 *     Rebuilds data/gtfs-feeds-world.json.gz from the Mobility Database catalog (CC0-1.0).
 *
 *   node tools/build-world.mjs stations
 *     Re-curates data/stations-world.json.gz in place: removes stations from sources without a
 *     data licence and entries that describe the same station twice, then recounts the totals.
 *     It does not harvest new stations.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { parseDelimited } from "../src/gtfs.mjs";
import { haversineKm } from "../src/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FEEDS_PATH = path.join(ROOT, "data", "gtfs-feeds-world.json.gz");
const STATIONS_PATH = path.join(ROOT, "data", "stations-world.json.gz");
const MDB_CSV_URL = "https://storage.googleapis.com/storage/v1/b/mdb-csv/o/sources.csv?alt=media";
const MAX_CSV_BYTES = 20_000_000;

const readGz = (file) => JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"));
const writeGz = (file, value) => fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(value), { level: 9 }));

const place = (value) => (/^unknown$/i.test(value || "") ? "" : value || "");
const round3 = (value) => Math.round(Number(value) * 1000) / 1000;

/** Turns rows of the Mobility Database `sources.csv` into the bundled catalog. */
export function buildWorldFeeds(rows, harvestedAt = new Date().toISOString()) {
  const byId = new Map(rows.map((r) => [r.mdb_source_id, r]));
  const feeds = [];
  for (const r of rows) {
    // The catalog keeps retired feeds for reference; they no longer serve data
    if (r.status === "deprecated" || r.status === "inactive") continue;
    const url = r["urls.direct_download"];
    if (!/^https?:\/\//i.test(url || "")) continue;
    const realtime = r.data_type === "gtfs-rt";
    if (!realtime && r.data_type !== "gtfs") continue;

    // Realtime feeds carry no place of their own; they point at the schedule they belong to
    const home = realtime ? byId.get(r.static_reference) ?? r : r;
    const country = /^[A-Za-z]{2}$/.test(home["location.country_code"] || "") ? home["location.country_code"].toUpperCase() : "INT";
    const feed = {
      id: `mdb-${r.mdb_source_id}`,
      n: r.name || r.provider,
      p: r.provider,
      c: country,
      r: place(home["location.subdivision_name"]),
      m: place(home["location.municipality"]),
      f: realtime ? "GTFS-RT" : "GTFS",
      rt: realtime ? 1 : 0,
      u: url,
      l: r["urls.license"] || "",
    };
    if (realtime && r.entity_type) feed.e = r.entity_type.split("|").filter(Boolean);
    if (r["urls.authentication_type"] === "1" || r["urls.authentication_type"] === "2") feed.a = 1;
    const box = ["minimum_latitude", "minimum_longitude", "maximum_latitude", "maximum_longitude"].map(
      (k) => home[`location.bounding_box.${k}`]
    );
    if (box.every((v) => v !== "" && v !== undefined && Number.isFinite(Number(v)))) feed.b = box.map(round3);
    feeds.push(feed);
  }
  feeds.sort((a, b) => Number(a.id.slice(4)) - Number(b.id.slice(4)));

  const countryCounts = {};
  for (const f of feeds) {
    if (f.c !== "INT") countryCounts[f.c] = (countryCounts[f.c] || 0) + 1;
  }
  return {
    schema: "open-transit-radar/gtfs-feeds-world@2",
    source: "Mobility Database Catalog (CC0-1.0)",
    sourceUrl: MDB_CSV_URL,
    harvestedAt,
    totalFeeds: feeds.length,
    realtimeFeeds: feeds.filter((f) => f.rt).length,
    totalCountries: Object.keys(countryCounts).length,
    countryCounts: Object.fromEntries(Object.entries(countryCounts).sort(([a], [b]) => a.localeCompare(b))),
    feeds,
  };
}

const fold = (s) =>
  String(s || "").normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const tokens = (s) => new Set(fold(s).split(" ").filter((t) => t.length >= 4));
const sharesToken = (a, b) => [...tokens(a)].some((t) => tokens(b).has(t));

/** Station lists that publish no data licence must not be bundled. */
const UNLICENSED_SOURCES = new Set(["amtraker"]);

/** Removes unlicensed entries and entries that describe one station twice. Curated hubs always win. */
export function curateWorldStations(world) {
  const stations = world.stations.filter((s) => !UNLICENSED_SOURCES.has(s.src)).map((s) => ({ ...s }));
  const dropped = new Set();
  const near = (a, b) => (Math.abs(a.lat - b.lat) > 0.01 ? Infinity : haversineKm(a.lat, a.lon, b.lat, b.lon));

  for (let i = 0; i < stations.length; i++) {
    for (let j = i + 1; j < stations.length; j++) {
      const a = stations[i];
      const b = stations[j];
      if (a.c !== b.c || dropped.has(a.id) || dropped.has(b.id)) continue;
      const km = near(a, b);
      if (km >= 0.4) continue;
      const curated = [a, b].filter((s) => s.src === "seed");
      let loser = null;
      if (curated.length === 1) {
        // A harvested copy of a curated hub
        if (km < 0.1 || sharesToken(a.n, b.n)) loser = curated[0] === a ? b : a;
      } else if (curated.length === 0) {
        if (km < 0.2 && (fold(a.n).startsWith(fold(b.n)) || fold(b.n).startsWith(fold(a.n)))) {
          loser = fold(a.n).length <= fold(b.n).length ? b : a;
        }
      }
      if (!loser) continue;
      const keeper = loser === a ? b : a;
      for (const key of ["uic", "amtrak", "irail"]) {
        if (loser[key] && !keeper[key]) keeper[key] = loser[key];
      }
      dropped.add(loser.id);
    }
  }

  const kept = stations.filter((s) => !dropped.has(s.id));
  const used = new Set(kept.map((s) => s.src));
  return {
    ...world,
    schema: "open-transit-radar/stations-world@1",
    sources: (world.sources || []).filter((name) => !/Amtraker/i.test(name) && (!/MBTA/i.test(name) || used.has("mbta"))),
    totalStations: kept.length,
    totalCountries: new Set(kept.map((s) => s.c)).size,
    stations: kept,
  };
}

async function downloadCatalog() {
  const res = await fetch(MDB_CSV_URL, { redirect: "error", signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Mobility Database catalog returned HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_CSV_BYTES) throw new Error("Mobility Database catalog is larger than expected");
  return buf.toString("utf8");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "feeds") {
    const fromIdx = args.indexOf("--from");
    const csv = fromIdx !== -1 ? fs.readFileSync(path.resolve(args[fromIdx + 1]), "utf8") : await downloadCatalog();
    const rows = parseDelimited(csv);
    if (rows.length < 1000 || !("mdb_source_id" in rows[0])) throw new Error("This does not look like the Mobility Database catalog");
    const catalog = buildWorldFeeds(rows);
    writeGz(FEEDS_PATH, catalog);
    console.log(`[build-world] ${catalog.totalFeeds} feeds (${catalog.realtimeFeeds} realtime) in ${catalog.totalCountries} countries -> ${FEEDS_PATH}`);
  } else if (command === "stations") {
    const before = readGz(STATIONS_PATH);
    const after = curateWorldStations(before);
    writeGz(STATIONS_PATH, after);
    console.log(`[build-world] ${before.stations.length} -> ${after.totalStations} stations in ${after.totalCountries} countries -> ${STATIONS_PATH}`);
  } else {
    console.error("Usage: node tools/build-world.mjs feeds [--from sources.csv] | stations");
    process.exitCode = 1;
  }
}
