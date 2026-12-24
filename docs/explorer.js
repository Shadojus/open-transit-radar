(() => {
  'use strict';

  const MODES = ['rail', 'metro', 'tram', 'bus', 'ferry'];
  const MODE_COLORS = {
    rail: '#FFB000',
    metro: '#00F0FF',
    tram: '#10B981',
    bus: '#c084fc',
    ferry: '#60a5fa'
  };

  // Fallback fixture matching open-transit-radar/seed@1 if transit.json is not yet present
  const FIXTURE = {
    schema: 'open-transit-radar/seed@1',
    generatedAt: '2026-01-01T00:00:00Z',
    license: 'MIT',
    stops: [
      { id: 'de-ber-hbf', name: 'Berlin Hauptbahnhof', city: 'Berlin', country: 'DE', lat: 52.525, lng: 13.369, modes: ['rail', 'metro', 'tram', 'bus'], tz: 'Europe/Berlin' },
      { id: 'ch-zrh-hb', name: 'Zürich HB', city: 'Zürich', country: 'CH', lat: 47.378, lng: 8.540, modes: ['rail', 'tram', 'bus'], tz: 'Europe/Zurich', uic: '8503000' },
      { id: 'no-osl-s', name: 'Oslo S', city: 'Oslo', country: 'NO', lat: 59.911, lng: 10.752, modes: ['rail', 'metro', 'tram', 'bus'], tz: 'Europe/Oslo', entur: 'NSR:StopPlace:59872' },
      { id: 'jp-tyo-stn', name: 'Tokyo Station', city: 'Tokyo', country: 'JP', lat: 35.681, lng: 139.767, modes: ['rail', 'metro', 'bus'], tz: 'Asia/Tokyo' },
      { id: 'us-nyc-gct', name: 'Grand Central Terminal', city: 'New York', country: 'US', lat: 40.753, lng: -73.977, modes: ['rail', 'metro'], tz: 'America/New_York' }
    ],
    lines: [
      { id: 'de-ice-100', short: 'ICE 100', mode: 'rail', agency: 'DB', country: 'DE', headsign: 'München Hbf', days: [1, 2, 3, 4, 5, 6, 7], first: '05:00', last: '23:00', headwayMin: 30, stops: [{ id: 'de-ber-hbf', offsetMin: 0 }] },
      { id: 'de-s5', short: 'S5', mode: 'metro', agency: 'S-Bahn Berlin', country: 'DE', headsign: 'Strausberg Nord', days: [1, 2, 3, 4, 5, 6, 7], first: '04:30', last: '23:50', headwayMin: 10, stops: [{ id: 'de-ber-hbf', offsetMin: 0 }] },
      { id: 'ch-ic1', short: 'IC 1', mode: 'rail', agency: 'SBB', country: 'CH', headsign: 'Genève-Aéroport', days: [1, 2, 3, 4, 5, 6, 7], first: '05:30', last: '23:30', headwayMin: 30, stops: [{ id: 'ch-zrh-hb', offsetMin: 0 }] },
      { id: 'no-fly1', short: 'FLY1', mode: 'rail', agency: 'Flytoget', country: 'NO', headsign: 'Oslo Lufthavn', days: [1, 2, 3, 4, 5, 6, 7], first: '04:40', last: '23:40', headwayMin: 10, stops: [{ id: 'no-osl-s', offsetMin: 0 }] },
      { id: 'jp-yamanote', short: 'JY', mode: 'metro', agency: 'JR East', country: 'JP', headsign: 'Shinjuku / Ikebukuro', days: [1, 2, 3, 4, 5, 6, 7], first: '04:30', last: '23:55', headwayMin: 4, stops: [{ id: 'jp-tyo-stn', offsetMin: 0 }] },
      { id: 'us-mnr-hud', short: 'HUD', mode: 'rail', agency: 'Metro-North', country: 'US', headsign: 'Poughkeepsie', days: [1, 2, 3, 4, 5, 6, 7], first: '05:20', last: '23:50', headwayMin: 30, stops: [{ id: 'us-nyc-gct', offsetMin: 0 }] }
    ],
    feeds: [
      { id: 'ch-opendata', name: 'Swiss Open Transport Data', country: 'CH', provider: 'opentransportdata.swiss', license: 'Open Data CH', format: 'GTFS', realtime: true, url: 'https://opentransportdata.swiss/', urlKind: 'portal', authRequired: false },
      { id: 'no-entur', name: 'Entur National Registry', country: 'NO', provider: 'Entur', license: 'NLOD-2.0', format: 'NeTEx/SIRI', realtime: true, url: 'https://developer.entur.org/', urlKind: 'api', authRequired: false }
    ]
  };

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371.0088;
    const toRad = d => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function nearestStops(stop, allStops, count = 5) {
    return allStops
      .filter(s => s.id !== stop.id)
      .map(s => ({ stop: s, km: haversineKm(stop.lat, stop.lng, s.lat, s.lng) }))
      .sort((a, b) => a.km - b.km)
      .slice(0, count);
  }

  function parseHHMM(str) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim());
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  const DOW_MAP = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

  function getLocalParts(date, tz) {
    const opts = {
      timeZone: tz || 'UTC',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    };
    let parts;
    try {
      parts = new Intl.DateTimeFormat('en-US', opts).formatToParts(date);
    } catch {
      parts = new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' }).formatToParts(date);
    }
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    const hour = Number(map.hour) % 24;
    const minute = Number(map.minute);
    const dow = DOW_MAP[map.weekday] || 1;
    return { hour, minute, dow, nowMin: hour * 60 + minute };
  }

  function formatTimeInTz(isoOrDate, tz) {
    const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
    if (Number.isNaN(d.getTime())) return '--:--';
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz || 'UTC',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).formatToParts(d);
      let h = '00', m = '00';
      for (const p of parts) {
        if (p.type === 'hour') h = p.value === '24' ? '00' : p.value;
        if (p.type === 'minute') m = p.value;
      }
      return `${h}:${m}`;
    } catch {
      return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
    }
  }

  function computeScheduledDepartures(stop, lines, nowDate = new Date(), limit = 12) {
    if (!stop || !Array.isArray(lines)) return [];
    const { dow: todayDow, nowMin } = getLocalParts(nowDate, stop.tz);
    const results = [];

    for (const line of lines) {
      if (!Array.isArray(line.stops)) continue;
      const stopEntry = line.stops.find(s => s.id === stop.id);
      if (!stopEntry) continue;

      const firstMin = parseHHMM(line.first);
      const lastMin = parseHHMM(line.last);
      const headway = Math.max(1, Number(line.headwayMin) || 30);
      if (firstMin === null || lastMin === null) continue;

      const endMin = lastMin < firstMin ? lastMin + 1440 : lastMin;
      const offset = Number(stopEntry.offsetMin) || 0;
      const days = Array.isArray(line.days) && line.days.length ? line.days : [1, 2, 3, 4, 5, 6, 7];

      for (const dayOffset of [-1, 0, 1]) {
        const dow = ((todayDow - 1 + dayOffset + 7) % 7) + 1;
        if (!days.includes(dow)) continue;

        for (let t = firstMin; t <= endMin; t += headway) {
          const depMin = dayOffset * 1440 + t + offset;
          if (depMin >= nowMin && depMin < nowMin + 1440) {
            const mod = ((depMin % 1440) + 1440) % 1440;
            const hh = Math.floor(mod / 60);
            const mm = mod % 60;
            results.push({
              sortMin: depMin,
              time: `${pad2(hh)}:${pad2(mm)}`,
              line: String(line.short || line.id || '—'),
              headsign: String(line.headsign || '—'),
              mode: MODES.includes(line.mode) ? line.mode : 'rail',
              status: 'SCHEDULE'
            });
          }
        }
      }
    }

    results.sort((a, b) => a.sortMin - b.sortMin || a.line.localeCompare(b.line));
    return results.slice(0, limit);
  }

  function mapOpendataMode(cat) {
    const c = String(cat || '').toUpperCase();
    if (c === 'T' || c.startsWith('TRAM')) return 'tram';
    if (c === 'B' || c === 'BUS' || c === 'NFB' || c === 'NFO') return 'bus';
    if (c === 'BAT' || c === 'F' || c === 'SHIP') return 'ferry';
    if (c === 'M' || c === 'METRO') return 'metro';
    return 'rail';
  }

  function normalizeOpendataCh(payload, tz) {
    const list = payload && Array.isArray(payload.stationboard) ? payload.stationboard : [];
    return list.slice(0, 12).map(it => {
      const planned = it.stop && it.stop.departure;
      const delayMin = Math.max(0, Number(it.stop && it.stop.delay) || 0);
      const depIso = (it.stop && it.stop.prognosis && it.stop.prognosis.departure)
        || (planned && delayMin ? new Date(new Date(planned).getTime() + delayMin * 60000) : planned);
      const platform = it.stop && ((it.stop.prognosis && it.stop.prognosis.platform) || it.stop.platform);
      const plat = platform ? ` · Pl ${platform}` : '';
      const lineStr = [it.category, it.number].filter(Boolean).join(' ').trim() || it.name || '—';
      return {
        time: formatTimeInTz(depIso, tz),
        line: lineStr.slice(0, 10),
        headsign: `${it.to || '—'}${plat}`,
        mode: mapOpendataMode(it.category),
        delayMin,
        status: 'LIVE'
      };
    });
  }

  function mapEnturMode(mode) {
    const m = String(mode || '').toLowerCase();
    if (m === 'metro') return 'metro';
    if (m === 'tram') return 'tram';
    if (m === 'bus' || m === 'coach') return 'bus';
    if (m === 'water' || m === 'ferry') return 'ferry';
    return 'rail';
  }

  function normalizeEntur(payload, tz) {
    const calls =
      payload &&
      payload.data &&
      payload.data.stopPlace &&
      Array.isArray(payload.data.stopPlace.estimatedCalls)
        ? payload.data.stopPlace.estimatedCalls
        : [];
    return calls.slice(0, 12).map(c => {
      const lineObj = c.serviceJourney && c.serviceJourney.line;
      const delay = Math.round((new Date(c.expectedDepartureTime) - new Date(c.aimedDepartureTime)) / 60000);
      return {
        time: formatTimeInTz(c.expectedDepartureTime || c.aimedDepartureTime, tz),
        line: String((lineObj && lineObj.publicCode) || '—').slice(0, 10),
        headsign: String((c.destinationDisplay && c.destinationDisplay.frontText) || '—'),
        mode: mapEnturMode(lineObj && lineObj.transportMode),
        delayMin: delay > 0 ? delay : 0,
        status: 'LIVE'
      };
    });
  }

  // Diacritic-insensitive: "zurich" finds "Zürich HB"
  function foldText(str) {
    return String(str || '').normalize('NFKD').replace(/\p{Diacritic}/gu, '').replace(/ß/g, 'ss').toLowerCase().trim();
  }

  // Search text: no accents or punctuation, "Hauptbahnhof" equals "Hbf"
  function searchText(value) {
    return String(value || '').normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLowerCase()
      .replace(/ß/g, 'ss').replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/ł/g, 'l').replace(/['’]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/hauptbahnhof/g, 'hbf').trim();
  }

  // Spelled-out umlauts: "Köln" -> "Koeln"
  function expandUmlauts(value) {
    return String(value || '').normalize('NFC')
      .replace(/[äæÄÆ]/g, 'ae').replace(/[öøÖØ]/g, 'oe').replace(/[üÜ]/g, 'ue').replace(/[åÅ]/g, 'aa');
  }

  const CITY_ALIASES = {
    munich: 'munchen', cologne: 'koln', nuremberg: 'nurnberg', vienna: 'wien', geneva: 'geneve', genf: 'geneve',
    rome: 'roma', rom: 'roma', milan: 'milano', mailand: 'milano', venice: 'venezia', venedig: 'venezia',
    florence: 'firenze', florenz: 'firenze', naples: 'napoli', neapel: 'napoli', turin: 'torino',
    prague: 'praha', prag: 'praha', warsaw: 'warszawa', warschau: 'warszawa', brussels: 'bruxelles', brussel: 'bruxelles',
    antwerp: 'antwerpen', copenhagen: 'kobenhavn', kopenhagen: 'kobenhavn', gothenburg: 'goteborg',
    lisbon: 'lisboa', lissabon: 'lisboa', seville: 'sevilla', cracow: 'krakow', krakau: 'krakow'
  };

  /** True when every word of the query starts a word of the text, whatever the spelling variant. */
  function matchesWords(text, query) {
    const tokens = searchText(query).split(' ').filter(Boolean);
    if (!tokens.length) return false;
    const words = `${searchText(text)} ${searchText(expandUmlauts(text))}`.split(' ');
    return tokens.every((t) => words.some((w) => w.startsWith(t) || (Object.hasOwn(CITY_ALIASES, t) && w.startsWith(CITY_ALIASES[t]))));
  }

  function filterStops(stops, { query = '', country = '', modes = MODES } = {}) {
    const q = foldText(query);
    const modeSet = new Set(modes);
    return stops.filter(s => {
      if (country && s.country !== country) return false;
      if (!(s.modes || []).some(m => modeSet.has(m))) return false;
      if (q) {
        const hay = foldText(`${s.name} ${s.city} ${s.country} ${s.id}`);
        if (!hay.includes(q) && !matchesWords(`${s.name} ${s.city}`, query)) return false;
      }
      return true;
    });
  }

  // Enter in the search field: a name or city that starts with the query wins over a mere mention
  function bestMatch(stops, query) {
    const q = searchText(query);
    return stops.find(s => searchText(s.name).startsWith(q)) || stops.find(s => searchText(s.city).startsWith(q)) || stops[0];
  }

  function filterFeeds(feeds, { query = '', country = '', format = '', license = '', realtimeOnly = false } = {}) {
    const q = foldText(query);
    return feeds.filter(f => {
      if (country && f.country !== country) return false;
      if (format && f.format !== format) return false;
      if (license && f.license !== license) return false;
      if (realtimeOnly && !f.realtime) return false;
      if (q) {
        const hay = foldText(`${f.name} ${f.provider} ${f.country} ${f.format} ${f.license}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  // --- Map camera (pure): 720x360 world, view box {x, y, w, h} ---
  const WORLD_W = 720;
  const WORLD_H = 360;
  const MIN_VIEW_W = 18;

  function clampView({ x, y, w }) {
    const nw = Math.min(WORLD_W, Math.max(MIN_VIEW_W, w));
    const nh = nw / 2;
    return {
      x: Math.min(WORLD_W - nw, Math.max(0, x)),
      y: Math.min(WORLD_H - nh, Math.max(0, y)),
      w: nw,
      h: nh
    };
  }

  // Zoom so that the world point (cx, cy) keeps its place on screen
  function zoomView(vb, factor, cx = vb.x + vb.w / 2, cy = vb.y + vb.h / 2) {
    const w = Math.min(WORLD_W, Math.max(MIN_VIEW_W, vb.w * factor));
    const k = w / vb.w;
    return clampView({ x: cx - (cx - vb.x) * k, y: cy - (cy - vb.y) * k, w });
  }

  function isSafeHttpUrl(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' || u.protocol === 'http:';
    } catch {
      return false;
    }
  }

  // Live sources: Entur for Norway, the Swiss stationboard for Swiss stops (a UIC code alone is not enough)
  function liveSource(stop) {
    if (stop && stop.entur) return 'entur';
    if (stop && stop.uic && stop.country === 'CH') return 'ch';
    return null;
  }

  async function fetchLiveDepartures(stop, fetchImpl = typeof fetch === 'function' ? fetch : null) {
    const source = liveSource(stop);
    if (!fetchImpl || !source) return null;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 10000) : null;
    try {
      if (source === 'ch') {
        const url = `https://transport.opendata.ch/v1/stationboard?id=${encodeURIComponent(stop.uic)}&limit=12`;
        const res = await fetchImpl(url, { signal: ctrl ? ctrl.signal : undefined });
        if (!res.ok) return null;
        const json = await res.json();
        const rows = normalizeOpendataCh(json, stop.tz);
        return rows.length ? { source: 'LIVE (opendata.ch)', rows } : null;
      }
      if (source === 'entur') {
        const safeId = String(stop.entur).replace(/[^A-Za-z0-9:_-]/g, '');
        const query = `{ stopPlace(id:"${safeId}") { estimatedCalls(numberOfDepartures:12){ aimedDepartureTime expectedDepartureTime destinationDisplay{frontText} serviceJourney{line{publicCode transportMode}} } } }`;
        const res = await fetchImpl('https://api.entur.io/journey-planner/v3/graphql', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'ET-Client-Name': 'shadojus-open-transit-radar'
          },
          body: JSON.stringify({ query }),
          signal: ctrl ? ctrl.signal : undefined
        });
        if (!res.ok) return null;
        const json = await res.json();
        const rows = normalizeEntur(json, stop.tz);
        return rows.length ? { source: 'LIVE (Entur)', rows } : null;
      }
      return null;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function buildSnippets(stop) {
    const lat = stop ? stop.lat.toFixed(4) : '52.52';
    const lng = stop ? stop.lng.toFixed(4) : '13.405';
    const id = stop ? stop.id : 'de-ber-hbf';
    const live = liveSource(stop) ? ' --live' : '';
    return [
      {
        title: 'CLI (Node 22.5+)',
        code: `git clone https://github.com/Shadojus/open-transit-radar.git\ncd open-transit-radar\nnode src/cli.mjs near ${lat} ${lng}\nnode src/cli.mjs departures ${id}${live}`
      },
      {
        title: 'REST API (curl)',
        code: `node src/cli.mjs serve --port 8787 &\ncurl "http://127.0.0.1:8787/v1/stops/near?lat=${lat}&lng=${lng}&limit=10"\ncurl "http://127.0.0.1:8787/v1/stops/${id}/departures?limit=5${live ? '&live=true' : ''}"`
      },
      {
        title: 'MCP Server Config (JSON)',
        code: JSON.stringify({ mcpServers: { 'open-transit-radar': { command: 'node', args: ['/path/to/open-transit-radar/src/cli.mjs', '--mcp'] } } }, null, 2)
      },
      {
        title: 'Python (pip install ./python)',
        code: `from shadojus_transit_radar import stops_near, departures\n\nfor hub in stops_near(${lat}, ${lng}, limit=5):\n    print(hub["name"], hub["distanceKm"])\n\nfor dep in departures("${id}", limit=5):\n    print(dep["scheduledLocal"], dep["line"], dep["headsign"])`
      }
    ];
  }

  // Export pure functions for Node verification
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      MODES,
      FIXTURE,
      haversineKm,
      nearestStops,
      computeScheduledDepartures,
      formatTimeInTz,
      normalizeOpendataCh,
      normalizeEntur,
      filterStops,
      filterFeeds,
      isSafeHttpUrl,
      clampView,
      zoomView,
      liveSource,
      buildSnippets,
      fetchLiveDepartures
    };
  }

  if (typeof document === 'undefined') return;

  // --- Browser UI ---
  const $ = id => document.getElementById(id);
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const state = {
    data: null,
    filteredStops: [],
    selectedId: null,
    activeModes: new Set(MODES),
    vb: { x: 0, y: 0, w: WORLD_W, h: WORLD_H },
    reqSeq: 0,
    boardKey: '',
    updatedAt: 0
  };

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'text') node.textContent = v;
      else if (k === 'class') node.className = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    for (const c of children) {
      if (c != null) node.append(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    return node;
  }

  function proj(lat, lng) {
    return { x: (lng + 180) * 2, y: (90 - lat) * 2 };
  }

  function setupTabs() {
    const tabs = Array.from(document.querySelectorAll('nav [role="tab"]'));
    function activate(tab) {
      for (const t of tabs) {
        const active = t === tab;
        t.setAttribute('aria-selected', String(active));
        t.tabIndex = active ? 0 : -1;
        const panel = $(t.getAttribute('aria-controls'));
        if (panel) panel.hidden = !active;
      }
    }
    for (const t of tabs) {
      t.addEventListener('click', () => activate(t));
      t.addEventListener('keydown', e => {
        const idx = tabs.indexOf(t);
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          const next = tabs[(idx + 1) % tabs.length];
          activate(next);
          next.focus();
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
          activate(prev);
          prev.focus();
        }
      });
    }
  }

  function applyViewBox() {
    const { x, y, w, h } = state.vb;
    $('map').setAttribute('viewBox', `${x.toFixed(3)} ${y.toFixed(3)} ${w.toFixed(3)} ${h.toFixed(3)}`);
    sizeDots();
  }

  function setView(vb) {
    state.vb = clampView(vb);
    applyViewBox();
  }

  let flight = 0;
  function stopFlight() {
    if (flight) cancelAnimationFrame(flight);
    flight = 0;
  }

  function flyTo(target) {
    stopFlight();
    const from = state.vb;
    const to = clampView(target);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setView(to);
    const t0 = performance.now();
    const step = now => {
      const u = Math.min(1, Math.max(0, (now - t0) / 260));
      const e = 1 - (1 - u) ** 3;
      const w = from.w * (to.w / from.w) ** e;
      // Interpolate the position along the zoom so that the anchor does not drift
      const k = Math.abs(to.w - from.w) < 1e-6 ? e : (w - from.w) / (to.w - from.w);
      setView({ x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, w });
      flight = u < 1 ? requestAnimationFrame(step) : 0;
    };
    flight = requestAnimationFrame(step);
  }

  function selectedPoint() {
    const stop = state.data && state.data.stops.find(s => s.id === state.selectedId);
    return stop ? proj(stop.lat, stop.lng) : null;
  }

  function inView(p, margin = 0) {
    const { x, y, w, h } = state.vb;
    return p.x >= x + w * margin && p.x <= x + w * (1 - margin) && p.y >= y + h * margin && p.y <= y + h * (1 - margin);
  }

  // Buttons and keys zoom on the selected stop while it is visible, otherwise on the centre
  function zoomStep(factor) {
    const p = selectedPoint();
    flyTo(p && inView(p) ? zoomView(state.vb, factor, p.x, p.y) : zoomView(state.vb, factor));
  }

  function resetView() {
    flyTo({ x: 0, y: 0, w: WORLD_W });
  }

  function setupMapInteraction() {
    const svg = $('map');
    $('zi').addEventListener('click', () => zoomStep(0.5));
    $('zo').addEventListener('click', () => zoomStep(2));
    $('zr').addEventListener('click', resetView);

    const toWorld = (clientX, clientY) => {
      const r = svg.getBoundingClientRect();
      return {
        x: state.vb.x + ((clientX - r.left) / r.width) * state.vb.w,
        y: state.vb.y + ((clientY - r.top) / r.height) * state.vb.h
      };
    };

    // The plain wheel scrolls the page; Ctrl/Cmd + wheel (and trackpad pinch) zooms the map
    let hintTimer = 0;
    const showGestureHint = () => {
      $('gesture').classList.add('on');
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => $('gesture').classList.remove('on'), 1100);
    };
    svg.addEventListener('wheel', e => {
      if (!e.ctrlKey && !e.metaKey) {
        showGestureHint();
        return;
      }
      e.preventDefault();
      stopFlight();
      const p = toWorld(e.clientX, e.clientY);
      const delta = Math.max(-120, Math.min(120, e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY));
      setView(zoomView(state.vb, Math.exp(delta * 0.004), p.x, p.y));
    }, { passive: false });

    // One finger up/down scrolls the page (touch-action: pan-y); two fingers belong to the map
    svg.addEventListener('touchmove', e => {
      if (e.touches.length > 1 && e.cancelable) e.preventDefault();
    }, { passive: false });

    const pointers = new Map();
    let moved = false;
    const gesture = () => {
      const pts = [...pointers.values()];
      const x = pts.reduce((a, p) => a + p.x, 0) / pts.length;
      const y = pts.reduce((a, p) => a + p.y, 0) / pts.length;
      const dist = pts.length > 1 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
      return { x, y, dist };
    };

    svg.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      stopFlight();
      if (!pointers.size) moved = false;
      else moved = true;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY });
      svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener('pointermove', e => {
      const p = pointers.get(e.pointerId);
      if (!p) {
        svg.classList.toggle('over', Boolean(nearestDot(e.clientX, e.clientY, 10)));
        return;
      }
      if (!moved && Math.hypot(e.clientX - p.x0, e.clientY - p.y0) < 5) return;
      moved = true;
      svg.classList.add('dragging');
      const a = gesture();
      p.x = e.clientX;
      p.y = e.clientY;
      const b = gesture();
      const r = svg.getBoundingClientRect();
      const k = state.vb.w / r.width;
      let vb = { ...state.vb, x: state.vb.x - (b.x - a.x) * k, y: state.vb.y - (b.y - a.y) * k };
      if (a.dist > 8 && b.dist > 8) {
        vb = zoomView(vb, a.dist / b.dist, vb.x + (b.x - r.left) * k, vb.y + (b.y - r.top) * k);
      }
      setView(vb);
    });
    const release = e => {
      if (!pointers.delete(e.pointerId)) return;
      if (pointers.size) return;
      svg.classList.remove('dragging');
      if (e.type !== 'pointerup' || moved) return;
      const id = nearestDot(e.clientX, e.clientY, e.pointerType === 'mouse' ? 10 : 22);
      if (id) selectStop(id);
    };
    svg.addEventListener('pointerup', release);
    svg.addEventListener('pointercancel', release);

    svg.addEventListener('keydown', e => {
      const { x, y, w, h } = state.vb;
      const pan = { ArrowLeft: [-0.2, 0], ArrowRight: [0.2, 0], ArrowUp: [0, -0.2], ArrowDown: [0, 0.2] }[e.key];
      if (pan) flyTo({ x: x + pan[0] * w, y: y + pan[1] * h, w });
      else if (e.key === '+' || e.key === '=') zoomStep(0.5);
      else if (e.key === '-') zoomStep(2);
      else if (e.key === '0') resetView();
      else return;
      e.preventDefault();
    });

    if (typeof ResizeObserver === 'function') new ResizeObserver(sizeDots).observe(svg);
    else window.addEventListener('resize', sizeDots);
  }

  function renderMapBase() {
    const svg = $('map');
    svg.innerHTML = '';
    const gGrat = svgEl('g', { class: 'grat' });
    for (let lng = -150; lng <= 150; lng += 30) {
      const x = (lng + 180) * 2;
      gGrat.append(svgEl('line', { x1: x, y1: 0, x2: x, y2: WORLD_H }));
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      const y = (90 - lat) * 2;
      gGrat.append(svgEl('line', { x1: 0, y1: y, x2: WORLD_W, y2: y }));
    }
    svg.append(gGrat);

    const world = window.OTR_WORLD;
    if (world) {
      svg.append(svgEl('path', { class: 'land', d: world.land }), svgEl('path', { class: 'borders', d: world.borders }));
    }
    svg.append(svgEl('g', { id: 'map-dots' }));
    applyViewBox();
  }

  function primaryMode(stop) {
    for (const m of MODES) {
      if ((stop.modes || []).includes(m) && state.activeModes.has(m)) return m;
    }
    return (stop.modes && stop.modes[0]) || 'rail';
  }

  // Dots keep a constant size on screen, whatever the zoom level or map width
  function sizeDots() {
    const g = $('map-dots');
    if (!g) return;
    const width = $('map').getBoundingClientRect().width || WORLD_W;
    const px = state.vb.w / width;
    const zoomIn = Math.log2(WORLD_W / state.vb.w);
    const base = (width < 520 ? 2.4 : 3.4) + Math.min(2.2, zoomIn * 0.5);
    for (const c of g.children) {
      c.setAttribute('r', ((c.classList.contains('sel') ? base + 2 : base) * px).toFixed(4));
    }
  }

  function nearestDot(clientX, clientY, maxPx) {
    const r = $('map').getBoundingClientRect();
    if (!r.width) return null;
    const k = r.width / state.vb.w;
    let best = null;
    let bestD = maxPx;
    for (const s of state.filteredStops) {
      const p = proj(s.lat, s.lng);
      const d = Math.hypot(r.left + (p.x - state.vb.x) * k - clientX, r.top + (p.y - state.vb.y) * k - clientY);
      if (d < bestD) {
        bestD = d;
        best = s.id;
      }
    }
    return best;
  }

  function renderMapDots() {
    const g = $('map-dots');
    if (!g) return;
    g.innerHTML = '';
    for (const s of state.filteredStops) {
      const { x, y } = proj(s.lat, s.lng);
      const c = svgEl('circle', {
        cx: x.toFixed(3),
        cy: y.toFixed(3),
        fill: MODE_COLORS[primaryMode(s)] || '#FFB000',
        class: 's',
        'data-id': s.id
      });
      const t = svgEl('title');
      t.textContent = `${s.name} (${s.city}, ${s.country}) [${(s.modes || []).join(', ')}]`;
      c.append(t);
      g.append(c);
    }
    markSelection();
  }

  // Marks the selection in place, so the list keeps its scroll position and keyboard focus
  function markSelection() {
    const g = $('map-dots');
    for (const c of [...g.children]) {
      const isSel = c.getAttribute('data-id') === state.selectedId;
      c.classList.toggle('sel', isSel);
      if (isSel) g.append(c);
    }
    sizeDots();
    for (const b of $('list').querySelectorAll('button')) {
      b.setAttribute('aria-current', String(b.dataset.id === state.selectedId));
    }
  }

  function renderStopList() {
    const ul = $('list');
    ul.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const s of state.filteredStops) {
      const btn = el('button', {
        type: 'button',
        'data-id': s.id,
        'aria-current': s.id === state.selectedId ? 'true' : 'false',
        onclick: () => selectStop(s.id)
      }, [
        el('div', { text: s.name }),
        el('small', { text: `${s.city}, ${s.country} · ${(s.modes || []).join('/')}` })
      ]);
      frag.append(el('li', {}, [btn]));
    }
    if (!state.filteredStops.length) {
      frag.append(el('li', { class: 'dim', text: 'No matching stops.' }));
    }
    ul.append(frag);
    $('count').textContent = `${state.filteredStops.length} / ${state.data.stops.length} stops`;
  }

  function makeSplitWord(text, cls = '', staggerBase = 0) {
    const wrap = el('span', { class: `word ${cls}`.trim(), 'aria-hidden': 'true' });
    const chars = Array.from(String(text || '').toUpperCase());
    chars.forEach((ch, idx) => {
      const span = el('span', { class: 'ch flip', text: ch === ' ' ? '\u00A0' : ch });
      span.style.animationDelay = `${Math.min(350, staggerBase + idx * 18)}ms`;
      wrap.append(span);
    });
    return wrap;
  }

  function boardCell(name, text, shown, cls, stagger) {
    return el('span', { role: 'cell', class: `c-${name}`, title: text }, [
      el('span', { class: 'vh', text }),
      makeSplitWord(shown, cls, stagger)
    ]);
  }

  function renderBoard(stop, rows, sourceLabel, isLive) {
    const badge = $('src');
    badge.textContent = sourceLabel;
    badge.className = `badge ${isLive ? 'live' : 'sched'}`;

    const nowStr = formatTimeInTz(new Date(), stop.tz);
    $('tz').textContent = `Local time (${stop.tz || 'UTC'}): ${nowStr}${stop.uic ? ` · UIC ${stop.uic}` : ''}${stop.entur ? ` · ${stop.entur}` : ''}`;

    // An unchanged board stays put instead of flipping again
    const key = JSON.stringify([stop.id, isLive, rows]);
    if (key === state.boardKey) return;
    state.boardKey = key;

    const board = $('board');
    board.innerHTML = '';
    board.append(
      el('div', { class: 'row hd', role: 'row' }, [
        el('span', { role: 'columnheader', class: 'c-time', text: 'Time' }),
        el('span', { role: 'columnheader', class: 'c-line', text: 'Line' }),
        el('span', { role: 'columnheader', class: 'c-headsign', text: 'Headsign' }),
        el('span', { role: 'columnheader', class: 'c-mode', text: 'Mode' }),
        el('span', { role: 'columnheader', class: 'c-status', text: 'Status' })
      ])
    );

    if (!rows.length) {
      board.append(el('p', { class: 'dim', text: 'No scheduled departures for this stop.' }));
      return;
    }

    const maxChars = matchMedia('(max-width: 640px)').matches ? 17 : 21;
    rows.forEach((r, i) => {
      const base = i * 25;
      // Shorten the destination, never the platform behind it
      const [, dest, , platNo] = /^(.*?)( · Pl (.+))?$/.exec(r.headsign);
      const plat = platNo ? ` Pl${platNo}` : '';
      const room = Math.max(8, maxChars - plat.length);
      const head = (dest.length > room ? dest.slice(0, room - 1) + '…' : dest) + plat;
      const late = r.delayMin > 0;
      const status = r.status !== 'LIVE' ? 'SAMPLE' : late ? `+${r.delayMin} MIN`.slice(0, 7) : 'LIVE';
      const time = late ? `${r.time}, ${r.delayMin} min late` : r.time;
      const row = el('div', { class: 'row', role: 'row' }, [
        boardCell('time', time, r.time, late ? 'late' : '', base),
        boardCell('line', r.line, r.line.slice(0, 7), 'cy', base + 20),
        boardCell('headsign', r.headsign, head, 'wh', base + 40),
        boardCell('mode', r.mode, r.mode.slice(0, 5), 'em', base + 60),
        boardCell('status', status, status, late ? 'late' : status === 'LIVE' ? 'status-live' : '', base + 80)
      ]);
      board.append(row);
    });
  }

  function renderInspector(stop) {
    const box = $('insp');
    box.innerHTML = '';
    const modesSpan = el('span');
    for (const m of stop.modes || []) {
      const tag = el('span', { class: 'tag', text: m });
      tag.style.color = MODE_COLORS[m] || '#FFB000';
      tag.style.borderColor = MODE_COLORS[m] || '#FFB000';
      modesSpan.append(tag);
    }

    const dl = el('dl', {}, [
      el('dt', { text: 'Name' }), el('dd', { text: stop.name }),
      el('dt', { text: 'City / Country' }), el('dd', { text: `${stop.city}, ${stop.country}` }),
      el('dt', { text: 'Modes' }), el('dd', {}, [modesSpan]),
      el('dt', { text: 'Coordinates' }), el('dd', { text: `${stop.lat.toFixed(4)}, ${stop.lng.toFixed(4)}` }),
      el('dt', { text: 'Timezone' }), el('dd', { text: stop.tz || 'UTC' }),
      el('dt', { text: 'Stop ID' }), el('dd', { text: stop.id })
    ]);
    box.append(dl);

    const near = nearestStops(stop, state.data.stops, 5);
    if (near.length) {
      box.append(el('h3', { class: 'dim near-head', text: 'Nearest hubs' }));
      const ul = el('ul', { class: 'near' });
      for (const n of near) {
        const kmStr = n.km < 10 ? n.km.toFixed(1) : Math.round(n.km);
        ul.append(
          el('li', {}, [
            el('button', {
              type: 'button',
              text: `${n.stop.name} (${n.stop.city}, ${n.stop.country}) — ${kmStr} km`,
              onclick: () => selectStop(n.stop.id)
            })
          ])
        );
      }
      box.append(ul);
    }
  }

  async function selectStop(id) {
    const stop = state.data.stops.find(s => s.id === id);
    if (!stop) return;
    state.selectedId = id;
    markSelection();
    const p = proj(stop.lat, stop.lng);
    if (!inView(p, 0.04)) {
      const { w, h } = state.vb;
      flyTo({ x: p.x - w / 2, y: p.y - h / 2, w });
    }
    renderInspector(stop);
    renderSnippets(stop);

    await loadBoard(stop, true);
  }

  async function loadBoard(stop, first) {
    const seq = ++state.reqSeq;
    state.updatedAt = Date.now();
    const sched = computeScheduledDepartures(stop, state.data.lines, new Date(), 12);

    if (liveSource(stop)) {
      if (first) renderBoard(stop, sched, 'CHECKING LIVE…', false);
      const live = await fetchLiveDepartures(stop);
      if (seq !== state.reqSeq) return;
      if (live) {
        renderBoard(stop, live.rows, live.source, true);
        return;
      }
    }
    renderBoard(stop, sched, liveSource(stop) ? 'SAMPLE (LIVE UNAVAILABLE)' : 'SAMPLE SCHEDULE', false);
  }

  // Keep the board current while someone is looking at it
  function refreshBoard() {
    if (document.hidden || $('p-radar').hidden || Date.now() - state.updatedAt < 60000) return;
    const stop = state.data && state.data.stops.find(s => s.id === state.selectedId);
    if (stop) loadBoard(stop, false);
  }

  function applyStopFilters() {
    state.filteredStops = filterStops(state.data.stops, {
      query: $('q').value,
      country: $('fc').value,
      modes: Array.from(state.activeModes)
    });
    renderMapDots();
    renderStopList();
  }

  function renderFeedsTable() {
    const rows = filterFeeds(state.data.feeds || [], {
      query: $('fq').value,
      country: $('ffc').value,
      format: $('fff').value,
      license: $('ffl').value,
      realtimeOnly: $('frt').checked
    });
    const tbody = $('ft').querySelector('tbody');
    tbody.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const f of rows) {
      const linkCell = el('td');
      if (f.url && isSafeHttpUrl(f.url)) {
        linkCell.append(
          el('a', {
            href: f.url,
            target: '_blank',
            rel: 'noopener noreferrer',
            text: f.urlKind || 'open'
          })
        );
      } else {
        linkCell.textContent = '—';
      }
      frag.append(
        el('tr', {}, [
          el('td', { text: f.name || '—' }),
          el('td', { text: f.country || '—' }),
          el('td', { text: f.provider || '—' }),
          el('td', { text: f.format || '—' }),
          el('td', { text: f.realtime ? 'LIVE' : 'static', class: f.realtime ? 'amber' : 'dim' }),
          el('td', { text: f.license || '—' }),
          el('td', { text: f.authRequired ? 'key' : 'open' }),
          linkCell
        ])
      );
    }
    if (!rows.length) {
      frag.append(el('tr', {}, [el('td', { colspan: '8', class: 'dim', text: 'No matching feeds.' })]));
    }
    tbody.append(frag);
    $('fcount').textContent = `${rows.length} / ${(state.data.feeds || []).length} feeds`;
  }

  function renderSnippets(stop) {
    const items = buildSnippets(stop);

    const box = $('snips');
    box.innerHTML = '';
    for (const it of items) {
      const btn = el('button', { type: 'button', class: 'copy', text: 'Copy' });
      btn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(it.code);
          btn.textContent = 'Copied';
          setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
        } catch {
          btn.textContent = 'Select & Copy';
        }
      });
      box.append(
        el('div', { class: 'snip' }, [
          el('header', {}, [el('h2', { text: it.title }), btn]),
          el('pre', { text: it.code })
        ])
      );
    }
  }

  function fillSelect(sel, values) {
    const uniq = Array.from(new Set(values.filter(Boolean))).sort();
    for (const v of uniq) sel.append(el('option', { value: v, text: v }));
  }

  function initFilters() {
    fillSelect($('fc'), state.data.stops.map(s => s.country));
    const fm = $('fm');
    for (const m of MODES) {
      const cb = el('input', { type: 'checkbox', value: m });
      cb.checked = true;
      cb.addEventListener('change', () => {
        if (cb.checked) state.activeModes.add(m);
        else state.activeModes.delete(m);
        applyStopFilters();
      });
      const sw = el('span', { class: 'sw' });
      sw.style.background = MODE_COLORS[m];
      fm.append(el('label', {}, [cb, sw, m]));
    }
    $('q').addEventListener('input', applyStopFilters);
    $('q').addEventListener('keydown', e => {
      if (e.key === 'Enter' && state.filteredStops.length) selectStop(bestMatch(state.filteredStops, e.target.value).id);
    });
    $('fc').addEventListener('change', applyStopFilters);

    const feeds = state.data.feeds || [];
    fillSelect($('ffc'), feeds.map(f => f.country));
    fillSelect($('fff'), feeds.map(f => f.format));
    fillSelect($('ffl'), feeds.map(f => f.license));
    $('fq').addEventListener('input', renderFeedsTable);
    $('ffc').addEventListener('change', renderFeedsTable);
    $('fff').addEventListener('change', renderFeedsTable);
    $('ffl').addEventListener('change', renderFeedsTable);
    $('frt').addEventListener('change', renderFeedsTable);
  }

  async function boot() {
    setupTabs();
    renderMapBase();
    setupMapInteraction();

    let data = FIXTURE;
    let usingFallback = false;
    try {
      const res = await fetch('./transit.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
    } catch {
      usingFallback = true;
    }

    state.data = data;
    $('meta').textContent =
      `${data.stops.length} hubs · ${(data.lines || []).length} lines · ${(data.feeds || []).length} feeds` +
      (usingFallback ? ' (fixture)' : ` · ${data.schema || 'seed'}`);
    $('lic').textContent = `Hub and line data: ${data.license || 'MIT'}; listed feeds keep their own licences`;

    initFilters();
    applyStopFilters();
    renderFeedsTable();
    renderSnippets(null);

    if (data.stops.length) {
      const preferred = data.stops.find(liveSource) || data.stops[0];
      selectStop(preferred.id);
    }
    setInterval(refreshBoard, 5000);
    document.addEventListener('visibilitychange', refreshBoard);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
