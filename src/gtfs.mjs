/**
 * Zero-dependency GTFS CSV/TSV parser and `node:sqlite` compiler.
 * Supports agency.txt, stops.txt, routes.txt, trips.txt, stop_times.txt, calendar.txt
 * and calendar_dates.txt. Files are read in chunks, so nationwide feeds fit in memory.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { StringDecoder } from "node:string_decoder";
import { addDaysToYmd, formatHm, getLocalParts, isValidTimeZone, localDateTimeToUtcMs } from "./time.mjs";

const ROUTE_TYPE_TO_MODE = new Map([
  [0, "tram"],
  [1, "metro"],
  [2, "rail"],
  [3, "bus"],
  [4, "ferry"],
  [5, "tram"],
  [6, "gondola"],
  [7, "funicular"],
  [11, "bus"],
  [12, "rail"],
]);

/**
 * Maps standard and extended GTFS route_type integers to normalized mode strings.
 * @param {number|string} routeType
 * @returns {string}
 */
export function gtfsRouteTypeToMode(routeType) {
  const n = Number.parseInt(String(routeType ?? ""), 10);
  if (!Number.isFinite(n)) return "bus";
  if (ROUTE_TYPE_TO_MODE.has(n)) return ROUTE_TYPE_TO_MODE.get(n);
  if (n >= 100 && n < 200) return "rail";
  if (n >= 200 && n < 300) return "bus";
  if (n >= 400 && n < 500) return "metro";
  if (n >= 700 && n < 800) return "bus";
  if (n >= 900 && n < 1000) return "tram";
  if (n >= 1000 && n < 1100) return "ferry";
  return "bus";
}

/**
 * Parses a GTFS time string (`HH:MM:SS`, allowing `HH >= 24`) into total seconds.
 * @param {string} value
 * @returns {number|null}
 */
export function parseGtfsTimeSeconds(value) {
  if (typeof value !== "string") return null;
  const m = value.trim().match(/^(\d{1,3}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const h = Number.parseInt(m[1], 10);
  const min = Number.parseInt(m[2], 10);
  const sec = m[3] ? Number.parseInt(m[3], 10) : 0;
  if (min > 59 || sec > 59) return null;
  return h * 3600 + min * 60 + sec;
}

/**
 * Auto-detects comma vs tab delimiter from the first unquoted line.
 * @param {string} text
 * @returns {string}
 */
function detectDelimiter(text) {
  let inQuotes = false;
  let commas = 0;
  let tabs = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === "\n" || ch === "\r") break;
      if (ch === ",") commas++;
      else if (ch === "\t") tabs++;
    }
  }
  return tabs > commas ? "\t" : ",";
}

/**
 * Incremental RFC-4180 row parser: quoted fields, escaped quotes, embedded newlines,
 * CRLF/LF and a UTF-8 BOM. Feed it text with `push()` and finish with `end()`; both
 * return the rows completed so far as arrays of raw field strings.
 */
class RowParser {
  constructor(delimiter) {
    this.delimiter = delimiter || null;
    this.row = [];
    this.field = "";
    this.inQuotes = false;
    this.carry = "";
    this.started = false;
  }

  push(chunk) {
    return this.#consume(this.carry + chunk, false);
  }

  end() {
    const rows = this.#consume(this.carry, true);
    if (this.field !== "" || this.row.length > 0) {
      this.row.push(this.field);
      if (this.row.length > 1 || this.row[0] !== "") rows.push(this.row);
      this.row = [];
      this.field = "";
    }
    return rows;
  }

  #consume(input, final) {
    let text = input;
    this.carry = "";
    if (!this.started) {
      if (!text && !final) return [];
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      if (!this.delimiter) this.delimiter = detectDelimiter(text);
      this.started = true;
    }
    // A quote or CR at the very end needs the next character to be understood
    if (!final && text && (text.endsWith('"') || text.endsWith("\r"))) {
      this.carry = text.slice(-1);
      text = text.slice(0, -1);
    }

    const rows = [];
    const delimiter = this.delimiter;
    let { row, field, inQuotes } = this;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
        continue;
      }

      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field);
        field = "";
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(field);
        field = "";
        if (row.length > 1 || row[0] !== "") rows.push(row);
        row = [];
      } else {
        field += ch;
      }
    }
    this.row = row;
    this.field = field;
    this.inQuotes = inQuotes;
    return rows;
  }
}

/** Turns raw rows into records keyed by the header row. */
class RecordBuilder {
  constructor() {
    this.headers = null;
  }

