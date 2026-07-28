import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { Prisma, Severity } from '../../prisma/generated/client';
import { PrismaService } from '../prisma/prisma.service';
import { computeFingerprint, normalizeMessage } from './fingerprint';
import { PrismaCorrelationStore } from './prisma-correlation.store';
import { DependencyMergeRule } from './rules/dependency-merge.rule';
import { EntityBurstRule, ENTITY_BURST_RULE } from './rules/entity-burst.rule';
import { FingerprintWindowRule } from './rules/fingerprint-window.rule';
import {
  CorrelationRule,
  NormalizedAlert,
  RuleContext,
  RuleDecision,
} from './rules/rule.interface';
import { maxSeverity, parseSeverity } from './severity';

/** An alert as it arrives from a monitoring agent, before normalisation. */
export interface RawAlertInput {
  id: string;
  timestamp: string | Date;
  host: string;
  service: string;
  severity: string;
  message: string;
  tags?: string[];
}

/** What one recorded decision looked like, returned to the caller. */
export interface DecisionSummary {
  rule: string;
  action: string;
  reason: string;
  details: Record<string, unknown>;
}

/** Result of ingesting a single alert. */
export interface CorrelationOutcome {
  alertId: string;
  /** Incident the alert was filed under. */
  incidentId: string;
  /** Root of that incident once merges are resolved; equal to `incidentId` when unmerged. */
  rootIncidentId: string;
  fingerprint: string;
  /** True when the alert had already been ingested and was ignored. */
  duplicate: boolean;
  decisions: DecisionSummary[];
}

/** Rules available to `CORRELATION_RULES`, keyed by the name used in that list. */
const RULE_REGISTRY: Record<string, () => CorrelationRule> = {
  'fingerprint-window': () => new FingerprintWindowRule(),
  'dependency-merge': () => new DependencyMergeRule(),
  'entity-burst': () => new EntityBurstRule(),
};

const DEFAULT_RULES = ['fingerprint-window', 'dependency-merge', 'entity-burst'];
const DEFAULT_WINDOW_MINUTES = 10;
const DEFAULT_ENTITY_BURST_THRESHOLD = 3;

/**
 * Postgres raises this when a write violates a unique index. Here it means two
 * workers raced to open an incident for the same fingerprint.
 */
const UNIQUE_VIOLATION = 'P2002';

/** Attempts before a contended ingest gives up. */
const MAX_ATTEMPTS = 3;

/**
 * The correlation engine.
 *
 * Ingest is **incremental**: each alert is placed against the small set of
 * currently open incidents and nothing is recomputed. That is the difference
 * between a system that works at scale and one that does not -- re-correlating
 * a batch is O(n^2) in the number of alerts and stops being runnable well
 * before production volumes, while placing one alert costs a handful of
 * index lookups no matter how large the history grows.
 *
 * All correlation state lives in Postgres rather than in memory, so workers
 * stay stateless and scale horizontally.
 */
@Injectable()
export class CorrelationService {
  private readonly logger = new Logger(CorrelationService.name);
  private readonly rules: CorrelationRule[];
  private readonly windowMs: number;
  private readonly entityBurstThreshold: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.windowMs =
      Number(config.get('correlation.windowMinutes') ?? DEFAULT_WINDOW_MINUTES) * 60_000;
    this.entityBurstThreshold = Number(
      config.get('correlation.entityBurstThreshold') ?? DEFAULT_ENTITY_BURST_THRESHOLD,
    );
    this.rules = buildRules(config.get<string[]>('correlation.rules') ?? DEFAULT_RULES);

