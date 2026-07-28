import { IncidentStatus, Severity } from '../../../prisma/generated/client';

/**
 * An inbound alert after edge normalisation: severity mapped onto the enum,
 * timestamp parsed, fingerprint derived.
 */
export interface NormalizedAlert {
  id: string;
  timestamp: Date;
  host: string;
  service: string;
  severity: Severity;
  message: string;
  tags: string[];
  /** Grouping key from {@link computeFingerprint}. */
  fingerprint: string;
  /** Message with variable parts collapsed; surfaced as evidence in the UI. */
  normalizedMessage: string;
}

/** The fields of an incident a rule is allowed to reason about. */
export interface IncidentSnapshot {
  id: string;
  fingerprint: string;
  service: string;
  status: IncidentStatus;
  severity: Severity;
  firstSeen: Date;
  lastSeen: Date;
  alertCount: number;
  hosts: string[];
  triggeredByRule: string;
  mergedIntoId: string | null;
}

/**
 * Read-only view of correlation state.
 *
 * Rules depend on this port rather than on Prisma directly, for two reasons:
 * every rule becomes unit-testable against an in-memory fake with no database,
 * and rules stay incapable of writing -- they decide, the service applies. A
 * rule that could mutate could also leave the store half-updated when a later
 * rule in the pipeline fails.
 *
 * Every method is scoped to OPEN, unmerged incidents. That scoping is the
 * scalability story: work per alert stays proportional to the number of live
 * incidents, not to the size of the alert table.
 */
export interface CorrelationStore {
  /**
   * The single OPEN incident for a fingerprint, if one exists.
   *
   * At most one can exist -- the partial unique index
   * `incident_open_fingerprint_uniq` enforces that in Postgres -- so this is an
   * exact lookup rather than a "pick the best candidate" scan.
   */
  findOpenIncidentByFingerprint(fingerprint: string): Promise<IncidentSnapshot | null>;

  /** Any incident by id, regardless of status. */
  findIncidentById(id: string): Promise<IncidentSnapshot | null>;

  /** OPEN root incidents belonging to a service. */
  findOpenRootIncidentsByService(service: string, excludeId?: string): Promise<IncidentSnapshot[]>;

  /**
   * OPEN root incidents holding at least one alert tagged `dependency:<service>`.
   * Backed by the GIN index on `Alert.tags`.
   */
  findOpenRootIncidentsDependingOn(
    service: string,
    excludeId?: string,
  ): Promise<IncidentSnapshot[]>;

  /** OPEN root incidents that have seen alerts from a host. */
  findOpenRootIncidentsByHost(host: string, excludeId?: string): Promise<IncidentSnapshot[]>;
}

/** Place the alert in a new incident. */
export interface CreateDecision {
  action: 'CREATE';
  reason: string;
  details: Record<string, unknown>;
  /**
   * An OPEN incident with the same fingerprint that has aged past the window
   * and must be closed first. Without this the partial unique index would
   * reject the new incident.
   */
  closeIncidentId?: string;
}

/** Place the alert in an existing incident. */
export interface AttachDecision {
  action: 'ATTACH';
  incidentId: string;
  reason: string;
  details: Record<string, unknown>;
}

/**
 * Fold one or more incidents into another; the target is the root cause.
 *
 * Sources are plural because a single cause can claim several symptom
 * incidents at once -- when the cause is detected after its symptoms, every
 * incident already waiting on it is absorbed in one decision.
 */
export interface MergeDecision {
  action: 'MERGE';
  sourceIncidentIds: string[];
  targetIncidentId: string;
  reason: string;
  details: Record<string, unknown>;
}

/** Fold several incidents into a new host-scoped incident. */
export interface GroupByHostDecision {
  action: 'GROUP_BY_HOST';
  host: string;
  sourceIncidentIds: string[];
  reason: string;
  details: Record<string, unknown>;
}

export type RuleDecision = CreateDecision | AttachDecision | MergeDecision | GroupByHostDecision;

/** Where the alert currently sits, once a placement rule has run. */
export interface Placement {
  incidentId: string;
  created: boolean;
}

/** Everything a rule may read while deciding. */
export interface RuleContext {
  readonly store: CorrelationStore;
  /** Correlation window in milliseconds, from `CORRELATION_WINDOW_MINUTES`. */
  readonly windowMs: number;
  /** Distinct concurrent failures on one host before it is treated as sick. */
  readonly entityBurstThreshold: number;
  /**
   * Set by the placement rule and read by the rules that follow. Undefined
   * while placement is still being decided.
   */
  placement?: Placement;
}

/**
 * One correlation strategy.
 *
 * Rules are pure decision functions over {@link RuleContext}. They run in the
 * order given by `CORRELATION_RULES`, and each may decline by returning `null`.
 * Adding a strategy means adding one file and one name to that list; nothing in
 * {@link CorrelationService} needs to change.
 */
export interface CorrelationRule {
  readonly name: string;
  evaluate(alert: NormalizedAlert, ctx: RuleContext): Promise<RuleDecision | null>;
}