  *build(rows) {
    for (const vals of rows) {
      if (!this.headers) {
        this.headers = vals.map((h) => h.trim());
        continue;
      }
      if (vals.length === 1 && vals[0].trim() === "") continue;
      const obj = {};
      for (let c = 0; c < this.headers.length; c++) {
        const key = this.headers[c];
        // "__proto__" as a column name must not reach the prototype
        if (!key || key === "__proto__") continue;
        obj[key] = vals[c] !== undefined ? vals[c].trim() : "";
      }
      yield obj;
    }
  }
}

/**
 * Zero-dependency RFC-4180 CSV/TSV parser supporting quoted fields, escaped quotes,
 * embedded newlines, CRLF/LF, and UTF-8 BOM stripping.
 * @param {string} rawText
 * @param {{ delimiter?: string }} [options]
 * @returns {Array<Record<string, string>>}
 */
export function parseDelimited(rawText, options = {}) {
  if (typeof rawText !== "string" || !rawText.trim()) return [];
  const parser = new RowParser(options.delimiter);
  const builder = new RecordBuilder();
  return [...builder.build(parser.push(rawText)), ...builder.build(parser.end())];
}

const READ_CHUNK_BYTES = 1 << 20;

/**
 * Streams the records of a CSV/TSV file without loading it whole.
 * @param {string} filePath
 * @returns {Generator<Record<string, string>>}
 */
export function* readDelimitedFile(filePath) {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    const decoder = new StringDecoder("utf8");
    const parser = new RowParser();
    const builder = new RecordBuilder();
    for (;;) {
      const n = fs.readSync(fd, buf, 0, READ_CHUNK_BYTES, null);
      if (n === 0) break;
      yield* builder.build(parser.push(decoder.write(buf.subarray(0, n))));
    }
    parser.push(decoder.end());
    yield* builder.build(parser.end());
  } finally {
    fs.closeSync(fd);
  }
}

/** Records of one GTFS table, or `null` when the feed does not contain the file. */
function gtfsTable(dirPath, filename) {
  const fullPath = path.join(dirPath, filename);
  return fs.existsSync(fullPath) ? readDelimitedFile(fullPath) : null;
}

