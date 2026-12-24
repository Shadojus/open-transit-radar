#!/usr/bin/env node
/**
 * CLI entrypoint for @shadojus/open-transit-radar.
 */
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  VERSION,
  listWorldFeeds,
  searchWorldStations,
  worldStationsNear,
  stopsNear,
  searchStops,
  departures,
  listFeeds,
  listSources,
  importGtfsDirectory,
} from "./index.mjs";
import { createTransitServer } from "./server.mjs";
import { startMcpStdio } from "./mcp.mjs";

const USAGE = `open-transit-radar v${VERSION} — Worldwide Public Transit CLI

Usage:
  open-transit-radar near <lat> <lng> | <lat>,<lng> [--radius-km N] [--mode M] [--country CC] [--limit N] [--json]
  open-transit-radar search <query> [--country CC] [--mode M] [--limit N] [--json]
  open-transit-radar departures <stopId> [--at ISO] [--limit N] [--live] [--sqlite PATH] [--json]
  open-transit-radar feeds [--country CC] [--realtime] [--format FMT] [--json]
  open-transit-radar world-feeds [query] [--country CC] [--realtime] [--limit N] [--json]
  open-transit-radar world-stations <query> [--country CC] [--limit N] [--json]
  open-transit-radar world-stations --near <lat>,<lng> [--radius-km N] [--country CC] [--limit N] [--json]
  open-transit-radar sources [--json]
  open-transit-radar import-gtfs <gtfsDir> <sqlitePath> [--json]
  open-transit-radar serve [--port 8787] [--host 127.0.0.1]
  open-transit-radar --mcp
  open-transit-radar --version

Departures are illustrative samples unless --live (Norway, Switzerland) or --sqlite (your own GTFS import) is given.
`;

/** Reads a numeric flag, or `fallback` when it was not given. */
function numFlag(flags, name, fallback) {
  const raw = flags[name];
  if (raw === undefined) return fallback;
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isFinite(n)) throw new RangeError(`--${name} needs a number`);
  return n;
}

const strFlag = (flags, name) => (typeof flags[name] === "string" ? flags[name] : undefined);

function delayNote(d) {
  if (d.source === "schedule") return "SAMPLE";
  if (!d.realtime) return "SCHED";
  const min = Math.round((d.delaySec || 0) / 60);
  return min > 0 ? `LIVE +${min} min (${d.expectedLocal})` : "LIVE";
}

const BOOLEAN_FLAGS = new Set(["json", "live", "realtime", "realtime-only", "mcp", "help", "version"]);

function toBoolFlag(v) {
  if (typeof v === "boolean") return v;
  if (v === undefined || v === null) return false;
  const s = String(v).trim().toLowerCase();
  if (s === "false" || s === "0" || s === "no" || s === "") return false;
  return true;
}

function parseLatLngArgs(a, b) {
  if (typeof a === "string" && a.includes(",") && b === undefined) {
    const parts = a.split(",").map((s) => s.trim());
    if (parts.length !== 2 || parts[0] === "" || parts[1] === "") {
      throw new RangeError("Usage: open-transit-radar near <lat> <lng> or <lat>,<lng>");
    }
    return [Number(parts[0]), Number(parts[1])];
  }
  if (a === undefined || b === undefined || String(a).trim() === "" || String(b).trim() === "") {
    throw new RangeError("Usage: open-transit-radar near <lat> <lng> or <lat>,<lng>");
  }
  return [Number(a), Number(b)];
}

function parseArgs(argv) {
  const positional = [];
  const flags = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        const key = arg.slice(2, eq);
        const val = arg.slice(eq + 1);
        flags[key] = BOOLEAN_FLAGS.has(key) ? toBoolFlag(val) : val;
      } else {
        const key = arg.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true;
        } else {
          const next = argv[i + 1];
          if (next !== undefined && !next.startsWith("--")) {
            flags[key] = next;
            i++;
          } else {
            flags[key] = true;
          }
        }
      }
    } else if (arg === "-h") {
      flags.help = true;
    } else if (arg === "-v") {
      flags.version = true;
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function printResult(data, asJson, formatter) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  } else {
    // Feed text is third-party data: drop control characters so it cannot drive the terminal.
    process.stdout.write(`${formatter(data).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "")}\n`);
  }
}

