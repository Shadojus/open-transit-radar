#!/usr/bin/env node
/**
 * Builds `data/seed.json` from `tools/catalog.mjs` and optionally compiles a
 * `node:sqlite` GTFS database or syncs seed copies into `docs/transit.json` and
 * `python/shadojus_transit_radar/seed.json`.
 *
 * Usage:
 *   node tools/build-data.mjs [--sync] [--sqlite <path>] [--gtfs-dir <dir>]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HUBS, COUNTRY_TZ, CITY_TZ, LINES, FEEDS } from "./catalog.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const foldName = (s) => s.normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** True when `headsign` names the stop itself, e.g. "Göteborg Central" at "Göteborg Centralstation". */
export function isTerminus(stopName, headsign) {
  const a = foldName(stopName);
  const b = foldName(headsign);
  return a.includes(b) || b.includes(a);
}

export function buildSeedObject() {
  const stops = HUBS.map(([id, name, city, country, lat, lng, modes, extra = {}]) => {
    const tz = CITY_TZ[city] ?? COUNTRY_TZ[country] ?? "UTC";
    const stop = {
      id,
      name,
      city,
      country,
      lat,
      lng,
      modes: [...modes],
      tz,
    };
    if (extra.uic) stop.uic = extra.uic;
    if (extra.entur) stop.entur = extra.entur;
    return stop;
  });

  const stopNames = new Map(stops.map((s) => [s.id, s.name]));
  const stopZones = new Map(stops.map((s) => [s.id, s.tz]));

  const buildLine = ({ id, short, mode, agency, country, headsign, days, first, last, headwayMin, lineStops }) => {
    // Seed entries are departures: nothing leaves the final stop towards itself
    const served = isTerminus(stopNames.get(lineStops.at(-1).id), headsign) ? lineStops.slice(0, -1) : lineStops;
    return { id, short, mode, agency, country, headsign, days: [...days], first, last, headwayMin, stops: served };
  };

  const lines = [];
  for (const [id, short, mode, agency, country, headsign, days, first, last, headwayMin, rawStops, extra = {}] of LINES) {
    const lineStops = rawStops.map(([stopId, offsetMin]) => {
      if (!stopNames.has(stopId)) {
        throw new Error(`Line ${id} references unknown stop ${stopId}`);
      }
      return { id: stopId, offsetMin };
    });
    // Offsets are added to local times, which only works within one timezone
    if (new Set(lineStops.map((s) => stopZones.get(s.id))).size > 1) {
      throw new Error(`Line ${id} crosses timezones`);
    }
    const base = { id, short, mode, agency, country, headsign, days, first, last, headwayMin, lineStops };
    lines.push(buildLine(base));

    // The same line runs back the other way, so its far end has departures too
    if (lineStops.length > 1) {
      const total = lineStops.at(-1).offsetMin;
      lines.push(
        buildLine({
          ...base,
          id: `${id}-back`,
          headsign: extra.back ?? stopNames.get(lineStops[0].id),
          lineStops: lineStops.toReversed().map((s) => ({ id: s.id, offsetMin: total - s.offsetMin })),
        })
      );
    }
  }

  const feeds = FEEDS.map(([id, name, country, provider, license, format, realtime, url, urlKind, authRequired]) => ({
    id,
    name,
    country,
    provider,
    license,
    format,
    realtime,
    url,
    urlKind,
    authRequired,
  }));

  return {
    schema: "open-transit-radar/seed@1",
    generatedAt: "2026-12-24T00:00:00Z",
    license: "MIT",
    note: "Curated rail and metro hubs, a directory of official open GTFS/GTFS-RT feeds, and illustrative sample timetable patterns (not official schedules).",
    stops,
    lines,
    feeds,
  };
}

export function writeSeed({ sync = false } = {}) {
  const seed = buildSeedObject();
  const json = JSON.stringify(seed, null, 2) + "\n";
  const outPath = path.join(ROOT, "data", "seed.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, json, "utf8");

  if (sync) {
    const targets = [
      path.join(ROOT, "docs", "transit.json"),
      path.join(ROOT, "python", "shadojus_transit_radar", "seed.json"),
    ];
    for (const target of targets) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, json, "utf8");
    }
  }
  return { outPath, stops: seed.stops.length, lines: seed.lines.length, feeds: seed.feeds.length };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const sync = args.includes("--sync");
  const gtfsIdx = args.indexOf("--gtfs-dir");
  const sqliteIdx = args.indexOf("--sqlite");

  const result = writeSeed({ sync });
  console.log(
    `[build-data] Wrote ${result.outPath} (${result.stops} stops, ${result.lines} lines, ${result.feeds} feeds)` +
      (sync ? " + synced to docs/ & python/" : "")
  );

  if (gtfsIdx !== -1 && sqliteIdx !== -1) {
    const gtfsDir = path.resolve(args[gtfsIdx + 1]);
    const sqlitePath = path.resolve(args[sqliteIdx + 1]);
    const { importGtfsDirectory } = await import("../src/gtfs.mjs");
    const stats = importGtfsDirectory(gtfsDir, sqlitePath);
    console.log(`[build-data] Imported GTFS from ${gtfsDir} -> ${sqlitePath}:`, stats);
  }
}