/** Refuses to replace anything but an empty file or an existing SQLite database. */
function assertReplaceable(filePath) {
  const stat = fs.lstatSync(filePath);
  if (stat.isFile() && stat.size === 0) return;
  if (stat.isFile()) {
    const magic = Buffer.alloc(16);
    const fd = fs.openSync(filePath, "r");
    try {
      fs.readSync(fd, magic, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (magic.toString("latin1") === "SQLite format 3\0") return;
  }
  throw new Error(`Refusing to overwrite ${filePath}: not a SQLite database`);
}

const flag = (value) => (Number.parseInt(value || "0", 10) ? 1 : 0);
const GTFS_DATE = /^\d{8}$/;

/**
 * Compiles a GTFS directory (`agency.txt`, `stops.txt`, `routes.txt`, `trips.txt`,
 * `stop_times.txt`, `calendar.txt`, `calendar_dates.txt`) into a `node:sqlite` database file.
 * Only `stops.txt` is required.
 *
 * @param {string} dirPath
 * @param {string} sqlitePath
 * @returns {{ sqlitePath: string, timezone: string | null, tables: { agency: number, stops: number, routes: number, trips: number, stop_times: number, calendar: number, calendar_dates: number } }}
 */
export function importGtfsDirectory(dirPath, sqlitePath) {
  if (!dirPath || typeof dirPath !== "string") {
    throw new TypeError("dirPath must be a non-empty string");
  }
  if (!sqlitePath || typeof sqlitePath !== "string") {
    throw new TypeError("sqlitePath must be a non-empty string");
  }
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    throw new Error(`GTFS directory does not exist: ${dirPath}`);
  }
  if (!fs.existsSync(path.join(dirPath, "stops.txt"))) {
    throw new Error(`Required GTFS file missing: ${path.join(dirPath, "stops.txt")}`);
  }

  if (sqlitePath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(sqlitePath)), { recursive: true });
    if (fs.existsSync(sqlitePath)) {
      assertReplaceable(sqlitePath);
      fs.unlinkSync(sqlitePath);
    }
  }

  const db = new DatabaseSync(sqlitePath);
  try {
    db.exec(`
      PRAGMA journal_mode = OFF;
      PRAGMA synchronous = OFF;

      CREATE TABLE metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE agency (
        agency_id TEXT PRIMARY KEY,
        agency_name TEXT,
        agency_timezone TEXT
      );

      CREATE TABLE stops (
        stop_id TEXT PRIMARY KEY,
        stop_code TEXT,
        stop_name TEXT NOT NULL,
        stop_lat REAL NOT NULL,
        stop_lon REAL NOT NULL,
        location_type INTEGER NOT NULL DEFAULT 0,
        parent_station TEXT,
        stop_timezone TEXT,
        platform_code TEXT
      );

      CREATE TABLE routes (
        route_id TEXT PRIMARY KEY,
        agency_id TEXT,
        route_short_name TEXT,
        route_long_name TEXT,
        route_type INTEGER NOT NULL DEFAULT 3,
        route_color TEXT
      );

      CREATE TABLE calendar (
        service_id TEXT PRIMARY KEY,
        monday INTEGER NOT NULL DEFAULT 0,
        tuesday INTEGER NOT NULL DEFAULT 0,
        wednesday INTEGER NOT NULL DEFAULT 0,
        thursday INTEGER NOT NULL DEFAULT 0,
        friday INTEGER NOT NULL DEFAULT 0,
        saturday INTEGER NOT NULL DEFAULT 0,
        sunday INTEGER NOT NULL DEFAULT 0,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL
      );

      CREATE TABLE calendar_dates (
        service_id TEXT NOT NULL,
        date TEXT NOT NULL,
        exception_type INTEGER NOT NULL,
        PRIMARY KEY (service_id, date)
      ) WITHOUT ROWID;

      CREATE TABLE trips (
        trip_id TEXT PRIMARY KEY,
        route_id TEXT NOT NULL,
        service_id TEXT NOT NULL,
        trip_headsign TEXT,
        direction_id INTEGER
      );

      CREATE TABLE stop_times (
        trip_id TEXT NOT NULL,
        arrival_time TEXT,
        departure_time TEXT NOT NULL,
        departure_sec INTEGER,
        stop_id TEXT NOT NULL,
        stop_sequence INTEGER NOT NULL,
        PRIMARY KEY (trip_id, stop_sequence)
      );
    `);

    const insertMeta = db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)");
    const insertAgency = db.prepare(
      "INSERT OR REPLACE INTO agency (agency_id, agency_name, agency_timezone) VALUES (?, ?, ?)"
    );
    const insertStop = db.prepare(
      "INSERT OR REPLACE INTO stops (stop_id, stop_code, stop_name, stop_lat, stop_lon, location_type, parent_station, stop_timezone, platform_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    const insertRoute = db.prepare(
      "INSERT OR REPLACE INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color) VALUES (?, ?, ?, ?, ?, ?)"
    );
    const insertCal = db.prepare(
      "INSERT OR REPLACE INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    const insertCalDate = db.prepare(
      "INSERT OR REPLACE INTO calendar_dates (service_id, date, exception_type) VALUES (?, ?, ?)"
    );
    const insertTrip = db.prepare(
      "INSERT OR REPLACE INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id) VALUES (?, ?, ?, ?, ?)"
    );
    const insertStopTime = db.prepare(
      "INSERT OR REPLACE INTO stop_times (trip_id, arrival_time, departure_time, departure_sec, stop_id, stop_sequence) VALUES (?, ?, ?, ?, ?, ?)"
    );

    const counts = { agency: 0, stops: 0, routes: 0, trips: 0, stop_times: 0, calendar: 0, calendar_dates: 0 };
    let feedTimezone = null;

    db.exec("BEGIN");
    try {
      for (const a of gtfsTable(dirPath, "agency.txt") ?? []) {
        const tz = isValidTimeZone(a.agency_timezone) ? a.agency_timezone : null;
        // GTFS requires one timezone for all agencies of a feed
        if (tz && !feedTimezone) feedTimezone = tz;
        insertAgency.run(a.agency_id || "", a.agency_name || null, tz);
        counts.agency++;
      }

      for (const s of gtfsTable(dirPath, "stops.txt")) {
        if (!s.stop_id || !s.stop_name) continue;
        const lat = Number.parseFloat(s.stop_lat);
        const lon = Number.parseFloat(s.stop_lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        insertStop.run(
          s.stop_id,
          s.stop_code || null,
          s.stop_name,
          lat,
          lon,
          Number.parseInt(s.location_type || "0", 10) || 0,
          s.parent_station || null,
          isValidTimeZone(s.stop_timezone) ? s.stop_timezone : null,
          s.platform_code || null
        );
        counts.stops++;
      }

      for (const r of gtfsTable(dirPath, "routes.txt") ?? []) {
        if (!r.route_id) continue;
        insertRoute.run(
          r.route_id,
          r.agency_id || null,
          r.route_short_name || null,
          r.route_long_name || null,
          Number.parseInt(r.route_type || "3", 10) || 0,
          r.route_color || null
        );
        counts.routes++;
      }

      for (const c of gtfsTable(dirPath, "calendar.txt") ?? []) {
        if (!c.service_id) continue;
        insertCal.run(
          c.service_id,
          flag(c.monday),
          flag(c.tuesday),
          flag(c.wednesday),
          flag(c.thursday),
          flag(c.friday),
          flag(c.saturday),
          flag(c.sunday),
          c.start_date || "19700101",
          c.end_date || "20991231"
        );
        counts.calendar++;
      }

      for (const c of gtfsTable(dirPath, "calendar_dates.txt") ?? []) {
        const type = Number.parseInt(c.exception_type, 10);
        if (!c.service_id || !GTFS_DATE.test(c.date || "") || (type !== 1 && type !== 2)) continue;
        insertCalDate.run(c.service_id, c.date, type);
        counts.calendar_dates++;
      }

      for (const t of gtfsTable(dirPath, "trips.txt") ?? []) {
        if (!t.trip_id || !t.route_id) continue;
        const dir = t.direction_id !== undefined && t.direction_id !== "" ? Number.parseInt(t.direction_id, 10) : null;
        insertTrip.run(
          t.trip_id,
          t.route_id,
          t.service_id || "",
          t.trip_headsign || null,
          Number.isFinite(dir) ? dir : null
        );
        counts.trips++;
      }

      for (const st of gtfsTable(dirPath, "stop_times.txt") ?? []) {
        if (!st.trip_id || !st.stop_id || !st.departure_time) continue;
        const seq = Number.parseInt(st.stop_sequence || "0", 10);
        if (!Number.isFinite(seq)) continue;
        insertStopTime.run(
          st.trip_id,
          st.arrival_time || st.departure_time,
          st.departure_time,
          parseGtfsTimeSeconds(st.departure_time),
          st.stop_id,
          seq
        );
        counts.stop_times++;
      }

      insertMeta.run("schema", GTFS_SQLITE_SCHEMA);
      insertMeta.run("imported_at", new Date().toISOString());
      insertMeta.run("source_dir", path.basename(path.resolve(dirPath)));
      if (feedTimezone) insertMeta.run("timezone", feedTimezone);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    db.exec(`
      CREATE INDEX idx_stops_lat_lon ON stops (stop_lat, stop_lon);
      CREATE INDEX idx_stops_name ON stops (stop_name);
      CREATE INDEX idx_stops_parent ON stops (parent_station);
      CREATE INDEX idx_trips_route ON trips (route_id);
      CREATE INDEX idx_trips_service ON trips (service_id);
      CREATE INDEX idx_stop_times_stop_dep ON stop_times (stop_id, departure_sec);
    `);

    return {
      sqlitePath,
      timezone: feedTimezone,
      tables: counts,
    };
  } finally {
    db.close();
  }
}

