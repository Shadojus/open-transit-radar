#!/usr/bin/env node
/**
 * CLI entrypoint for @shadojus/open-transit-radar.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  stopsNear,
  searchStops,
  departures,
  listFeeds,
  listSources,
  importGtfsDirectory,
} from "./index.mjs";
import { createTransitServer } from "./server.mjs";
import { startMcpStdio } from "./mcp.mjs";

const USAGE = `open-transit-radar v1.0.0 — Worldwide Public Transit CLI

Usage:
  open-transit-radar near <lat> <lng> [--radius-km N] [--mode M] [--country CC] [--limit N] [--json]
  open-transit-radar search <query> [--country CC] [--mode M] [--limit N] [--json]
  open-transit-radar departures <stopId> [--at ISO] [--limit N] [--live] [--sqlite PATH] [--json]
  open-transit-radar feeds [--country CC] [--realtime] [--format FMT] [--json]
  open-transit-radar sources [--json]
  open-transit-radar import-gtfs <gtfsDir> <sqlitePath> [--json]
  open-transit-radar serve [--port 8787] [--host 127.0.0.1]
  open-transit-radar --mcp
`;

function parseArgs(argv) {
  const positional = [];
  const flags = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--") && !["json", "live", "realtime", "mcp", "help", "version"].includes(key)) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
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
    process.stdout.write(`${formatter(data)}\n`);
  }
}

export async function runCli(argv = process.argv.slice(2)) {
  const { positional, flags } = parseArgs(argv);

  if (flags.mcp || positional[0] === "mcp") {
    startMcpStdio();
    return;
  }
  if (flags.version) {
    process.stdout.write("1.0.0\n");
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
      const lat = Number(positional[1]);
      const lng = Number(positional[2]);
      const stops = stopsNear(lat, lng, {
        radiusKm: flags["radius-km"] !== undefined ? Number(flags["radius-km"]) : 10,
        mode: typeof flags.mode === "string" ? flags.mode : undefined,
        country: typeof flags.country === "string" ? flags.country : undefined,
        limit: flags.limit !== undefined ? Number(flags.limit) : 25,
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
        country: typeof flags.country === "string" ? flags.country : undefined,
        mode: typeof flags.mode === "string" ? flags.mode : undefined,
        limit: flags.limit !== undefined ? Number(flags.limit) : 25,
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
        at: typeof flags.at === "string" ? flags.at : undefined,
        limit: flags.limit !== undefined ? Number(flags.limit) : 15,
        live: Boolean(flags.live),
        sqlitePath: typeof flags.sqlite === "string" ? flags.sqlite : undefined,
      });
      printResult(result, asJson, (r) => {
        if (!r.stop) return `Stop not found: ${stopId}`;
        const header = `${r.stop.name || stopId} (${r.source}${r.realtime ? " LIVE" : ""})`;
        if (r.departures.length === 0) return `${header}\nNo upcoming departures.`;
        const rows = r.departures.map(
          (d) =>
            `${d.scheduledLocal}  ${String(d.line).padEnd(14)} ${String(d.headsign).padEnd(26)} ${String(d.mode).padEnd(6)} ${d.realtime ? "LIVE" : "SCHED"}`
        );
        return `${header}\n${rows.join("\n")}`;
      });
      return;
    }

    case "feeds": {
      const feeds = listFeeds({
        country: typeof flags.country === "string" ? flags.country : undefined,
        realtimeOnly: Boolean(flags.realtime || flags["realtime-only"]),
        format: typeof flags.format === "string" ? flags.format : undefined,
      });
      printResult({ count: feeds.length, feeds }, asJson, (r) =>
        r.feeds
          .map((f) => `${f.country}  ${f.format.padEnd(7)} ${f.realtime ? "RT " : "   "} ${f.id.padEnd(26)} ${f.name}`)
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
      const port = flags.port !== undefined ? Number(flags.port) : 8787;
      const host = typeof flags.host === "string" ? flags.host : "127.0.0.1";
      const server = createTransitServer();
      await new Promise((resolve) => server.listen(port, host, resolve));
      const addr = server.address();
      process.stderr.write(`open-transit-radar listening on http://${host}:${addr.port}\n`);
      return;
    }

    default:
      throw new Error(`Unknown command: ${cmd}. Run with --help for usage.`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli().catch((err) => {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