    this.logger.log(
      `Correlation pipeline: [${this.rules.map((r) => r.name).join(' -> ')}], ` +
        `window ${this.windowMs / 60_000}m, entity-burst threshold ${this.entityBurstThreshold}`,
    );
  }

  /** Rule names in pipeline order. Surfaced by the API for transparency. */
  get ruleNames(): string[] {
    return this.rules.map((rule) => rule.name);
  }

  /** Correlation window in seconds. */
  get windowSeconds(): number {
    return this.windowMs / 1000;
  }

  /**
   * Ingests one alert and returns where it landed.
   *
   * @param input Alert as received from the source.
   * @returns Placement, root incident and the decisions that produced them.
   */
  async ingest(input: RawAlertInput): Promise<CorrelationOutcome> {
    const alert = normalizeAlert(input);
    return this.runWithRetry((tx) => this.correlate(tx, alert));
  }

  /**
   * Ingests a batch sequentially.
   *
   * Sequential is deliberate: alerts in one batch routinely belong to the same
   * incident, and running them concurrently would have them race for the same
   * fingerprint and spend their attempts retrying each other.
   *
   * @param inputs Alerts as received.
   * @returns One outcome per input, in order.
   */
  async ingestMany(inputs: RawAlertInput[]): Promise<CorrelationOutcome[]> {
    const outcomes: CorrelationOutcome[] = [];
    for (const input of inputs) {
      outcomes.push(await this.ingest(input));
    }
    return outcomes;
  }

  /**
   * Runs the pipeline inside one transaction.
   *
   * Placement, the alert row and every decision commit together, so a crash
   * mid-pipeline can never leave an incident whose counters disagree with its
   * alerts.
   */
  private async correlate(
    tx: Prisma.TransactionClient,
    alert: NormalizedAlert,
  ): Promise<CorrelationOutcome> {
    // Idempotency. `Alert.id` is the source's own id, so a redelivered event
    // is recognised rather than double-counted. At-least-once delivery is the
    // norm for collectors, and this check is what makes replaying the whole
    // sample file twice produce identical numbers.
    const existing = await tx.alert.findUnique({
      where: { id: alert.id },
      select: { id: true, incidentId: true },
    });

    if (existing) {
      const rootIncidentId = existing.incidentId
        ? await this.resolveRoot(tx, existing.incidentId)
        : '';
      this.logger.debug(`Alert ${alert.id} already ingested; ignoring redelivery`);
      return {
        alertId: existing.id,
        incidentId: existing.incidentId ?? '',
        rootIncidentId,
        fingerprint: alert.fingerprint,
        duplicate: true,
        decisions: [],
      };
    }

    const store = new PrismaCorrelationStore(tx);
    const ctx: RuleContext = {
      store,
      windowMs: this.windowMs,
      entityBurstThreshold: this.entityBurstThreshold,
    };

    const decisions: DecisionSummary[] = [];
    let alertPersisted = false;

    for (const rule of this.rules) {
      const decision = await rule.evaluate(alert, ctx);
      if (!decision) continue;

      await this.applyDecision(tx, alert, rule, decision, ctx, decisions);

      // The alert row is written as soon as it has a home, before the merge
      // rules run, so those rules can see its tags when they query.
      if (ctx.placement && !alertPersisted) {
        await tx.alert.create({
          data: {
            id: alert.id,
            timestamp: alert.timestamp,
            host: alert.host,
            service: alert.service,
            severity: alert.severity,
            message: alert.message,
            tags: alert.tags,
            fingerprint: alert.fingerprint,
            incidentId: ctx.placement.incidentId,
          },
        });
        alertPersisted = true;
      }
    }

    if (!ctx.placement) {
      // Only reachable if the pipeline is configured without a placement rule.
      throw new Error(
        `No rule placed alert ${alert.id}. CORRELATION_RULES must include a placement rule ` +
          `such as "fingerprint-window".`,
      );
    }

    const rootIncidentId = await this.resolveRoot(tx, ctx.placement.incidentId);

    this.logger.debug(
      `Alert ${alert.id} -> incident ${ctx.placement.incidentId} (root ${rootIncidentId}) ` +
        `via [${decisions.map((d) => `${d.rule}:${d.action}`).join(', ')}]`,
    );

    return {
      alertId: alert.id,
      incidentId: ctx.placement.incidentId,
      rootIncidentId,
      fingerprint: alert.fingerprint,
      duplicate: false,
      decisions,
    };
  }

  /** Turns a rule's decision into database writes plus an audit row. */
  private async applyDecision(
    tx: Prisma.TransactionClient,
    alert: NormalizedAlert,
    rule: CorrelationRule,
    decision: RuleDecision,
    ctx: RuleContext,
    decisions: DecisionSummary[],
  ): Promise<void> {
    switch (decision.action) {
      case 'CREATE': {
        if (decision.closeIncidentId) {
          await tx.incident.update({
            where: { id: decision.closeIncidentId },
            data: { status: 'CLOSED' },
          });
        }

        const incident = await tx.incident.create({
          data: {
            fingerprint: alert.fingerprint,
            service: alert.service,
            title: alert.message,
            severity: alert.severity,
            firstSeen: alert.timestamp,
            lastSeen: alert.timestamp,
            alertCount: 1,
            hosts: [alert.host],
            triggeredByRule: rule.name,
            correlationReason: decision.reason,
          },
        });

        ctx.placement = { incidentId: incident.id, created: true };
        await this.record(tx, alert, incident.id, rule, 'CREATED', decision, decisions);
        return;
      }

      case 'ATTACH': {
        const current = await tx.incident.findUniqueOrThrow({
          where: { id: decision.incidentId },
          select: { firstSeen: true, lastSeen: true, severity: true, hosts: true },
        });

        await tx.incident.update({
          where: { id: decision.incidentId },
          data: {
            // Out-of-order delivery means an attached alert can extend either
            // edge of the span, not only the later one.
            firstSeen: alert.timestamp < current.firstSeen ? alert.timestamp : current.firstSeen,
            lastSeen: alert.timestamp > current.lastSeen ? alert.timestamp : current.lastSeen,
            severity: maxSeverity(current.severity, alert.severity),
            alertCount: { increment: 1 },
            ...(current.hosts.includes(alert.host) ? {} : { hosts: { push: alert.host } }),
          },
        });

        ctx.placement = { incidentId: decision.incidentId, created: false };
        await this.record(tx, alert, decision.incidentId, rule, 'ATTACHED', decision, decisions);
        return;
      }

      case 'MERGE': {
        for (const sourceId of decision.sourceIncidentIds) {
          if (sourceId === decision.targetIncidentId) continue;
          await this.mergeInto(tx, sourceId, decision.targetIncidentId);
          await this.record(tx, alert, sourceId, rule, 'MERGED', decision, decisions);
        }
        return;
      }

      case 'GROUP_BY_HOST': {
        const sources = await tx.incident.findMany({
          where: { id: { in: decision.sourceIncidentIds } },
          select: { id: true, severity: true, firstSeen: true, lastSeen: true },
        });
        if (sources.length === 0) return;

        const hostIncident = await tx.incident.create({
          data: {
            // Deterministic key, so the partial unique index protects host
            // incidents from concurrent duplication exactly as it does the rest.
            fingerprint: computeFingerprint(`host:${decision.host}`, 'multiple distinct failures'),
            // A host incident spans services by definition. `service` holds the
            // one that tripped the rule; the full set is rolled up from the
            // merged children at read time.
            service: alert.service,
            title: `Multiple distinct failures on ${decision.host}`,
            severity: sources.reduce<Severity>(
              (worst, s) => maxSeverity(worst, s.severity),
              Severity.INFO,
            ),
            firstSeen: new Date(Math.min(...sources.map((s) => s.firstSeen.getTime()))),
            lastSeen: new Date(Math.max(...sources.map((s) => s.lastSeen.getTime()))),
            // Owns no alerts of its own; every member alert stays on the
            // incident that already held it.
            alertCount: 0,
            hosts: [decision.host],
            triggeredByRule: ENTITY_BURST_RULE,
            correlationReason: decision.reason,
          },
        });

        for (const source of sources) {
          await this.mergeInto(tx, source.id, hostIncident.id);
          await this.record(tx, alert, source.id, rule, 'MERGED', decision, decisions);
        }
        return;
      }
    }
  }

  /**
   * Points one incident at another as its root cause.
   *
   * Alerts are deliberately left where they are. Merging is a single UPDATE
   * regardless of how many alerts the symptom holds, and the sub-structure
   * stays intact for the UI to show cause above symptom.
   *
   * Any children the source had are re-pointed at the new target, which keeps
   * the merge graph exactly one level deep -- a chain would make every read
   * walk an unbounded number of hops to find the incident to display.
   */
  private async mergeInto(
    tx: Prisma.TransactionClient,
    sourceId: string,
    targetId: string,
  ): Promise<void> {
    await tx.incident.updateMany({
      where: { mergedIntoId: sourceId },
      data: { mergedIntoId: targetId },
    });

    await tx.incident.update({
      where: { id: sourceId },
      data: { mergedIntoId: targetId },
    });
  }

  /** Follows the single merge hop, if there is one. */
  private async resolveRoot(tx: Prisma.TransactionClient, incidentId: string): Promise<string> {
    const incident = await tx.incident.findUnique({
      where: { id: incidentId },
      select: { mergedIntoId: true },
    });

    return incident?.mergedIntoId ?? incidentId;
  }

  /** Appends one row to the audit trail behind the Correlation Evidence panel. */
  private async record(
    tx: Prisma.TransactionClient,
    alert: NormalizedAlert,
    incidentId: string,
    rule: CorrelationRule,
    action: string,
    decision: RuleDecision,
    decisions: DecisionSummary[],
  ): Promise<void> {
    await tx.correlationDecision.create({
      data: {
        alertId: alert.id,
        incidentId,
        rule: rule.name,
        action,
        reason: decision.reason,
        details: decision.details as Prisma.InputJsonValue,
      },
    });

    decisions.push({
      rule: rule.name,
      action,
      reason: decision.reason,
      details: decision.details,
    });
  }

  /**
   * Runs a transaction, retrying when a concurrent worker won a race.
   *
   * The partial unique index makes the "two workers, one fingerprint" race
   * safe by rejecting the loser rather than letting both create an incident.
   * A rejection aborts the whole transaction in Postgres, so it cannot be
   * caught and patched up in place -- the fix is to run again. On the retry the
   * winner's incident is visible and the alert attaches to it.
   *
   * This is what makes the collector horizontally scalable without a
   * distributed lock or a single-writer bottleneck.
   */
  private async runWithRetry<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        return await this.prisma.$transaction(fn);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        lastError = error;
        this.logger.debug(`Unique violation on attempt ${attempt}/${MAX_ATTEMPTS}; retrying`);
      }
    }

    throw lastError;
  }
}

