import { Incident, IncidentStatus, Prisma } from '../../prisma/generated/client';

import { CorrelationStore, IncidentSnapshot } from './rules/rule.interface';

/** Fields a rule may read; anything else stays out of reach on purpose. */
const SNAPSHOT_SELECT = {
  id: true,
  fingerprint: true,
  service: true,
  status: true,
  severity: true,
  firstSeen: true,
  lastSeen: true,
  alertCount: true,
  hosts: true,
  triggeredByRule: true,
  mergedIntoId: true,
} satisfies Prisma.IncidentSelect;

type SelectedIncident = Pick<Incident, keyof typeof SNAPSHOT_SELECT>;

/**
 * Postgres-backed {@link CorrelationStore}.
 *
 * Constructed per ingest around the active transaction client, so every read a
 * rule performs sees the same snapshot as the writes that follow it. Passing
 * the transaction in rather than holding a long-lived client is what keeps the
 * whole placement decision atomic.
 *
 * Every query is index-backed and scoped to OPEN incidents:
 * `Incident_status_fingerprint_lastSeen_idx` serves the fingerprint lookup,
 * `Alert_tags_idx` (GIN) the dependency lookup. Bounding reads by live
 * incidents rather than by history is what keeps per-alert cost flat as the
 * alert table grows.
 */
export class PrismaCorrelationStore implements CorrelationStore {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  async findOpenIncidentByFingerprint(fingerprint: string): Promise<IncidentSnapshot | null> {
    // At most one row can match: `incident_open_fingerprint_uniq` makes a
    // second OPEN incident on the same fingerprint impossible.
    const incident = await this.tx.incident.findFirst({
      where: { fingerprint, status: IncidentStatus.OPEN },
      select: SNAPSHOT_SELECT,
    });

    return incident ? toSnapshot(incident) : null;
  }

  async findIncidentById(id: string): Promise<IncidentSnapshot | null> {
    const incident = await this.tx.incident.findUnique({
      where: { id },
      select: SNAPSHOT_SELECT,
    });

    return incident ? toSnapshot(incident) : null;
  }

  async findOpenRootIncidentsByService(
    service: string,
    excludeId?: string,
  ): Promise<IncidentSnapshot[]> {
    const incidents = await this.tx.incident.findMany({
      where: { ...openRoots(excludeId), service },
      select: SNAPSHOT_SELECT,
      orderBy: { lastSeen: 'desc' },
    });

    return incidents.map(toSnapshot);
  }

  async findOpenRootIncidentsDependingOn(
    service: string,
    excludeId?: string,
  ): Promise<IncidentSnapshot[]> {
    const incidents = await this.tx.incident.findMany({
      where: {
        ...openRoots(excludeId),
        // Incidents do not carry tags; their alerts do. The GIN index on
        // Alert.tags makes this containment check cheap.
        alerts: { some: { tags: { has: `dependency:${service}` } } },
      },
      select: SNAPSHOT_SELECT,
      orderBy: { lastSeen: 'desc' },
    });

    return incidents.map(toSnapshot);
  }

  async findOpenRootIncidentsByHost(host: string, excludeId?: string): Promise<IncidentSnapshot[]> {
    const incidents = await this.tx.incident.findMany({
      where: { ...openRoots(excludeId), hosts: { has: host } },
      select: SNAPSHOT_SELECT,
      orderBy: { lastSeen: 'desc' },
    });

    return incidents.map(toSnapshot);
  }
}

/**
 * Filter for incidents that are live and not already someone's symptom.
 * `mergedIntoId: null` is what "root" means throughout the engine.
 */
function openRoots(excludeId?: string): Prisma.IncidentWhereInput {
  return {
    status: IncidentStatus.OPEN,
    mergedIntoId: null,
    ...(excludeId ? { id: { not: excludeId } } : {}),
  };
}

function toSnapshot(incident: SelectedIncident): IncidentSnapshot {
  return { ...incident };
}
