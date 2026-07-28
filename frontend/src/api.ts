import type {
  CorrelationStats,
  EnrichmentResult,
  EvidenceEntry,
  IncidentDetail,
  IncidentFilters,
  IncidentSummary,
} from './types';

/**
 * Relative base path.
 *
 * Vite proxies `/api` to the collector in development and the same path is
 * served by whatever fronts both in production, so the host is never hard-coded
 * into the bundle.
 */
const BASE = '/api/v1';

/** An API call that came back with a non-2xx status. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Correlation id from the error envelope, for matching against the logs. */
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * Performs a request and unwraps the API's error envelope.
 *
 * The envelope carries a `requestId`; surfacing it in the UI is what lets a
 * user report a failure that can actually be found in the logs.
 */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}${path}`, init);

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      message?: string | string[];
      requestId?: string;
    } | null;

    const message = Array.isArray(body?.message)
      ? body.message.join('; ')
      : (body?.message ?? `Request failed with status ${response.status}`);

    throw new ApiError(message, response.status, body?.requestId);
  }

  return response.json() as Promise<T>;
}

/** Builds the query string for `GET /incidents`. */
export function toQueryString(filters: IncidentFilters): string {
  const params = new URLSearchParams();

  // Repeated rather than comma-joined: a service name could contain a comma.
  filters.severity.forEach((severity) => params.append('severity', severity));

  if (filters.status) params.set('status', filters.status);
  if (filters.service) params.set('service', filters.service);
  if (filters.host) params.set('host', filters.host);
  if (filters.q) params.set('q', filters.q);

  params.set('sortBy', filters.sortBy);
  params.set('sortDir', filters.sortDir);
  params.set('limit', '500');

  return params.toString();
}

/** Fetches the headline statistics. */
export const fetchStats = (): Promise<CorrelationStats> => request<CorrelationStats>('/stats');

/** Fetches root incidents matching the filters. */
export const fetchIncidents = (
  filters: IncidentFilters,
): Promise<{ total: number; incidents: IncidentSummary[] }> =>
  request(`/incidents?${toQueryString(filters)}`);

/** Fetches one incident with its alerts and merged children. */
export const fetchIncident = (id: string): Promise<IncidentDetail> =>
  request<IncidentDetail>(`/incidents/${encodeURIComponent(id)}`);

/** Fetches the correlation decision trail for an incident. */
export const fetchEvidence = (id: string): Promise<EvidenceEntry[]> =>
  request<EvidenceEntry[]>(`/incidents/${encodeURIComponent(id)}/evidence`);

/**
 * Requests an AI analysis of an incident.
 *
 * Rejects with a 503 `ApiError` when enrichment is switched off, which is the
 * default and what the console renders as the disabled state.
 */
export const enrichIncident = (id: string, force = false): Promise<EnrichmentResult> =>
  request<EnrichmentResult>(`/incidents/${encodeURIComponent(id)}/enrich`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ force }),
  });
