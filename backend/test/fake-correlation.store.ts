import { IncidentStatus, Severity } from '../prisma/generated/client';
import { computeFingerprint, normalizeMessage } from '../src/correlation/fingerprint';
import {
  CorrelationStore,
  IncidentSnapshot,
  NormalizedAlert,
} from '../src/correlation/rules/rule.interface';

/**
 * In-memory {@link CorrelationStore} for rule unit tests.
 *
 * Rules are pure decision functions over this port, so every rule can be driven
 * through its branches without a database. The integration suite covers the
 * real Prisma implementation.
 */
export class FakeCorrelationStore implements CorrelationStore {
  private readonly incidents = new Map<string, IncidentSnapshot>();
  /** Tags of the alerts each incident holds, which rules query indirectly. */
  private readonly tagsByIncident = new Map<string, Set<string>>();

  /** Adds an incident and returns it. */
  add(incident: IncidentSnapshot, alertTags: string[] = []): IncidentSnapshot {
    this.incidents.set(incident.id, incident);
    this.tagsByIncident.set(incident.id, new Set(alertTags));
    return incident;
  }

  get(id: string): IncidentSnapshot {
    const incident = this.incidents.get(id);
    if (!incident) throw new Error(`No such incident: ${id}`);
    return incident;
  }

  async findOpenIncidentByFingerprint(fingerprint: string): Promise<IncidentSnapshot | null> {
    for (const incident of this.incidents.values()) {
      if (incident.fingerprint === fingerprint && incident.status === IncidentStatus.OPEN) {
        return incident;
      }
    }
    return null;
  }

  async findIncidentById(id: string): Promise<IncidentSnapshot | null> {
    return this.incidents.get(id) ?? null;
  }

  async findOpenRootIncidentsByService(
    service: string,
    excludeId?: string,
  ): Promise<IncidentSnapshot[]> {
    return this.openRoots(excludeId).filter((incident) => incident.service === service);
  }

  async findOpenRootIncidentsDependingOn(
    service: string,
    excludeId?: string,
  ): Promise<IncidentSnapshot[]> {
    return this.openRoots(excludeId).filter((incident) =>
      this.tagsByIncident.get(incident.id)?.has(`dependency:${service}`),
    );
  }

  async findOpenRootIncidentsByHost(host: string, excludeId?: string): Promise<IncidentSnapshot[]> {
    return this.openRoots(excludeId).filter((incident) => incident.hosts.includes(host));
  }

  private openRoots(excludeId?: string): IncidentSnapshot[] {
    return [...this.incidents.values()].filter(
      (incident) =>
        incident.status === IncidentStatus.OPEN &&
        incident.mergedIntoId === null &&
        incident.id !== excludeId,
    );
  }
}

/** Builds an incident snapshot; every field has a sane default. */
export function anIncident(overrides: Partial<IncidentSnapshot> = {}): IncidentSnapshot {
  const service = overrides.service ?? 'payment-api';
  return {
    id: 'inc-1',
    fingerprint: computeFingerprint(service, 'something broke'),
    service,
    status: IncidentStatus.OPEN,
    severity: Severity.CRITICAL,
    firstSeen: new Date('2026-07-09T09:40:00Z'),
    lastSeen: new Date('2026-07-09T09:40:50Z'),
    alertCount: 3,
    hosts: ['pay-01'],
    triggeredByRule: 'fingerprint-window',
    mergedIntoId: null,
    ...overrides,
  };
}

/** Builds a normalized alert; every field has a sane default. */
export function anAlert(overrides: Partial<NormalizedAlert> = {}): NormalizedAlert {
  const service = overrides.service ?? 'payment-api';
  const message = overrides.message ?? 'Timeout calling downstream fraud-check service';
  return {
    id: 'evt-0001',
    timestamp: new Date('2026-07-09T09:41:00Z'),
    host: 'pay-01',
    service,
    severity: Severity.CRITICAL,
    message,
    tags: [],
    fingerprint: computeFingerprint(service, message),
    normalizedMessage: normalizeMessage(message),
    ...overrides,
  };
}

/** Ten minutes, matching the default `CORRELATION_WINDOW_MINUTES`. */
export const TEN_MINUTES_MS = 10 * 60_000;