export async function runCli(argv = process.argv.slice(2)) {
  const { positional, flags } = parseArgs(argv);

  if (flags.mcp || positional[0] === "mcp") {
    startMcpStdio();
    return;
  }
  if (flags.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (flags.help || positional.length === 0) {
    process.stdout.write(USAGE);
    return;
  }

  const cmd = positional[0];
  const asJson = Boolean(flags.json);

  switch (cmd) {
    case "near": {
      const [lat, lng] = parseLatLngArgs(positional[1], positional[2]);
      const stops = stopsNear(lat, lng, {
        radiusKm: numFlag(flags, "radius-km", 10),
        mode: strFlag(flags, "mode"),
        country: strFlag(flags, "country"),
        limit: numFlag(flags, "limit", 25),
      });
      printResult({ count: stops.length, stops }, asJson, (r) =>
        r.stops.length === 0
          ? "No stops found within radius."
          : r.stops
              .map((s) => `${s.id.padEnd(20)} ${s.name.padEnd(32)} ${s.country} ${s.distanceKm.toFixed(2).padStart(7)} km  [${s.modes.join(",")}]`)
              .join("\n")
      );
      return;
    }

    case "search": {
      const query = positional.slice(1).join(" ");
      const stops = searchStops(query, {
        country: strFlag(flags, "country"),
        mode: strFlag(flags, "mode"),
        limit: numFlag(flags, "limit", 25),
      });
      printResult({ count: stops.length, stops }, asJson, (r) =>
        r.stops.length === 0
          ? "No stops matched."
          : r.stops.map((s) => `${s.id.padEnd(20)} ${s.name.padEnd(32)} ${s.city} (${s.country})`).join("\n")
      );
      return;
    }

    case "departures": {
      const stopId = positional[1];
      if (!stopId) throw new Error("Usage: open-transit-radar departures <stopId>");
      const result = await departures(stopId, {
        at: strFlag(flags, "at"),
        limit: numFlag(flags, "limit", 15),
        live: Boolean(flags.live),
        sqlitePath: strFlag(flags, "sqlite"),
      });
      printResult(result, asJson, (r) => {
        if (!r.stop) return `Stop not found: ${stopId}`;
        const kind = r.source === "schedule" ? "sample schedule" : r.source;
        const header = `${r.stop.name || r.stop.stop_name || stopId} (${kind})${r.fallbackReason ? `\n${r.fallbackReason}` : ""}`;
        if (r.departures.length === 0) return `${header}\nNo upcoming departures.`;
        const rows = r.departures.map(
          (d) =>
            `${d.scheduledLocal}  ${String(d.line).padEnd(14)} ${String(d.headsign).padEnd(26)} ${String(d.mode).padEnd(6)} ${String(d.platform ?? "").padEnd(4)} ${delayNote(d)}`
        );
        return `${header}\n${rows.join("\n")}`;
      });
      return;
    }

    case "feeds": {
      const feeds = listFeeds({
        country: strFlag(flags, "country"),
        realtimeOnly: Boolean(flags.realtime || flags["realtime-only"]),
        format: strFlag(flags, "format"),
      });
      printResult({ count: feeds.length, feeds }, asJson, (r) =>
        r.feeds
          .map((f) => `${f.country}  ${f.format.padEnd(7)} ${f.realtime ? "RT " : "   "} ${f.id.padEnd(26)} ${f.name}`)
          .join("\n")
      );
      return;
    }

    case "world-feeds": {
      const feeds = listWorldFeeds({
        q: positional.slice(1).join(" "),
        country: strFlag(flags, "country") ?? "",
        realtimeOnly: Boolean(flags.realtime || flags["realtime-only"]),
        limit: numFlag(flags, "limit", 25),
      });
      printResult({ count: feeds.length, feeds }, asJson, (r) =>
        r.feeds.length === 0
          ? "No feeds matched."
          : r.feeds
              .map((f) => `${f.country.padEnd(4)} ${f.format.padEnd(7)} ${f.authRequired ? "key " : "open"} ${f.id.padEnd(9)} ${f.name || f.provider}  ${f.url}`)
              .join("\n")
      );
      return;
    }

    case "world-stations": {
      let stations;
      if (flags.near !== undefined) {
        const [lat, lng] = parseLatLngArgs(strFlag(flags, "near"), positional[1]);
        stations = worldStationsNear(lat, lng, {
          radiusKm: numFlag(flags, "radius-km", 50),
          country: strFlag(flags, "country") ?? "",
          limit: numFlag(flags, "limit", 25),
        });
      } else {
        const query = positional.slice(1).join(" ");
        if (!query) throw new Error("Usage: open-transit-radar world-stations <query> | --near <lat>,<lng>");
        stations = searchWorldStations(query, { country: strFlag(flags, "country") ?? "", limit: numFlag(flags, "limit", 25) });
      }
      printResult({ count: stations.length, stations }, asJson, (r) =>
        r.stations.length === 0
          ? "No stations matched."
          : r.stations
              .map((s) => `${s.id.padEnd(24)} ${s.name.padEnd(36)} ${s.country}${s.distanceKm !== undefined ? ` ${s.distanceKm.toFixed(1).padStart(7)} km` : ""}`)
              .join("\n")
      );
      return;
    }

    case "sources": {
      const sources = listSources();
      printResult(sources, asJson, (r) =>
        r.sources.map((s) => `${s.id.padEnd(22)} ${s.region.padEnd(6)} ${s.license.padEnd(24)} ${s.url}`).join("\n")
      );
      return;
    }

    case "import-gtfs": {
      const gtfsDir = positional[1];
      const sqlitePath = positional[2];
      if (!gtfsDir || !sqlitePath) {
        throw new Error("Usage: open-transit-radar import-gtfs <gtfsDir> <sqlitePath>");
      }
      const stats = importGtfsDirectory(gtfsDir, sqlitePath);
      printResult(stats, asJson, (r) => `Imported GTFS into ${r.sqlitePath}: ${JSON.stringify(r.tables)}`);
      return;
    }

    case "serve": {
      const port = numFlag(flags, "port", 8787);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError("--port must be between 0 and 65535");
      const host = strFlag(flags, "host") ?? "127.0.0.1";
      const server = createTransitServer();
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, resolve);
      });
      const addr = server.address();
      process.stderr.write(`open-transit-radar listening on http://${host.includes(":") ? `[${host}]` : host}:${addr.port}\n`);
      return;
    }

    default:
      throw new Error(`Unknown command: ${cmd}. Run with --help for usage.`);
  }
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
  runCli().catch((err) => {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
