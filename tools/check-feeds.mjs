#!/usr/bin/env node
/**
 * Checks that the curated feed links in tools/catalog.mjs still answer.
 * Developer tool for keeping the directory current; never loaded by the library.
 *
 *   node tools/check-feeds.mjs [--timeout-ms 20000]
 *
 * Exit code 1 when a link is dead. A 401 or 403 counts as alive for feeds that need a key.
 */
import { FEEDS } from "./catalog.mjs";

const idx = process.argv.indexOf("--timeout-ms");
const timeoutMs = idx !== -1 ? Number(process.argv[idx + 1]) || 20_000 : 20_000;

async function probe(url) {
  try {
    // A range request keeps large archives from being downloaded
    const res = await fetch(url, {
      headers: { Range: "bytes=0-0", Accept: "*/*", "User-Agent": "open-transit-radar-link-check" },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.body?.cancel();
    return { status: res.status, finalUrl: res.url };
  } catch (err) {
    return { status: 0, error: err?.cause?.code || err?.name || String(err) };
  }
}

let dead = 0;
for (const [id, , , , , , , url, , authRequired] of FEEDS) {
  const r = await probe(url);
  const alive = (r.status >= 200 && r.status < 400) || ((r.status === 401 || r.status === 403 || r.status === 405) && (authRequired || /\/graphql$/.test(url)));
  if (!alive) dead++;
  const moved = r.finalUrl && r.finalUrl !== url ? ` -> ${r.finalUrl}` : "";
  console.log(`${alive ? "ok  " : "DEAD"} ${String(r.status || r.error).padEnd(12)} ${id.padEnd(28)} ${url}${moved}`);
}
console.log(`${FEEDS.length - dead} of ${FEEDS.length} links answer`);
process.exitCode = dead ? 1 : 0;
