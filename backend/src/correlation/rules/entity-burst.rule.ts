import { gapToSpanMs } from '../time-window';
import { CorrelationRule, NormalizedAlert, RuleContext, RuleDecision } from './rule.interface';

/** Name used in `CORRELATION_RULES` and stored on every decision. */
export const ENTITY_BURST_RULE = 'entity-burst';

/**
 * Host-level rule: when one machine reports several *different* failures at
 * once, the machine is the incident.
 *
 * The fingerprint rule groups by what broke. This one groups by where. A host
 * that starts failing hardware, filling its disk and losing its network within
 * the same window produces three unrelated-looking incidents; an engineer needs
 * one page saying "this box is sick", not three saying "and another thing".
 *
 * Distinctness is the trigger, not volume. Two hundred repeats of one message
 * from one host is already a single incident by fingerprint, and it says
 * nothing about the host itself -- it is one broken thing being loud. Three
 * *different* failures on the same host in the same window is a different
 * claim, and the threshold is `ENTITY_BURST_THRESHOLD`.
 *
 * ## This rule does not fire on the sample data, by design
 *
 * No host in `sample_alerts.json` produces more than one distinct problem
 * message: `web-03` only ever reports 502s, `db-01` only query latency,
 * `fraud-01` only OutOfMemoryError, `cache-02` only memory pressure. The
 * highest distinct-failure count on any host is 1, against a threshold of 3.
 *
 * It is kept in the pipeline anyway because the correlation model would be
 * incomplete without an entity dimension, and it is proven by a unit test
 * against synthetic data rather than by the sample. Reporting it as a
 * contributor to the 50 -> 19 reduction would be a fabrication; the number
 * comes entirely from the fingerprint and dependency rules.
 */
export class EntityBurstRule implements CorrelationRule {
  readonly name = ENTITY_BURST_RULE;

  async evaluate(alert: NormalizedAlert, ctx: RuleContext): Promise<RuleDecision | null> {
    if (!ctx.placement) return null;

    const placed = await ctx.store.findIncidentById(ctx.placement.incidentId);
    if (!placed) return null;

    const rootId = placed.mergedIntoId ?? placed.id;
    const candidates = await ctx.store.findOpenRootIncidentsByHost(alert.host);

    const burst = candidates.filter(
      (candidate) =>
        // A host incident is the output of this rule, never an input -- it
        // already represents the host, so counting it would let a single
        // grouping re-trigger the rule forever.
        candidate.triggeredByRule !== ENTITY_BURST_RULE &&
        gapToSpanMs(alert.timestamp, candidate) <= ctx.windowMs,
    );

    // Distinct failures, not distinct incidents: two incidents sharing a
    // fingerprint are the same problem recurring.
    const distinctFingerprints = new Set(burst.map((candidate) => candidate.fingerprint));
    if (distinctFingerprints.size < ctx.entityBurstThreshold) return null;

    // Already grouped by an earlier alert in the same burst.
    if (burst.every((candidate) => candidate.id === rootId) || burst.length < 2) return null;

    return {
      action: 'GROUP_BY_HOST',
      host: alert.host,
      sourceIncidentIds: burst.map((candidate) => candidate.id),
      reason:
        `${distinctFingerprints.size} distinct failures on ${alert.host} within ` +
        `${Math.round(ctx.windowMs / 1000)}s, so the host itself is the incident.`,
      details: {
        host: alert.host,
        distinctFailures: distinctFingerprints.size,
        threshold: ctx.entityBurstThreshold,
        windowSeconds: Math.round(ctx.windowMs / 1000),
        groupedIncidentIds: burst.map((candidate) => candidate.id),
        fingerprints: [...distinctFingerprints],
      },
    };
  }
}
