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
  scheduled: string;
  expected?: string;
  scheduledLocal: string;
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
  tables: {
    stops: number;
    routes: number;
    trips: number;
    stop_times: number;
    calendar: number;
  };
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

export const ALLOWED_LIVE_HOSTS: readonly string[];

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
export function querySqliteDepartures(
  sqlitePath: string,
  stopId: string,
  options?: { at?: Date | string | number; limit?: number }
): { stop: Record<string, unknown> | null; departures: DepartureRow[] };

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