export const GTFS_SQLITE_SCHEMA = "open-transit-radar/gtfs-sqlite@2";

const WEEKDAY_COLUMNS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const DAY_SECONDS = 86_400;

/**
 * Queries departures for a GTFS stop from an imported SQLite database.
 *
 * Times are read in the stop's timezone (`stop_timezone`, else the feed's agency timezone,
 * else UTC). Service days follow `calendar.txt` and `calendar_dates.txt`; trips that run past
 * midnight ("25:10:00") are found on the following morning. The board reaches to the end of
 * tomorrow's service day. A station (`location_type` 1) returns the departures of all its
 * platforms.
 *
 * @param {string} sqlitePath
 * @param {string} stopId
 * @param {{ at?: Date|string|number, limit?: number }} [options]
 */
export function querySqliteDepartures(sqlitePath, stopId, { at = new Date(), limit = 15 } = {}) {
  const refDate = at instanceof Date ? at : new Date(at ?? Date.now());
  if (Number.isNaN(refDate.getTime())) {
    throw new RangeError("Invalid 'at' timestamp");
  }
  const refMs = refDate.getTime();
  const n = Number(limit);
  const maxItems = Number.isFinite(n) && n > 0 ? Math.min(100, Math.floor(n)) : 15;

  const db = new DatabaseSync(sqlitePath, { open: true, readOnly: true });
  try {
    const stop = db.prepare("SELECT * FROM stops WHERE stop_id = ?").get(String(stopId));
    if (!stop) return { stop: null, timezone: null, departures: [] };

    // Databases written by earlier versions lack the newer tables and columns
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    const hasCalendarDates = tables.has("calendar_dates");
    const hasPlatform = db.prepare("SELECT 1 AS ok FROM pragma_table_info('stops') WHERE name = 'platform_code'").get();
    const feedTz = db.prepare("SELECT value FROM metadata WHERE key = 'timezone'").get()?.value;
    const tz = [stop.stop_timezone, feedTz].find(isValidTimeZone) ?? "UTC";

    const added = hasCalendarDates
      ? "EXISTS (SELECT 1 FROM calendar_dates cd WHERE cd.service_id = t.service_id AND cd.date = $date AND cd.exception_type = 1)"
      : "0";
    const notRemoved = hasCalendarDates
      ? "NOT EXISTS (SELECT 1 FROM calendar_dates cd WHERE cd.service_id = t.service_id AND cd.date = $date AND cd.exception_type = 2)"
      : "1";
    const unknownService = hasCalendarDates
      ? "NOT EXISTS (SELECT 1 FROM calendar c WHERE c.service_id = t.service_id) AND NOT EXISTS (SELECT 1 FROM calendar_dates cd WHERE cd.service_id = t.service_id)"
      : "NOT EXISTS (SELECT 1 FROM calendar c WHERE c.service_id = t.service_id)";

    const statements = WEEKDAY_COLUMNS.map((dayCol) =>
      db.prepare(`
        SELECT
          st.trip_id,
          st.departure_time,
          st.departure_sec,
          t.route_id,
          t.trip_headsign,
          r.route_short_name,
          r.route_long_name,
          r.route_type,
          ${hasPlatform ? "s.platform_code" : "NULL"} AS platform_code
        FROM stop_times st
        JOIN stops s ON s.stop_id = st.stop_id
        JOIN trips t ON t.trip_id = st.trip_id
        LEFT JOIN routes r ON r.route_id = t.route_id
        WHERE (s.stop_id = $stop OR s.parent_station = $stop)
          AND st.departure_sec >= $fromSec
          AND (
            ${added}
            OR (
              ${notRemoved}
              AND (
                EXISTS (
                  SELECT 1 FROM calendar c
                  WHERE c.service_id = t.service_id AND c.${dayCol} = 1 AND c.start_date <= $date AND c.end_date >= $date
                )
                OR (${unknownService})
              )
            )
          )
        ORDER BY st.departure_sec ASC, st.trip_id ASC
        LIMIT $limit
      `)
    );

    const local = getLocalParts(refMs, tz);
    const rows = [];
    // Yesterday's service day still runs after midnight; tomorrow's fills a late-evening board
    for (const dayDelta of [-1, 0, 1]) {
      const day = addDaysToYmd(local.year, local.month, local.day, dayDelta);
      // GTFS counts from "noon minus 12 h", which differs from midnight on DST change days
      const dayBaseMs = localDateTimeToUtcMs(day.year, day.month, day.day, 12 * 3600, tz) - 12 * 3600 * 1000;
      const date = `${String(day.year).padStart(4, "0")}${String(day.month).padStart(2, "0")}${String(day.day).padStart(2, "0")}`;
      const found = statements[day.isoWeekday - 1].all({
        $stop: String(stopId),
        $date: date,
        $fromSec: Math.max(0, Math.ceil((refMs - dayBaseMs) / 1000)),
        $limit: maxItems,
      });
      for (const row of found) rows.push({ row, ms: dayBaseMs + row.departure_sec * 1000 });
    }
    rows.sort((a, b) => a.ms - b.ms || String(a.row.trip_id).localeCompare(String(b.row.trip_id)));

    const departures = rows.slice(0, maxItems).map(({ row, ms }) => ({
      stopId: String(stopId),
      tripId: row.trip_id,
      lineId: row.route_id,
      line: row.route_short_name || row.route_long_name || row.route_id,
      mode: gtfsRouteTypeToMode(row.route_type),
      headsign: row.trip_headsign || row.route_long_name || "",
      scheduled: new Date(ms).toISOString(),
      scheduledLocal: formatHm(row.departure_sec / 60),
      platform: row.platform_code || null,
      source: "gtfs-sqlite",
      realtime: false,
    }));
    return { stop, timezone: tz, departures };
  } finally {
    db.close();
  }
}
