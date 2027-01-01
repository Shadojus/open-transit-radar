/**
 * Live departure adapters for Entur (Norway GraphQL Journey Planner v3, api.entur.io)
 * and Swiss public transport stationboard (transport.opendata.ch).
 * Enforces strict HTTPS host allowlist.
 */
import { formatHm } from "./time.mjs";

export const ALLOWED_LIVE_HOSTS = Object.freeze([
  "api.entur.io",
  "transport.opendata.ch",
]);

const ALLOWED_SET = new Set(ALLOWED_LIVE_HOSTS);

/**
 * Checks whether a URL is permitted by the live HTTPS allowlist.
 * Rejects non-HTTPS, credentials in URL, raw IPs, and non-allowlisted hostnames.
 * @param {string|URL} rawUrl
 * @returns {boolean}
 */
export function isAllowedLiveUrl(rawUrl) {
  try {
    const u = rawUrl instanceof URL ? rawUrl : new URL(String(rawUrl));
    if (u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== "443") return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_SET.has(host);
  } catch {
    return false;
  }
}

/**
 * Validates a live URL against ALLOWED_LIVE_HOSTS and throws if disallowed.
 * @param {string|URL} rawUrl
 * @returns {URL}
 */
export function assertAllowedLiveUrl(rawUrl) {
  if (!isAllowedLiveUrl(rawUrl)) {
    const err = new Error(`Live transit URL rejected by HTTPS allowlist: ${String(rawUrl)}`);
    err.code = "DISALLOWED_LIVE_URL";
    throw err;
  }
  return rawUrl instanceof URL ? rawUrl : new URL(String(rawUrl));
}

/** Maps Entur transport modes and Swiss train categories ("IC", "T", "BAT") to a mode. */
function normalizeMode(rawMode) {
  const m = String(rawMode || "").toLowerCase();
  if (m === "t" || m === "nft" || m.includes("tram") || m.includes("light")) return "tram";
  if (m === "m" || m.includes("metro") || m.includes("subway")) return "metro";
  if (m === "bat" || m === "fae" || m.includes("water") || m.includes("ferry") || m.includes("ship")) return "ferry";
  if (m === "b" || m === "nfb" || m === "nfo" || m.includes("bus") || m.includes("coach")) return "bus";
  if (m === "fun" || m.includes("funicular")) return "funicular";
  if (m === "gb" || m === "pb" || m === "lift" || m.includes("cableway") || m.includes("gondola")) return "gondola";
  return "rail";
}

const MAX_LIVE_BYTES = 5_000_000;
// C0/C1 control characters and bidi overrides have no place in a departure board.
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g;

/**
 * Normalizes free text from live upstreams to a bounded, printable single line.
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string}
 */
export function cleanText(value, max = 200) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).replace(UNSAFE_TEXT, " ").trim().slice(0, max);
}

/** Reads a JSON response body, giving up once it exceeds MAX_LIVE_BYTES. */
export async function readBoundedJson(res) {
  const reader = res.body?.getReader?.();
  if (!reader) return await res.json();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_LIVE_BYTES) {
      reader.cancel().catch(() => {});
      throw new Error("Live upstream response too large");
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
}

function shiftHm(hm, minutes) {
  const [h, m] = hm.split(":").map(Number);
  return formatHm(h * 60 + m + minutes);
}

