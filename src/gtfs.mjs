/**
 * Zero-dependency GTFS CSV/TSV parser and `node:sqlite` compiler.
 * Supports stops.txt, routes.txt, trips.txt, stop_times.txt, calendar.txt.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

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
 * Zero-dependency RFC-4180 CSV/TSV parser supporting quoted fields, escaped quotes,
 * embedded newlines, CRLF/LF, and UTF-8 BOM stripping.
 * @param {string} rawText
 * @param {{ delimiter?: string }} [options]
 * @returns {Array<Record<string, string>>}
 */
export function parseDelimited(rawText, options = {}) {
  if (typeof rawText !== "string") return [];
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  if (!text.trim()) return [];

  const delimiter = options.delimiter || detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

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
      if (row.length > 1 || row[0] !== "") {
        rows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (field !== "" || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") {
      rows.push(row);
    }
  }

  if (rows.length === 0) return [];
  const headers = rows[0].map((h) => h.trim());
  const records = [];
  for (let r = 1; r < rows.length; r++) {
    const vals = rows[r];
    if (vals.length === 1 && vals[0].trim() === "") continue;
    const obj = Object.create(null);
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      if (!key) continue;
      obj[key] = vals[c] !== undefined ? vals[c].trim() : "";
    }
    records.push({ ...obj });
  }
  return records;
}