/** Parses and enriches an inbound alert. Pure; exported for tests. */
export function normalizeAlert(input: RawAlertInput): NormalizedAlert {
  const timestamp = input.timestamp instanceof Date ? input.timestamp : new Date(input.timestamp);
  if (Number.isNaN(timestamp.getTime())) {
    throw new RangeError(`Alert ${input.id} has an unparseable timestamp: "${input.timestamp}".`);
  }

  return {
    id: input.id,
    timestamp,
    host: input.host,
    service: input.service,
    severity: parseSeverity(input.severity),
    message: input.message,
    tags: input.tags ?? [],
    fingerprint: computeFingerprint(input.service, input.message),
    normalizedMessage: normalizeMessage(input.message),
  };
}

/** Instantiates the pipeline named by `CORRELATION_RULES`. */
function buildRules(configured: string[] | string): CorrelationRule[] {
  const names = (Array.isArray(configured) ? configured : configured.split(','))
    .map((name) => name.trim())
    .filter((name) => name.length > 0);

  return names.map((name) => {
    const factory = RULE_REGISTRY[name];
    if (!factory) {
      throw new Error(
        `Unknown correlation rule "${name}". Available: ${Object.keys(RULE_REGISTRY).join(', ')}.`,
      );
    }
    return factory();
  });
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === UNIQUE_VIOLATION;
}
