/**
 * Zero-dependency MCP (Model Context Protocol `2024-11-05`) JSON-RPC 2.0 stdio server.
 * Supports newline-delimited JSON-RPC messages (standard MCP stdio) as well as
 * Content-Length framed messages.
 */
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
  getStop,
} from "./index.mjs";

export const MCP_PROTOCOL_VERSION = "2024-11-05";

const MAX_MESSAGE_BYTES = 10_000_000;

export const MCP_TOOLS = [
  {
    name: "stops_near",
    description: "Find major global rail/metro/transit hubs within radiusKm of (lat, lng).",
    inputSchema: {
      type: "object",
      properties: {
        lat: { type: "number", description: "Latitude in decimal degrees (-90..90)" },
        lng: { type: "number", description: "Longitude in decimal degrees (-180..180)" },
        radiusKm: { type: "number", description: "Search radius in km (default 10)", default: 10 },
        mode: { type: "string", description: "Optional mode filter: rail, metro, tram, bus, ferry" },
        country: { type: "string", description: "Optional ISO-2 country code (e.g. DE, CH, NO, US, JP)" },
        limit: { type: "integer", description: "Maximum number of stops (default 25)", default: 25 },
      },
      required: ["lat", "lng"],
    },
  },
  {
    name: "search_stops",
    description: "Search global transit stops by name, city, ID, UIC, or Entur StopPlace ID (diacritic-insensitive).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search text (e.g. 'zurich', 'Berlin', 'Shinjuku')" },
        country: { type: "string", description: "Optional ISO-2 country filter" },
        mode: { type: "string", description: "Optional mode filter" },
        limit: { type: "integer", description: "Maximum results (default 25)", default: 25 },
      },
      required: ["query"],
    },
  },
  {
    name: "departures",
    description:
      "Get upcoming departures for a stop ID from search_stops or stops_near. Without live, or outside Norway and Switzerland, the rows are illustrative samples (source 'schedule'), not the real timetable.",
    inputSchema: {
      type: "object",
      properties: {
        stopId: { type: "string", description: "Stop ID (e.g. 'de-ber-hbf', 'ch-zrh-hb', 'no-osl-s')" },
        at: { type: "string", description: "Optional ISO-8601 reference timestamp" },
        limit: { type: "integer", description: "Max departures (default 15)", default: 15 },
        live: { type: "boolean", description: "Fetch live departures (Norway via Entur, Switzerland via transport.opendata.ch)", default: false },
      },
      required: ["stopId"],
    },
  },
  {
    name: "list_feeds",
    description: "List curated official open GTFS, GTFS-RT, and transit API feeds worldwide.",
    inputSchema: {
      type: "object",
      properties: {
        country: { type: "string", description: "Optional ISO-2 country code (or ZZ for global catalogs)" },
        realtimeOnly: { type: "boolean", description: "Only return feeds with realtime support", default: false },
        format: { type: "string", description: "Optional format filter (GTFS, GTFS-RT, API, CATALOG)" },
      },
    },
  },
  {
    name: "search_world_feeds",
    description: "Search the bundled Mobility Database catalog of GTFS and GTFS-RT feeds worldwide by name, provider or place.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search text (e.g. 'metro', 'Toronto', 'SNCF')" },
        country: { type: "string", description: "Optional ISO-2 country code" },
        realtimeOnly: { type: "boolean", description: "Only GTFS-RT feeds", default: false },
        limit: { type: "integer", description: "Maximum results (default 25, at most 500)", default: 25 },
      },
    },
  },
  {
    name: "search_world_stations",
    description:
      "Search the station gazetteer (mostly Europe, plus major hubs worldwide) by name, city, UIC or Amtrak code. These stations have coordinates but no departures.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search text (e.g. 'Praha', 'Milano Centrale', 'ABQ')" },
        country: { type: "string", description: "Optional ISO-2 country code" },
        limit: { type: "integer", description: "Maximum results (default 25, at most 200)", default: 25 },
      },
      required: ["query"],
    },
  },
  {
    name: "world_stations_near",
    description: "Find gazetteer stations within radiusKm of (lat, lng), nearest first.",
    inputSchema: {
      type: "object",
      properties: {
        lat: { type: "number", description: "Latitude in decimal degrees (-90..90)" },
        lng: { type: "number", description: "Longitude in decimal degrees (-180..180)" },
        radiusKm: { type: "number", description: "Search radius in km (default 50)", default: 50 },
        country: { type: "string", description: "Optional ISO-2 country code" },
        limit: { type: "integer", description: "Maximum results (default 25, at most 200)", default: 25 },
      },
      required: ["lat", "lng"],
    },
  },
  {
    name: "list_sources",
    description: "Return upstream transit data sources, allowlisted live hosts, and attribution licenses.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

async function executeTool(name, rawArgs, { fetchImpl } = {}) {
  const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? rawArgs : {};
  switch (name) {
    case "stops_near": {
      const stops = stopsNear(args.lat, args.lng, {
        radiusKm: args.radiusKm ?? 10,
        mode: args.mode,
        country: args.country,
        limit: args.limit ?? 25,
      });
      return { count: stops.length, stops };
    }
    case "search_stops": {
      const stops = searchStops(args.query ?? "", {
        country: args.country,
        mode: args.mode,
        limit: args.limit ?? 25,
      });
      return { count: stops.length, stops };
    }
    case "departures": {
      if (!args.stopId) throw new Error("stopId is required");
      const stop = getStop(args.stopId);
      if (!stop) throw new Error(`Unknown stop: ${args.stopId}`);
      return await departures(args.stopId, {
        at: args.at,
        limit: args.limit ?? 15,
        live: Boolean(args.live),
        fetchImpl,
      });
    }
    case "list_feeds": {
      const feeds = listFeeds({
        country: args.country,
        realtimeOnly: Boolean(args.realtimeOnly),
        format: args.format,
      });
      return { count: feeds.length, feeds };
    }
    case "search_world_feeds": {
      const feeds = listWorldFeeds({
        q: args.query ?? "",
        country: args.country ?? "",
        realtimeOnly: Boolean(args.realtimeOnly),
        limit: args.limit ?? 25,
      });
      return { count: feeds.length, feeds };
    }
    case "search_world_stations": {
      const stations = searchWorldStations(args.query ?? "", { country: args.country ?? "", limit: args.limit ?? 25 });
      return { count: stations.length, stations };
    }
    case "world_stations_near": {
      const stations = worldStationsNear(args.lat, args.lng, {
        radiusKm: args.radiusKm ?? 50,
        country: args.country ?? "",
        limit: args.limit ?? 25,
      });
      return { count: stations.length, stations };
    }
    case "list_sources":
      return listSources();
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

/**
 * Handles a single parsed JSON-RPC 2.0 request object.
 * Returns a response object, or `null` for notifications.
 * @param {Record<string, any>} msg
 * @param {{ fetchImpl?: typeof fetch }} [deps]
 */
export async function handleMcpMessage(msg, deps = {}) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
    return {
      jsonrpc: "2.0",
      id: msg?.id ?? null,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
    };
  }

  const isNotification = msg.id === undefined;
  const { id, method, params } = msg;

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return null;
  }

  try {
    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: {
            name: "open-transit-radar",
            version: VERSION,
          },
        },
      };
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
    }

    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments ?? {};
      try {
        const result = await executeTool(toolName, toolArgs, deps);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
          },
        };
      }
    }

    if (isNotification) return null;
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (err) {
    if (isNotification) return null;
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
    };
  }
}