function toUtcIso(rawIso) {
  if (!rawIso) return null;
  const d = new Date(rawIso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** "HH:MM" as printed in an upstream timestamp, which both upstreams give in station-local time. */
function toLocalHm(rawIso) {
  if (typeof rawIso === "string") {
    const m = rawIso.match(/T(\d{2}:\d{2})/);
    if (m) return m[1];
  }
  return null;
}

/** One departure row. Rows without any usable time are dropped rather than given an invented one. */
function liveRow({ scheduled, expected, scheduledLocal, expectedLocal, delaySec, ...rest }) {
  const sched = scheduled || expected;
  if (!sched) return null;
  const exp = expected || scheduled;
  const schedLocal = scheduledLocal || expectedLocal || "";
  return {
    ...rest,
    scheduled: sched,
    expected: exp,
    scheduledLocal: schedLocal,
    expectedLocal: expectedLocal || schedLocal,
    delaySec: Number.isFinite(delaySec) ? delaySec : Math.round((new Date(exp).getTime() - new Date(sched).getTime()) / 1000),
  };
}

async function fetchJsonWithTimeout(url, init, fetchImpl, timeoutMs) {
  const validated = assertAllowedLiveUrl(url);
  if (typeof fetchImpl !== "function") {
    throw new Error("No fetch implementation available for live departures");
  }
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(validated.toString(), {
      ...init,
      // The allowlist only covers the first URL, so never follow a redirect.
      redirect: "error",
      signal: controller ? controller.signal : undefined,
    });
    if (!res || !res.ok) {
      throw new Error(`Live upstream returned HTTP ${res ? res.status : "unknown"}`);
    }
    return await readBoundedJson(res);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const ENTUR_QUERY = `
query StopDepartures($id: String!, $limit: Int!) {
  stopPlace(id: $id) {
    id
    name
    estimatedCalls(numberOfDepartures: $limit) {
      realtime
      aimedDepartureTime
      expectedDepartureTime
      destinationDisplay { frontText }
      quay { publicCode }
      serviceJourney {
        line {
          id
          publicCode
          transportMode
        }
      }
    }
  }
}`.trim();

/**
 * Fetches live departures from Entur Journey Planner v3 GraphQL API (Norway).
 * @param {string} enturStopPlaceId - e.g. `NSR:StopPlace:59872`
 * @param {{ stopId?: string, limit?: number, fetchImpl?: typeof fetch, clientName?: string, timeoutMs?: number }} [options]
 */
export async function fetchEnturDepartures(
  enturStopPlaceId,
  {
    stopId = enturStopPlaceId,
    limit = 15,
    fetchImpl = globalThis.fetch,
    clientName = "shadojus-open-transit-radar",
    timeoutMs = 15000,
  } = {}
) {
  const url = "https://api.entur.io/journey-planner/v3/graphql";
  const payload = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "ET-Client-Name": clientName,
      },
      body: JSON.stringify({
        query: ENTUR_QUERY,
        variables: { id: enturStopPlaceId, limit: Math.max(1, Math.min(50, limit)) },
      }),
    },
    fetchImpl,
    timeoutMs
  );

  const calls = payload?.data?.stopPlace?.estimatedCalls;
  if (!Array.isArray(calls)) {
    throw new Error("Entur response missing estimatedCalls");
  }

  return calls
    .slice(0, limit)
    .map((call) => {
      const lineObj = call?.serviceJourney?.line || {};
      return liveRow({
        stopId,
        lineId: cleanText(lineObj.id) || cleanText(lineObj.publicCode) || "entur",
        line: cleanText(lineObj.publicCode) || cleanText(lineObj.id) || "—",
        mode: normalizeMode(lineObj.transportMode),
        headsign: cleanText(call?.destinationDisplay?.frontText),
        scheduled: toUtcIso(call?.aimedDepartureTime),
        expected: toUtcIso(call?.expectedDepartureTime),
        scheduledLocal: toLocalHm(call?.aimedDepartureTime),
        expectedLocal: toLocalHm(call?.expectedDepartureTime),
        platform: cleanText(call?.quay?.publicCode, 40) || null,
        source: "entur-graphql",
        realtime: Boolean(call?.realtime),
      });
    })
    .filter(Boolean);
}

/**
 * Fetches live departures from Swiss transport.opendata.ch stationboard API.
 * @param {string} uicOrStation - e.g. `8503000` (Zürich HB)
 * @param {{ stopId?: string, limit?: number, fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 */
export async function fetchSwissStationboard(
  uicOrStation,
  {
    stopId = uicOrStation,
    limit = 15,
    fetchImpl = globalThis.fetch,
    timeoutMs = 15000,
  } = {}
) {
  const params = new URLSearchParams({
    id: String(uicOrStation),
    limit: String(Math.max(1, Math.min(50, limit))),
  });
  const url = `https://transport.opendata.ch/v1/stationboard?${params.toString()}`;
  const payload = await fetchJsonWithTimeout(
    url,
    {
      method: "GET",
      headers: { Accept: "application/json" },
    },
    fetchImpl,
    timeoutMs
  );

  const board = payload?.stationboard;
  if (!Array.isArray(board)) {
    throw new Error("OpenTransportData/stationboard response missing stationboard array");
  }

  return board
    .slice(0, limit)
    .map((item) => {
      const depRaw = item?.stop?.departure;
      const progRaw = item?.stop?.prognosis?.departure;
      const scheduled = toUtcIso(depRaw);
      const expectedProg = toUtcIso(progRaw);
      const delayMin = typeof item?.stop?.delay === "number" && Number.isFinite(item.stop.delay) ? item.stop.delay : null;
      // The API often reports a delay in minutes without a forecast time
      const shiftedMs = !expectedProg && scheduled && delayMin ? new Date(scheduled).getTime() + delayMin * 60_000 : NaN;
      const shifted = Number.isFinite(shiftedMs) && Math.abs(shiftedMs) <= 8.64e15 ? new Date(shiftedMs) : null;
      const scheduledLocal = toLocalHm(depRaw);
      const cat = cleanText(item?.category);
      const num = cleanText(item?.number);
      const name = cleanText(item?.name);
      const line = [cat, num].filter(Boolean).join(" ") || name || "—";
      return liveRow({
        stopId,
        lineId: name || line,
        line,
        mode: normalizeMode(cat),
        headsign: cleanText(item?.to),
        scheduled,
        expected: expectedProg || (shifted ? shifted.toISOString() : null),
        scheduledLocal,
        expectedLocal: toLocalHm(progRaw) || (shifted && scheduledLocal ? shiftHm(scheduledLocal, delayMin) : null),
        delaySec: expectedProg || shifted || delayMin === 0 ? (delayMin !== null ? delayMin * 60 : undefined) : undefined,
        platform: cleanText(item?.stop?.prognosis?.platform, 40) || cleanText(item?.stop?.platform, 40) || null,
        source: "opentransportdata-ch",
        realtime: Boolean(expectedProg || delayMin !== null),
      });
    })
    .filter(Boolean);
}
