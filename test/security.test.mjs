import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fetchSwissStationboard, importGtfsDirectory, listWorldFeeds, searchStops, searchWorldStations } from "../src/index.mjs";
import { MCP_TOOLS, startMcpStdio } from "../src/mcp.mjs";
import { createTransitServer } from "../src/server.mjs";

const board = (to = "Bern") => ({
  stationboard: [{ category: "IC", number: "1", to, stop: { departure: "2026-06-01T10:00:00+0200", platform: "7" } }],
});

async function withServer(options, run) {
  const server = createTransitServer(options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const get = (urlPath, headers = {}) =>
    new Promise((resolve, reject) => {
      http
        .get({ host: "127.0.0.1", port, path: urlPath, headers, agent: false }, (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, json: JSON.parse(body) }));
        })
        .on("error", reject);
    });
  try {
    await run(get);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("malformed requests get a 400 and the server keeps running", async () => {
  await withServer({}, async (get) => {
    assert.equal((await get("/v1/stops/%ZZ/departures")).status, 400);
    assert.equal((await get("/openapi.json", { Host: 'a"/><b' })).status, 400);
    assert.equal((await get("/health", { Host: "radar_app:8787" })).status, 200);
    assert.equal((await get("/health", { Host: "[::1]:8787" })).status, 200);
  });
});

test("a forged X-Forwarded-For prefix does not bypass the rate limit", async () => {
  await withServer({ trustProxy: true, rateLimitMax: 2 }, async (get) => {
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await get("/health", { "X-Forwarded-For": `198.51.100.${i}, 203.0.113.9` })).status);
    }
    assert.deepEqual(statuses, [200, 200, 429]);
    assert.equal((await get("/health", { "X-Forwarded-For": "203.0.113.10" })).status, 200);
  });
});

test("identical live requests share one upstream call and failures are not cached", async () => {
  let calls = 0;
  let fail = true;
  const fetchImpl = async () => {
    calls++;
    if (fail) return { ok: false, status: 503 };
    return { ok: true, status: 200, json: async () => board() };
  };
  await withServer({ fetchImpl }, async (get) => {
    const url = "/v1/stops/ch-zrh-hb/departures?live=1";
    assert.equal((await get(url)).json.fallback, true);
    fail = false;
    const results = await Promise.all([get(url), get(url), get(url)]);
    assert.ok(results.every((r) => r.json.isLive && r.json.departures[0].headsign === "Bern"));
    assert.equal(calls, 2);
  });
});

test("live adapters refuse redirects, oversized bodies, and control characters", async () => {
  let init;
  const rows = await fetchSwissStationboard("8503000", {
    fetchImpl: async (_url, i) => {
      init = i;
      return new Response(JSON.stringify(board("Be\u001b[31mrn\u202e")));
    },
  });
  assert.equal(init.redirect, "error");
  assert.equal(rows[0].headsign, "Be [31mrn");

  await assert.rejects(
    fetchSwissStationboard("8503000", { fetchImpl: async () => new Response(" ".repeat(5_000_001)) }),
    /too large/
  );
});

test("import-gtfs only replaces SQLite databases", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "otr-sec-"));
  try {
    fs.writeFileSync(path.join(dir, "stops.txt"), "stop_id,stop_name,stop_lat,stop_lon\nA,Alpha,1,2\n");
    const notes = path.join(dir, "notes.txt");
    fs.writeFileSync(notes, "keep me");
    assert.throws(() => importGtfsDirectory(dir, notes), /Refusing to overwrite/);
    assert.equal(fs.readFileSync(notes, "utf8"), "keep me");

    const db = path.join(dir, "t.sqlite");
    importGtfsDirectory(dir, db);
    assert.equal(importGtfsDirectory(dir, db).tables.stops, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP tools take no paths or URLs, and an oversized message does not stop the server", async () => {
  const params = MCP_TOOLS.flatMap((t) => Object.keys(t.inputSchema.properties));
  assert.deepEqual(params.filter((p) => /path|file|url|dir|sql|command/i.test(p)), []);

  const input = new PassThrough();
  const output = new PassThrough();
  startMcpStdio({ input, output });
  let text = "";
  output.on("data", (c) => (text += c));
  input.write("x".repeat(10_000_001));
  await new Promise((resolve) => setTimeout(resolve, 100));
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" })}\n`);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const replies = text.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(replies[0].error.message, "Message too large");
  assert.deepEqual(replies.at(-1), { jsonrpc: "2.0", id: 7, result: {} });
});

test("overlong search text is cut before it is matched against every row", () => {
  const tail = "\uFDFA".repeat(200_000);
  assert.deepEqual(searchStops("zurich".padEnd(100) + tail), searchStops("zurich"));
  assert.deepEqual(searchWorldStations("zurich".padEnd(100) + tail), searchWorldStations("zurich"));
  assert.deepEqual(listWorldFeeds({ q: "zurich".padEnd(100) + tail }), listWorldFeeds({ q: "zurich" }));
});