/**
 * Starts the MCP JSON-RPC 2.0 stdio transport loop.
 * @param {{ input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream, fetchImpl?: typeof fetch }} [options]
 */
export function startMcpStdio({ input = process.stdin, output = process.stdout, fetchImpl } = {}) {
  let buffer = Buffer.alloc(0);

  const writeResponse = (response, useContentLength) => {
    const json = JSON.stringify(response);
    if (useContentLength) {
      const byteLen = Buffer.byteLength(json, "utf8");
      output.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      output.write(`${json}\n`);
    }
  };

  const processBuffer = async () => {
    while (buffer.length > 0) {
      // Skip leading whitespace/newlines
      const strPreview = buffer.toString("utf8", 0, Math.min(buffer.length, 64));
      if (/^[\r\n\s]+$/.test(strPreview) && buffer.length <= 64) {
        buffer = Buffer.alloc(0);
        return;
      }

      const trimmedStart = buffer.toString("utf8", 0, Math.min(buffer.length, 32));
      if (/^Content-Length:/i.test(trimmedStart.trimStart())) {
        const sepIdx = buffer.indexOf("\r\n\r\n");
        if (sepIdx === -1) return;
        const headerText = buffer.toString("utf8", 0, sepIdx);
        const match = headerText.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          buffer = buffer.subarray(sepIdx + 4);
          continue;
        }
        const len = Number.parseInt(match[1], 10);
        const bodyStart = sepIdx + 4;
        if (buffer.length < bodyStart + len) return;
        const body = buffer.toString("utf8", bodyStart, bodyStart + len);
        buffer = buffer.subarray(bodyStart + len);
        let msg;
        try {
          msg = JSON.parse(body);
        } catch {
          writeResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, true);
          continue;
        }
        const resp = await handleMcpMessage(msg, { fetchImpl });
        if (resp) writeResponse(resp, true);
      } else {
        const nlIdx = buffer.indexOf("\n");
        if (nlIdx === -1) return;
        const line = buffer.toString("utf8", 0, nlIdx).trim();
        buffer = buffer.subarray(nlIdx + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          writeResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, false);
          continue;
        }
        const resp = await handleMcpMessage(msg, { fetchImpl });
        if (resp) writeResponse(resp, false);
      }
    }
  };

  let chain = Promise.resolve();
  input.on("data", (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    if (buffer.length + buf.length > MAX_MESSAGE_BYTES) {
      buffer = Buffer.alloc(0);
      writeResponse({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Message too large" } }, false);
      return;
    }
    buffer = Buffer.concat([buffer, buf]);
    chain = chain.then(processBuffer);
  });
}