function readGtfsTable(dirPath, filename) {
  const fullPath = path.join(dirPath, filename);
  if (!fs.existsSync(fullPath)) return null;
  const content = fs.readFileSync(fullPath, "utf8");
  return parseDelimited(content);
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

/**
 * Compiles a GTFS directory (`stops.txt`, `routes.txt`, `trips.txt`,
 * `stop_times.txt`, `calendar.txt`) into a `node:sqlite` database file.
 *
 * @param {string} dirPath
 * @param {string} sqlitePath
 * @returns {{ sqlitePath: string, tables: { stops: number, routes: number, trips: number, stop_times: number, calendar: number } }}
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

  const stopsRows = readGtfsTable(dirPath, "stops.txt");
  if (!stopsRows) {
    throw new Error(`Required GTFS file missing: ${path.join(dirPath, "stops.txt")}`);
  }
  const routesRows = readGtfsTable(dirPath, "routes.txt") ?? [];
  const tripsRows = readGtfsTable(dirPath, "trips.txt") ?? [];
  const stopTimesRows = readGtfsTable(dirPath, "stop_times.txt") ?? [];
  const calendarRows = readGtfsTable(dirPath, "calendar.txt") ?? [];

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

      CREATE TABLE stops (
        stop_id TEXT PRIMARY KEY,
        stop_code TEXT,
        stop_name TEXT NOT NULL,
        stop_lat REAL NOT NULL,
        stop_lon REAL NOT NULL,
        location_type INTEGER NOT NULL DEFAULT 0,
        parent_station TEXT,
        stop_timezone TEXT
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
    const insertStop = db.prepare(
      "INSERT OR REPLACE INTO stops (stop_id, stop_code, stop_name, stop_lat, stop_lon, location_type, parent_station, stop_timezone) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    );
    const insertRoute = db.prepare(
      "INSERT OR REPLACE INTO routes (route_id, agency_id, route_short_name, route_long_name, route_type, route_color) VALUES (?, ?, ?, ?, ?, ?)"
    );
    const insertCal = db.prepare(
      "INSERT OR REPLACE INTO calendar (service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    const insertTrip = db.prepare(
      "INSERT OR REPLACE INTO trips (trip_id, route_id, service_id, trip_headsign, direction_id) VALUES (?, ?, ?, ?, ?)"
    );
    const insertStopTime = db.prepare(
      "INSERT OR REPLACE INTO stop_times (trip_id, arrival_time, departure_time, departure_sec, stop_id, stop_sequence) VALUES (?, ?, ?, ?, ?, ?)"
    );

    const counts = { stops: 0, routes: 0, trips: 0, stop_times: 0, calendar: 0 };

    db.exec("BEGIN");
    try {
      for (const s of stopsRows) {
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
          s.stop_timezone || null
        );
        counts.stops++;
      }

      for (const r of routesRows) {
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

      for (const c of calendarRows) {
        if (!c.service_id) continue;
        insertCal.run(
          c.service_id,
          Number.parseInt(c.monday || "0", 10) ? 1 : 0,
          Number.parseInt(c.tuesday || "0", 10) ? 1 : 0,
          Number.parseInt(c.wednesday || "0", 10) ? 1 : 0,
          Number.parseInt(c.thursday || "0", 10) ? 1 : 0,
          Number.parseInt(c.friday || "0", 10) ? 1 : 0,
          Number.parseInt(c.saturday || "0", 10) ? 1 : 0,
          Number.parseInt(c.sunday || "0", 10) ? 1 : 0,
          c.start_date || "19700101",
          c.end_date || "20991231"
        );
        counts.calendar++;
      }

      for (const t of tripsRows) {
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

      for (const st of stopTimesRows) {
        if (!st.trip_id || !st.stop_id || !st.departure_time) continue;
        const seq = Number.parseInt(st.stop_sequence || "0", 10);
        if (!Number.isFinite(seq)) continue;
        const depSec = parseGtfsTimeSeconds(st.departure_time);
        insertStopTime.run(
          st.trip_id,
          st.arrival_time || st.departure_time,
          st.departure_time,
          depSec,
          st.stop_id,
          seq
        );
        counts.stop_times++;
      }

      insertMeta.run("schema", "open-transit-radar/gtfs-sqlite@1");
      insertMeta.run("imported_at", new Date().toISOString());
      insertMeta.run("source_dir", path.basename(path.resolve(dirPath)));
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    db.exec(`
      CREATE INDEX idx_stops_lat_lon ON stops (stop_lat, stop_lon);
      CREATE INDEX idx_stops_name ON stops (stop_name);
      CREATE INDEX idx_trips_route ON trips (route_id);
      CREATE INDEX idx_trips_service ON trips (service_id);
      CREATE INDEX idx_stop_times_stop_dep ON stop_times (stop_id, departure_sec);
    `);

    return {
      sqlitePath,
      tables: counts,
    };
  } finally {
    db.close();
  }
}

const WEEKDAY_COLUMNS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/**
 * Queries departures for a GTFS stop from an imported SQLite database.
 * @param {string} sqlitePath
 * @param {string} stopId
 * @param {{ at?: Date|string|number, limit?: number }} [options]
 */
export function querySqliteDepartures(sqlitePath, stopId, { at = new Date(), limit = 15 } = {}) {
  const refDate = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(refDate.getTime())) {
    throw new RangeError("Invalid 'at' timestamp");
  }
  const yyyy = String(refDate.getUTCFullYear()).padStart(4, "0");
  const mm = String(refDate.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(refDate.getUTCDate()).padStart(2, "0");
  const yyyymmdd = `${yyyy}${mm}${dd}`;
  const dayCol = WEEKDAY_COLUMNS[refDate.getUTCDay()];
  const refSec = refDate.getUTCHours() * 3600 + refDate.getUTCMinutes() * 60 + refDate.getUTCSeconds();

  const db = new DatabaseSync(sqlitePath, { open: true, readOnly: true });
  try {
    const stop = db.prepare("SELECT * FROM stops WHERE stop_id = ?").get(stopId);
    if (!stop) return { stop: null, departures: [] };

    const sql = `
      SELECT
        st.trip_id,
        st.departure_time,
        st.departure_sec,
        st.stop_sequence,
        t.route_id,
        t.trip_headsign,
        r.route_short_name,
        r.route_long_name,
        r.route_type
      FROM stop_times st
      JOIN trips t ON t.trip_id = st.trip_id
      LEFT JOIN routes r ON r.route_id = t.route_id
      LEFT JOIN calendar c ON c.service_id = t.service_id
      WHERE st.stop_id = ?
        AND (st.departure_sec IS NULL OR st.departure_sec >= ?)
        AND (
          c.service_id IS NULL
          OR (c.${dayCol} = 1 AND c.start_date <= ? AND c.end_date >= ?)
        )
      ORDER BY st.departure_sec ASC, st.departure_time ASC
      LIMIT ?
    `;
    const rows = db.prepare(sql).all(stopId, refSec, yyyymmdd, yyyymmdd, Math.max(1, Math.min(100, limit)));
    const dayStartMs = Date.UTC(refDate.getUTCFullYear(), refDate.getUTCMonth(), refDate.getUTCDate());
    const departures = rows.map((row) => {
      const sec = Number.isFinite(row.departure_sec) ? row.departure_sec : 0;
      const scheduledIso = new Date(dayStartMs + sec * 1000).toISOString();
      return {
        stopId,
        tripId: row.trip_id,
        lineId: row.route_id,
        line: row.route_short_name || row.route_long_name || row.route_id,
        mode: gtfsRouteTypeToMode(row.route_type),
        headsign: row.trip_headsign || row.route_long_name || "",
        scheduled: scheduledIso,
        scheduledLocal: row.departure_time.slice(0, 5),
        platform: null,
        source: "gtfs-sqlite",
        realtime: false,
      };
    });
    return { stop, departures };
  } finally {
    db.close();
  }
}
