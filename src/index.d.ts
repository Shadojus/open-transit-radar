export type TransitMode = "rail" | "metro" | "tram" | "bus" | "ferry" | "gondola" | "funicular";

export interface TransitStop {
  id: string;
  name: string;
  city: string;
  country: string;
  lat: number;
  lng: number;
  modes: TransitMode[];
  tz: string;
  uic?: string;
  entur?: string;
}

export interface TransitStopNear extends TransitStop {
  distanceKm: number;
}

export interface TransitLineStop {
  id: string;
  offsetMin: number;
}

export interface TransitLine {
  id: string;
  short: string;
  mode: TransitMode;
  agency: string;
  country: string;
  headsign: string;
  days: number[];
  first: string;
  last: string;
  headwayMin: number;
  stops: TransitLineStop[];
}

export interface TransitFeed {
  id: string;
  name: string;
  country: string;
  provider: string;
  license: string;
  format: "GTFS" | "GTFS-RT" | "API" | "CATALOG" | string;
  realtime: boolean;
  url: string;
  urlKind: "download" | "api" | "landing" | string;
  authRequired: boolean;
}

export interface TransitSeed {
  schema: string;
  generatedAt: string;
  license: string;
  note?: string;
  stops: TransitStop[];
  lines: TransitLine[];
  feeds: TransitFeed[];
}

export interface DepartureRow {
  stopId: string;
  lineId: string;
  line: string;
  mode: string;
  agency?: string;
  headsign: string;
  /** Planned departure, ISO-8601 UTC. */
  scheduled: string;
  /** Forecast departure, ISO-8601 UTC (live rows only). */
  expected?: string;
  /** Planned departure as station-local "HH:MM". */
  scheduledLocal: string;
  /** Forecast departure as station-local "HH:MM" (live rows only). */
  expectedLocal?: string;
  /** Forecast minus planned, in seconds (live rows only). */
  delaySec?: number;
  platform: string | null;
  source: "schedule" | "entur-graphql" | "opentransportdata-ch" | "gtfs-sqlite" | string;
  realtime: boolean;
  tripId?: string;
}

export interface DeparturesResult {
  stopId: string;
  stop: TransitStop | Record<string, unknown> | null;
  at: string;
  source: string;
  realtime: boolean;
  isLive: boolean;
  fallback: boolean;
  fallbackReason: string | null;
  count: number;
  departures: DepartureRow[];
  liveFallback?: boolean;
  liveError?: string;
}

export interface GtfsImportResult {
  sqlitePath: string;
  /** Agency timezone of the feed, or null when agency.txt gives none. */
  timezone: string | null;
  tables: {
    agency: number;
    stops: number;
    routes: number;
    trips: number;
    stop_times: number;
    calendar: number;
    calendar_dates: number;
  };
}

export interface WorldFeed {
  id: string;
  name: string;
  provider: string;
  /** ISO-2 country code, or "INT" when the catalog gives none. */
  country: string;
  region: string;
  city: string;
  format: "GTFS" | "GTFS-RT";
  realtime: boolean;
  /** GTFS-RT entity types: "vp" vehicle positions, "tu" trip updates, "sa" service alerts. */
  entities: string[];
  url: string;
  licenseUrl: string;
  authRequired: boolean;
  /** [minLat, minLng, maxLat, maxLng] */
  bbox: [number, number, number, number] | null;
}

export interface WorldFeedOptions {
  q?: string;
  country?: string;
  realtimeOnly?: boolean;
  limit?: number;
}

export interface WorldStation {
  id: string;
  name: string;
  city: string;
  country: string;
  lat: number;
  lng: number;
  tz: string;
  modes: TransitMode[];
  uic?: string;
  amtrak?: string;
}

export interface WorldStationNear extends WorldStation {
  distanceKm: number;
}

export interface StopsNearOptions {
  radiusKm?: number;
  mode?: string;
  country?: string;
  limit?: number;
}

export interface SearchStopsOptions {
  country?: string;
  mode?: string;
  limit?: number;
}

export interface DeparturesOptions {
  at?: Date | string | number;
  limit?: number;
  live?: boolean;
  fetchImpl?: typeof fetch;
  sqlitePath?: string;
  timeoutMs?: number;
}

export interface ListFeedsOptions {
  country?: string;
  realtimeOnly?: boolean;
  format?: string;
}

export const VERSION: string;
export const ALLOWED_LIVE_HOSTS: readonly string[];
/** Countries whose stops can have live departures. */
export const LIVE_COUNTRIES: readonly string[];
export const GTFS_SQLITE_SCHEMA: string;

export function loadSeed(): TransitSeed;
export function listSources(): Record<string, unknown>;
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number;
export function getStop(stopId: string): TransitStop | null;
export function stopsNear(lat: number, lng: number, options?: StopsNearOptions): TransitStopNear[];
export function searchStops(query?: string, options?: SearchStopsOptions): TransitStop[];
export function listFeeds(options?: ListFeedsOptions): TransitFeed[];
export function scheduledDepartures(
  stopId: string,
  options?: { at?: Date | string | number; limit?: number }
): DepartureRow[];
export function departures(stopId: string, options?: DeparturesOptions): Promise<DeparturesResult>;

export function parseDelimited(
  rawText: string,
  options?: { delimiter?: string }
): Array<Record<string, string>>;
export function gtfsRouteTypeToMode(routeType: number | string): string;
export function parseGtfsTimeSeconds(value: string): number | null;
export function importGtfsDirectory(dirPath: string, sqlitePath: string): GtfsImportResult;
export function readDelimitedFile(filePath: string): Generator<Record<string, string>>;
export function querySqliteDepartures(
  sqlitePath: string,
  stopId: string,
  options?: { at?: Date | string | number; limit?: number }
): { stop: Record<string, unknown> | null; timezone: string | null; departures: DepartureRow[] };

export function loadWorldFeeds(): {
  schema?: string;
  harvestedAt?: string;
  totalFeeds: number;
  realtimeFeeds: number;
  totalCountries: number;
  countryCounts: Record<string, number>;
  feeds: Array<Record<string, unknown>>;
};
export function listWorldFeedCountries(): Array<{ code: string; count: number }>;
export function listWorldFeeds(options?: WorldFeedOptions): WorldFeed[];
export function loadWorldStations(): {
  schema?: string;
  harvestedAt?: string;
  totalStations: number;
  totalCountries: number;
  stations: Array<Record<string, unknown>>;
};
export function searchWorldStations(query?: string, options?: { country?: string; limit?: number }): WorldStation[];
export function worldStationsNear(
  lat: number,
  lng: number,
  options?: { radiusKm?: number; country?: string; limit?: number }
): WorldStationNear[];

export function isAllowedLiveUrl(rawUrl: string | URL): boolean;
export function assertAllowedLiveUrl(rawUrl: string | URL): URL;
export function fetchEnturDepartures(
  enturStopPlaceId: string,
  options?: { stopId?: string; limit?: number; fetchImpl?: typeof fetch; clientName?: string; timeoutMs?: number }
): Promise<DepartureRow[]>;
export function fetchSwissStationboard(
  uicOrStation: string,
  options?: { stopId?: string; limit?: number; fetchImpl?: typeof fetch; timeoutMs?: number }
): Promise<DepartureRow[]>;
