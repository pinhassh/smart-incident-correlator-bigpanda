/** Severity levels, mirroring the API's enum. */
export type Severity = 'INFO' | 'WARNING' | 'CRITICAL';

/** Incident lifecycle, mirroring the API's enum. */
export type IncidentStatus = 'OPEN' | 'CLOSED';

/** A raw alert as stored by the collector. */
export interface Alert {
  id: string;
  timestamp: string;
  host: string;
  service: string;
  severity: Severity;
  message: string;
  tags: string[];
  fingerprint: string;
  receivedAt: string;
  incidentId: string | null;
}

/** An incident row in the list. */
export interface IncidentSummary {
  id: string;
  title: string;
  service: string;
  status: IncidentStatus;
  severity: Severity;
  firstSeen: string;
  lastSeen: string;
  fingerprint: string;
  triggeredByRule: string;
  correlationReason: string;
  /** Alerts on this incident plus every merged child. */
  alertCount: number;
  /** Alerts filed directly on this incident. */
  directAlertCount: number;
  hosts: string[];
  /** Services pulled in through merged children. */
  impactedServices: string[];
  mergedIncidentCount: number;
  isRootCause: boolean;
}

/** A symptom incident nested under its root cause. */
export interface MergedChild extends IncidentSummary {
  alerts: Alert[];
}

/** An incident with everything the detail panel shows. */
export interface IncidentDetail extends IncidentSummary {
  alerts: Alert[];
  mergedChildren: MergedChild[];
}

/** One correlation decision from the audit trail. */
export interface EvidenceEntry {
  id: string;
  alertId: string;
  incidentId: string;
  rule: string;
  action: 'CREATED' | 'ATTACHED' | 'MERGED';
  reason: string;
  details: Record<string, unknown>;
  createdAt: string;
}

/** Headline numbers for the stats bar. */
export interface CorrelationStats {
  totalAlerts: number;
  totalIncidents: number;
  reductionRate: number;
  bySeverity: Record<Severity, number>;
  openIncidents: number;
  mergedIncidents: number;
  correlationWindowSeconds: number;
  activeRules: string[];
}

/** Filters bound to the query string of `GET /incidents`. */
export interface IncidentFilters {
  severity: Severity[];
  status?: IncidentStatus;
  service?: string;
  host?: string;
  q?: string;
  sortBy: 'lastSeen' | 'firstSeen' | 'alertCount' | 'severity';
  sortDir: 'asc' | 'desc';
}

/** Filters as the console starts up: everything, newest first. */
export const DEFAULT_FILTERS: IncidentFilters = {
  severity: [],
  sortBy: 'lastSeen',
  sortDir: 'desc',
};
