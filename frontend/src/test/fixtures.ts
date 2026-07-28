import type {
  Alert,
  CorrelationStats,
  EvidenceEntry,
  IncidentDetail,
  IncidentSummary,
} from '../types';

/** Builds an alert; every field has a sane default. */
export function anAlert(overrides: Partial<Alert> = {}): Alert {
  return {
    id: 'evt-0021',
    timestamp: '2026-07-09T09:40:00.000Z',
    host: 'pay-01',
    service: 'payment-api',
    severity: 'CRITICAL',
    message: 'Timeout calling downstream fraud-check service',
    tags: ['env:prod', 'dependency:fraud-check'],
    fingerprint: 'a1b2c3d4e5f60718',
    receivedAt: '2026-07-09T09:40:01.000Z',
    incidentId: 'inc-payments',
    ...overrides,
  };
}

/** Builds an incident summary row. */
export function anIncident(overrides: Partial<IncidentSummary> = {}): IncidentSummary {
  return {
    id: 'inc-nginx',
    title: '502 Bad Gateway on /api/checkout',
    service: 'nginx',
    status: 'OPEN',
    severity: 'CRITICAL',
    firstSeen: '2026-07-09T09:05:00.000Z',
    lastSeen: '2026-07-09T09:08:30.000Z',
    fingerprint: 'ffee0011aabb2233',
    triggeredByRule: 'fingerprint-window',
    correlationReason: 'Same fingerprint as an open incident and 30s from its activity window.',
    alertCount: 8,
    directAlertCount: 8,
    hosts: ['web-03'],
    impactedServices: [],
    mergedIncidentCount: 0,
    isRootCause: false,
    ...overrides,
  };
}

/** The fraud-check root cause with the payment-api symptom merged into it. */
export function aRootCauseIncident(): IncidentDetail {
  const symptomAlerts = ['pay-01', 'pay-02', 'pay-03'].map((host, index) =>
    anAlert({ id: `evt-002${index + 1}`, host }),
  );

  return {
    ...anIncident({
      id: 'inc-fraud',
      title: 'OutOfMemoryError in request handler',
      service: 'fraud-check',
      fingerprint: 'deadbeef12345678',
      alertCount: 17,
      directAlertCount: 5,
      hosts: ['fraud-01', 'pay-01', 'pay-02', 'pay-03'],
      impactedServices: ['payment-api'],
      mergedIncidentCount: 1,
      isRootCause: true,
      correlationReason: 'payment-api is reporting failures tagged "dependency:fraud-check".',
    }),
    aiSummary: null,
    aiProbableRootCause: null,
    aiSuggestedActions: [],
    aiModel: null,
    aiGeneratedAt: null,
    alerts: [
      anAlert({
        id: 'evt-0024',
        host: 'fraud-01',
        service: 'fraud-check',
        message: 'OutOfMemoryError in request handler',
        tags: ['env:prod'],
        timestamp: '2026-07-09T09:41:00.000Z',
      }),
    ],
    mergedChildren: [
      {
        ...anIncident({
          id: 'inc-payments',
          title: 'Timeout calling downstream fraud-check service',
          service: 'payment-api',
          alertCount: 12,
          directAlertCount: 12,
          hosts: ['pay-01', 'pay-02', 'pay-03', 'pay-04'],
        }),
        alerts: symptomAlerts,
      },
    ],
  };
}

/** Builds the evidence trail behind {@link aRootCauseIncident}. */
export function evidenceTrail(): EvidenceEntry[] {
  return [
    {
      id: 'dec-1',
      alertId: 'evt-0021',
      incidentId: 'inc-payments',
      rule: 'fingerprint-window',
      action: 'CREATED',
      reason: 'No open incident for fingerprint a1b2c3d4e5f60718; opened a new one.',
      details: {
        fingerprint: 'a1b2c3d4e5f60718',
        normalizedMessage: 'timeout calling downstream fraud-check service',
      },
      createdAt: '2026-07-09T09:40:00.000Z',
    },
    {
      id: 'dec-2',
      alertId: 'evt-0024',
      incidentId: 'inc-payments',
      rule: 'dependency-merge',
      action: 'MERGED',
      reason: 'payment-api is reporting failures tagged "dependency:fraud-check".',
      details: {
        direction: 'cause-found-symptoms',
        matchedTag: 'dependency:fraud-check',
        causeService: 'fraud-check',
        impactedServices: ['payment-api'],
        windowSeconds: 600,
      },
      createdAt: '2026-07-09T09:41:00.000Z',
    },
  ];
}

/** Builds the headline statistics for the 50 -> 19 sample. */
export function someStats(overrides: Partial<CorrelationStats> = {}): CorrelationStats {
  return {
    totalAlerts: 50,
    totalIncidents: 19,
    reductionRate: 0.62,
    bySeverity: { INFO: 7, WARNING: 10, CRITICAL: 2 },
    openIncidents: 19,
    mergedIncidents: 1,
    correlationWindowSeconds: 600,
    activeRules: ['fingerprint-window', 'dependency-merge', 'entity-burst'],
    aiEnrichmentEnabled: false,
    ...overrides,
  };
}
