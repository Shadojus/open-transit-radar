/**
 * Timezone helpers shared by the seed scheduler and the GTFS SQLite query.
 * Built on Intl only, so there is no bundled timezone database to keep current.
 */

const _dtfCache = new Map();

function getFormatter(tz) {
  let fmt = _dtfCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    _dtfCache.set(tz, fmt);
  }
  return fmt;
}

/** True when `tz` is an IANA zone name this runtime knows. */
export function isValidTimeZone(tz) {
  if (typeof tz !== "string" || !tz) return false;
  try {
    getFormatter(tz);
    return true;
  } catch {
    return false;
  }
}

/**
 * Wall-clock parts of an instant in a timezone.
 * @param {number} ms - epoch milliseconds
 * @param {string} tz - IANA zone name
 */
export function getLocalParts(ms, tz) {
  const map = Object.create(null);
  for (const p of getFormatter(tz).formatToParts(new Date(ms))) {
    if (p.type !== "literal") map[p.type] = Number.parseInt(p.value, 10);
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    // Some engines report midnight as hour 24
    hour: map.hour === 24 ? 0 : map.hour,
    minute: map.minute,
    second: map.second,
  };
}

/**
 * Epoch milliseconds of a local calendar day plus `totalSeconds` in a timezone.
 * `totalSeconds` may exceed a day (GTFS "25:10:00"), and DST changes are honoured.
 */
export function localDateTimeToUtcMs(year, month, day, totalSeconds, tz) {
  const guess = Date.UTC(year, month - 1, day, 0, 0, totalSeconds, 0);
  const offsetAt = (ms) => {
    const p = getLocalParts(ms, tz);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
  };
  let utcMs = guess - offsetAt(guess);
  utcMs = guess - offsetAt(utcMs);
  return utcMs;
}

/** Calendar day `deltaDays` after the given one, with its ISO weekday (1 = Monday .. 7 = Sunday). */
export function addDaysToYmd(year, month, day, deltaDays) {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const dow = d.getUTCDay();
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    isoWeekday: dow === 0 ? 7 : dow,
  };
}

/** "HH:MM" for a minute count, wrapped into one day. */
export function formatHm(totalMinutes) {
  const wrapped = ((Math.floor(totalMinutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(wrapped / 60)).padStart(2, "0")}:${String(wrapped % 60).padStart(2, "0")}`;
}
