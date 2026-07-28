import { gapBetweenSpansMs } from '../time-window';
import {
  CorrelationRule,
  IncidentSnapshot,
  NormalizedAlert,
  RuleContext,
  RuleDecision,
} from './rule.interface';

/** Name used in `CORRELATION_RULES` and stored on every decision. */
export const DEPENDENCY_MERGE_RULE = 'dependency-merge';

/** Tag prefix declaring "this alert was caused by a call to <service>". */
const DEPENDENCY_TAG_PREFIX = 'dependency:';

/**
 * Root-cause rule: folds symptom incidents into the incident that explains them.
 *
 * Deduplication alone still leaves an on-call engineer staring at two separate
 * pages -- "payment-api is timing out" and "fraud-check is out of memory" --
 * and it is on them to notice these are one outage. Alerts carry
 * `dependency:<service>` tags, so the system can notice instead: the incident
 * for the service being *called* is the cause, and the incidents for its
 * *callers* are symptoms.
 *
 * **The check runs in both directions on every alert, and that is the point.**
 * A stream has no ordering guarantee about which side of an outage reports
 * first. In the sample data the symptom leads: `payment-api` starts timing out
 * at 09:40:00, a full minute before `fraud-check` reports the OutOfMemoryError
 * at 09:41:00 that caused it. A one-directional rule that only looked "does
 * this alert's dependency already have an incident?" would find nothing for
 * every payment alert, and nothing would ever merge. So:
 *
 * 1. **Symptom arrives** -- the alert carries `dependency:X`. Look for an open
 *    incident on service `X`; if one exists and overlaps in time, this alert's
 *    incident is a symptom of it.
 * 2. **Cause arrives** -- the alert's own service is `X`. Look for open
 *    incidents whose alerts are tagged `dependency:X`; every one of them that
 *    overlaps in time is a symptom of this alert's incident.
 *
 * Direction 2 is what actually fires on the sample data, and it can claim
 * several waiting symptom incidents at once.
 *
 * Merging never moves alerts between incidents. The symptom incident keeps its
 * own alerts and gains a `mergedIntoId` pointer, which keeps a merge O(1)
 * instead of an UPDATE over every member row, and preserves the structure the
 * UI needs -- "fraud-check: 5 alerts, root cause" above "payment-api: 12
 * alerts, symptom".
 *
 * Time overlap is still required in both directions. Without it, any incident
 * on a popular downstream service would swallow unrelated callers hours later
 * purely because a dependency tag matched.
 */
export class DependencyMergeRule implements CorrelationRule {
  readonly name = DEPENDENCY_MERGE_RULE;

  async evaluate(alert: NormalizedAlert, ctx: RuleContext): Promise<RuleDecision | null> {
    if (!ctx.placement) return null;

    const placed = await ctx.store.findIncidentById(ctx.placement.incidentId);
    if (!placed) return null;

    // Merge depth is capped at one level, so an incident's parent is already
    // its root. Always reason about roots: a symptom that was merged an hour
    // ago must not be re-merged, and a cause that is itself a symptom must not
    // become someone's parent.
    const rootId = placed.mergedIntoId ?? placed.id;

    const asSymptom = await this.evaluateAsSymptom(alert, ctx, placed, rootId);
    if (asSymptom) return asSymptom;

    return this.evaluateAsCause(alert, ctx, placed, rootId);
  }

  /**
   * Direction 1 -- this alert declares a dependency, so its incident may be a
   * symptom of an incident on the service it depends on.
   */
  private async evaluateAsSymptom(
    alert: NormalizedAlert,
    ctx: RuleContext,
    placed: IncidentSnapshot,
    rootId: string,
  ): Promise<RuleDecision | null> {
    const dependencies = alert.tags
      .filter((tag) => tag.startsWith(DEPENDENCY_TAG_PREFIX))
      .map((tag) => tag.slice(DEPENDENCY_TAG_PREFIX.length).trim())
      .filter((service) => service.length > 0 && service !== alert.service);

    for (const dependency of dependencies) {
      const candidates = await ctx.store.findOpenRootIncidentsByService(dependency, rootId);
      const cause = this.closestOverlapping(candidates, placed, ctx.windowMs);
      if (!cause) continue;

      return {
        action: 'MERGE',
        sourceIncidentIds: [rootId],
        targetIncidentId: cause.id,
        reason:
          `Alerts here are tagged "${DEPENDENCY_TAG_PREFIX}${dependency}" and ${dependency} ` +
          `has a concurrent open incident, so this is a downstream symptom of it.`,
        details: {
          direction: 'symptom-found-cause',
          matchedTag: `${DEPENDENCY_TAG_PREFIX}${dependency}`,
          dependencyService: dependency,
          causeIncidentId: cause.id,
          causeService: cause.service,
          gapSeconds: Math.round(gapBetweenSpansMs(placed, cause) / 1000),
          windowSeconds: Math.round(ctx.windowMs / 1000),
        },
      };
    }

    return null;
  }

  /**
   * Direction 2 -- this alert's service is the one others declared a dependency
   * on, so incidents waiting on it are symptoms of this incident.
   */
  private async evaluateAsCause(
    alert: NormalizedAlert,
    ctx: RuleContext,
    placed: IncidentSnapshot,
    rootId: string,
  ): Promise<RuleDecision | null> {
    const dependents = await ctx.store.findOpenRootIncidentsDependingOn(alert.service, rootId);

    const symptoms = dependents.filter(
      (candidate) => gapBetweenSpansMs(placed, candidate) <= ctx.windowMs,
    );
    if (symptoms.length === 0) return null;

    const services = [...new Set(symptoms.map((s) => s.service))];

    return {
      action: 'MERGE',
      sourceIncidentIds: symptoms.map((s) => s.id),
      targetIncidentId: rootId,
      reason:
        `${services.join(', ')} ${services.length === 1 ? 'is' : 'are'} reporting failures ` +
        `tagged "${DEPENDENCY_TAG_PREFIX}${alert.service}" at the same time, so this incident ` +
        `is their root cause.`,
      details: {
        direction: 'cause-found-symptoms',
        matchedTag: `${DEPENDENCY_TAG_PREFIX}${alert.service}`,
        causeService: alert.service,
        symptomIncidentIds: symptoms.map((s) => s.id),
        impactedServices: services,
        windowSeconds: Math.round(ctx.windowMs / 1000),
      },
    };
  }

  /** Nearest candidate whose activity span is within the window. */
  private closestOverlapping(
    candidates: IncidentSnapshot[],
    placed: IncidentSnapshot,
    windowMs: number,
  ): IncidentSnapshot | null {
    let best: IncidentSnapshot | null = null;
    let bestGap = Number.POSITIVE_INFINITY;

    for (const candidate of candidates) {
      const gap = gapBetweenSpansMs(placed, candidate);
      if (gap <= windowMs && gap < bestGap) {
        best = candidate;
        bestGap = gap;
      }
    }

    return best;
  }
}
