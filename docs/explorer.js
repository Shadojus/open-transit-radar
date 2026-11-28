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

  // Simplified equirectangular continent outlines (720x360: x=(lng+180)*2, y=(90-lat)*2)
  const LAND_PATHS = [
    // North America
    'M48 48 L120 42 L196 46 L236 62 L248 84 L216 106 L202 128 L178 140 L166 158 L148 152 L132 134 L112 124 L98 102 L72 86 L46 66 Z',
    // Greenland
    'M256 20 L306 16 L316 42 L286 58 L258 46 Z',
    // South America
    'M202 158 L234 156 L264 176 L288 198 L272 240 L246 278 L226 294 L214 272 L212 228 L196 192 Z',
    // Europe
    'M338 56 L378 44 L424 48 L434 74 L414 96 L388 102 L366 96 L342 98 L334 80 Z',
    // UK & Ireland
    'M342 66 L354 66 L356 80 L342 82 Z',
    // Africa
    'M332 108 L384 106 L422 122 L448 154 L444 196 L424 236 L398 252 L378 228 L368 184 L334 160 L324 134 Z',
    // Madagascar
    'M452 206 L460 206 L456 232 L448 230 Z',
    // Asia
    'M424 48 L520 38 L628 48 L674 62 L660 88 L624 102 L612 130 L578 154 L548 166 L520 148 L494 166 L468 134 L434 114 L422 92 Z',
    // Japan
    'M636 86 L650 84 L646 112 L630 116 Z',
    // Maritime SE Asia
    'M568 176 L614 182 L616 196 L566 192 Z',
    // Australia
    'M584 206 L646 204 L668 230 L654 260 L610 256 L582 234 Z',
    // New Zealand
    'M686 248 L700 244 L694 274 L680 272 Z'
  ];

  // Fallback fixture matching open-transit-radar/seed@1 if transit.json is not yet present
  const FIXTURE = {
    schema: 'open-transit-radar/seed@1',
    generatedAt: '2026-01-01T00:00:00Z',
    license: 'CC0-1.0',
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
    const R = 6371;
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
      const depIso = it.stop && it.stop.departure;
      const plat = it.stop && it.stop.platform ? ` · Pl ${it.stop.platform}` : '';
      const lineStr = [it.category, it.number].filter(Boolean).join(' ').trim() || it.name || '—';
      return {
        time: formatTimeInTz(depIso, tz),
        line: lineStr.slice(0, 10),
        headsign: `${it.to || '—'}${plat}`,
        mode: mapOpendataMode(it.category),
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
      return {
        time: formatTimeInTz(c.expectedDepartureTime, tz),
        line: String((lineObj && lineObj.publicCode) || '—').slice(0, 10),
        headsign: String((c.destinationDisplay && c.destinationDisplay.frontText) || '—'),
        mode: mapEnturMode(lineObj && lineObj.transportMode),
        status: 'LIVE'
      };
    });
  }

  function filterStops(stops, { query = '', country = '', modes = MODES } = {}) {
    const q = query.trim().toLowerCase();
    const modeSet = new Set(modes);
    return stops.filter(s => {
      if (country && s.country !== country) return false;
      if (modeSet.size > 0 && !(s.modes || []).some(m => modeSet.has(m))) return false;
      if (q) {
        const hay = `${s.name} ${s.city} ${s.country} ${s.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function filterFeeds(feeds, { query = '', country = '', format = '', license = '', realtimeOnly = false } = {}) {
    const q = query.trim().toLowerCase();
    return feeds.filter(f => {
      if (country && f.country !== country) return false;
      if (format && f.format !== format) return false;
      if (license && f.license !== license) return false;
      if (realtimeOnly && !f.realtime) return false;
      if (q) {
        const hay = `${f.name} ${f.provider} ${f.country} ${f.format} ${f.license}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function isSafeHttpUrl(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' || u.protocol === 'http:';
    } catch {
      return false;
    }
  }

  async function fetchLiveDepartures(stop, fetchImpl = typeof fetch === 'function' ? fetch : null) {
    if (!fetchImpl || (!stop.uic && !stop.entur)) return null;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 10000) : null;
    try {
      if (stop.uic) {
        const url = `https://transport.opendata.ch/v1/stationboard?id=${encodeURIComponent(stop.uic)}&limit=12`;
        const res = await fetchImpl(url, { signal: ctrl ? ctrl.signal : undefined });
        if (!res.ok) return null;
        const json = await res.json();
        const rows = normalizeOpendataCh(json, stop.tz);
        return rows.length ? { source: 'LIVE (opendata.ch)', rows } : null;
      }
      if (stop.entur) {
        const safeId = String(stop.entur).replace(/[^A-Za-z0-9:_-]/g, '');
        const query = `{ stopPlace(id:"${safeId}") { estimatedCalls(numberOfDepartures:12){ expectedDepartureTime destinationDisplay{frontText} serviceJourney{line{publicCode transportMode}} } } }`;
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
    vb: { x: 0, y: 0, w: 720, h: 360 },
    reqSeq: 0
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
    $('map').setAttribute('viewBox', `${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)}`);
  }

  function zoomMap(factor, cx = state.vb.x + state.vb.w / 2, cy = state.vb.y + state.vb.h / 2) {
    const nw = Math.min(720, Math.max(45, state.vb.w * factor));
    const nh = nw / 2;
    const nx = Math.min(720 - nw, Math.max(0, cx - ((cx - state.vb.x) * nw) / state.vb.w));
    const ny = Math.min(360 - nh, Math.max(0, cy - ((cy - state.vb.y) * nh) / state.vb.h));
    state.vb = { x: nx, y: ny, w: nw, h: nh };
    applyViewBox();
  }

  function setupMapInteraction() {
    const svg = $('map');
    $('zi').addEventListener('click', () => zoomMap(0.65));
    $('zo').addEventListener('click', () => zoomMap(1 / 0.65));
    $('zr').addEventListener('click', () => {
      state.vb = { x: 0, y: 0, w: 720, h: 360 };
      applyViewBox();
    });

    svg.addEventListener('wheel', e => {
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const cx = state.vb.x + ((e.clientX - rect.left) / rect.width) * state.vb.w;
      const cy = state.vb.y + ((e.clientY - rect.top) / rect.height) * state.vb.h;
      zoomMap(e.deltaY > 0 ? 1.25 : 0.8, cx, cy);
    }, { passive: false });

    let drag = null;
    svg.addEventListener('pointerdown', e => {
      if (e.target.tagName === 'circle') return;
      drag = { x: e.clientX, y: e.clientY, vx: state.vb.x, vy: state.vb.y };
      svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener('pointermove', e => {
      if (!drag) return;
      const rect = svg.getBoundingClientRect();
      const dx = ((e.clientX - drag.x) / rect.width) * state.vb.w;
      const dy = ((e.clientY - drag.y) / rect.height) * state.vb.h;
      state.vb.x = Math.min(720 - state.vb.w, Math.max(0, drag.vx - dx));
      state.vb.y = Math.min(360 - state.vb.h, Math.max(0, drag.vy - dy));
      applyViewBox();
    });
    const endDrag = () => { drag = null; };
    svg.addEventListener('pointerup', endDrag);
    svg.addEventListener('pointercancel', endDrag);
  }

  function renderMapBase() {
    const svg = $('map');
    svg.innerHTML = '';
    const gGrat = svgEl('g', { class: 'grat' });
    for (let lng = -150; lng <= 150; lng += 30) {
      const x = (lng + 180) * 2;
      gGrat.append(svgEl('line', { x1: x, y1: 0, x2: x, y2: 360 }));
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      const y = (90 - lat) * 2;
      gGrat.append(svgEl('line', { x1: 0, y1: y, x2: 720, y2: y }));
    }
    svg.append(gGrat);

    const gLand = svgEl('g', { class: 'land' });
    for (const d of LAND_PATHS) gLand.append(svgEl('path', { d }));
    svg.append(gLand);

    svg.append(svgEl('g', { id: 'map-dots' }));
    applyViewBox();
  }

  function primaryMode(stop) {
    for (const m of MODES) {
      if ((stop.modes || []).includes(m) && state.activeModes.has(m)) return m;
    }
    return (stop.modes && stop.modes[0]) || 'rail';
  }

  function renderMapDots() {
    const g = $('map-dots');
    if (!g) return;
    g.innerHTML = '';
    const r = Math.max(1.8, Math.min(4.2, 3.4 * Math.sqrt(state.vb.w / 720)));
    for (const s of state.filteredStops) {
      const { x, y } = proj(s.lat, s.lng);
      const isSel = s.id === state.selectedId;
      const mode = primaryMode(s);
      const c = svgEl('circle', {
        cx: x.toFixed(2),
        cy: y.toFixed(2),
        r: isSel ? (r * 1.45).toFixed(2) : r.toFixed(2),
        fill: MODE_COLORS[mode] || '#FFB000',
        class: isSel ? 's sel' : 's',
        'data-id': s.id
      });
      const t = svgEl('title');
      t.textContent = `${s.name} (${s.city}, ${s.country}) [${(s.modes || []).join(', ')}]`;
      c.append(t);
      c.addEventListener('click', () => selectStop(s.id));
      g.append(c);
    }
  }

  function renderStopList() {
    const ul = $('list');
    ul.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const s of state.filteredStops) {
      const btn = el('button', {
        type: 'button',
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
    const wrap = el('span', { class: `word ${cls}`.trim() });
    const chars = Array.from(String(text || '').toUpperCase());
    chars.forEach((ch, idx) => {
      const span = el('span', { class: 'ch flip', text: ch === ' ' ? '\u00A0' : ch });
      span.style.animationDelay = `${Math.min(350, staggerBase + idx * 18)}ms`;
      wrap.append(span);
    });
    return wrap;
  }

  function renderBoard(stop, rows, sourceLabel, isLive) {
    const badge = $('src');
    badge.textContent = sourceLabel;
    badge.className = `badge ${isLive ? 'live' : 'sched'}`;

    const nowStr = formatTimeInTz(new Date(), stop.tz);
    $('tz').textContent = `Local time (${stop.tz || 'UTC'}): ${nowStr}${stop.uic ? ` · UIC ${stop.uic}` : ''}${stop.entur ? ` · ${stop.entur}` : ''}`;

    const board = $('board');
    board.innerHTML = '';
    board.append(
      el('div', { class: 'row hd', role: 'row' }, [
        el('span', { role: 'columnheader', text: 'Time' }),
        el('span', { role: 'columnheader', text: 'Line' }),
        el('span', { role: 'columnheader', text: 'Headsign' }),
        el('span', { role: 'columnheader', text: 'Mode' }),
        el('span', { role: 'columnheader', text: 'Status' })
      ])
    );

    if (!rows.length) {
      board.append(el('p', { class: 'dim', text: 'No scheduled departures for this stop.' }));
      return;
    }

    rows.forEach((r, i) => {
      const base = i * 25;
      const head = r.headsign.length > 26 ? r.headsign.slice(0, 25) + '…' : r.headsign;
      const row = el('div', { class: 'row', role: 'row' }, [
        el('span', { role: 'cell' }, [makeSplitWord(r.time, '', base)]),
        el('span', { role: 'cell' }, [makeSplitWord(r.line.slice(0, 7), 'cy', base + 20)]),
        el('span', { role: 'cell' }, [makeSplitWord(head, 'wh', base + 40)]),
        el('span', { role: 'cell' }, [makeSplitWord(r.mode.slice(0, 5), 'em', base + 60)]),
        el('span', { role: 'cell' }, [
          makeSplitWord(r.status, r.status === 'LIVE' ? 'status-live' : '', base + 80)
        ])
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
      box.append(el('h3', { class: 'dim', text: 'Nearest hubs', style: 'margin:12px 0 4px;font-size:11px;text-transform:uppercase;letter-spacing:.1em' }));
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
    renderMapDots();
    renderStopList();
    renderInspector(stop);
    renderSnippets(stop);

    const seq = ++state.reqSeq;
    const sched = computeScheduledDepartures(stop, state.data.lines, new Date(), 12);

    if (stop.uic || stop.entur) {
      renderBoard(stop, sched, 'CHECKING LIVE…', false);
      const live = await fetchLiveDepartures(stop);
      if (seq !== state.reqSeq) return;
      if (live) {
        renderBoard(stop, live.rows, live.source, true);
        return;
      }
    }
    renderBoard(stop, sched, 'SCHEDULE', false);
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
    const lat = stop ? stop.lat.toFixed(4) : '52.52';
    const lng = stop ? stop.lng.toFixed(4) : '13.405';
    const items = [
      {
        title: 'CLI (npx)',
        code: `npx @shadojus/open-transit-radar near ${lat} ${lng}`
      },
      {
        title: 'REST API (curl)',
        code: `curl "http://localhost:8787/v1/stops/near?lat=${lat}&lng=${lng}&limit=10"`
      },
      {
        title: 'MCP Server Config (JSON)',
        code: JSON.stringify({ command: 'npx', args: ['-y', '@shadojus/open-transit-radar', '--mcp'] }, null, 2)
      },
      {
        title: 'Python SDK',
        code: `from shadojus_transit_radar import stops_near\n\nfor hub in stops_near(${lat}, ${lng}, limit=5):\n    print(hub["name"], hub["distance_km"])`
      }
    ];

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
    $('lic').textContent = `Data license: ${data.license || 'CC0-1.0'}`;

    initFilters();
    applyStopFilters();
    renderFeedsTable();
    renderSnippets(null);

    if (data.stops.length) {
      const preferred = data.stops.find(s => s.uic) || data.stops[0];
      selectStop(preferred.id);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
