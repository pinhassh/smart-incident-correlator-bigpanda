import { gapToSpanMs } from '../time-window';
import { CorrelationRule, NormalizedAlert, RuleContext, RuleDecision } from './rule.interface';

/** Name used in `CORRELATION_RULES` and stored on every decision. */
export const FINGERPRINT_WINDOW_RULE = 'fingerprint-window';

/**
 * The placement rule: decides which incident an alert belongs to.
 *
 * An alert joins the OPEN incident sharing its fingerprint when the two are
 * close enough in event time; otherwise it opens a new one. Everything else in
 * the pipeline refines that placement.
 *
 * Two design choices carry most of the noise reduction:
 *
 * **The window rolls from the incident's activity span, not from its start.**
 * Anchoring to `firstSeen` would cap every incident at ten minutes and split a
 * long-running problem into slices. Anchoring to the span means an incident
 * stays open as long as alerts keep arriving -- the redis cluster reporting
 * every five minutes from 10:10 to 10:25 stays one incident, because each gap
 * is 300s against a 600s window even though the total span is 900s.
 *
 * **The window is measured against `alert.timestamp`, never wall-clock time.**
 * This is the single most dangerous mistake available in this codebase. The
 * sample data is dated 2026-07-09 and is replayed long afterwards; comparing
 * against `now()` would place every alert outside every window and yield 50
 * incidents instead of 19. Event time is also the only correct choice in
 * production, where collector lag and replays are routine.
 */
export class FingerprintWindowRule implements CorrelationRule {
  readonly name = FINGERPRINT_WINDOW_RULE;

  async evaluate(alert: NormalizedAlert, ctx: RuleContext): Promise<RuleDecision> {
    const open = await ctx.store.findOpenIncidentByFingerprint(alert.fingerprint);

    if (!open) {
      return {
        action: 'CREATE',
        reason: `No open incident for fingerprint ${alert.fingerprint}; opened a new one.`,
        details: {
          fingerprint: alert.fingerprint,
          normalizedMessage: alert.normalizedMessage,
        },
      };
    }

    const gapMs = gapToSpanMs(alert.timestamp, open);
    const windowSeconds = Math.round(ctx.windowMs / 1000);

    if (gapMs <= ctx.windowMs) {
      return {
        action: 'ATTACH',
        incidentId: open.id,
        reason:
          `Same fingerprint as an open incident and ${Math.round(gapMs / 1000)}s from its ` +
          `activity window (limit ${windowSeconds}s).`,
        details: {
          fingerprint: alert.fingerprint,
          normalizedMessage: alert.normalizedMessage,
          gapSeconds: Math.round(gapMs / 1000),
          windowSeconds,
          incidentFirstSeen: open.firstSeen.toISOString(),
          incidentLastSeen: open.lastSeen.toISOString(),
        },
      };
    }

    // Same problem, but far enough away in time to be a separate occurrence.
    // The stale incident is closed in the same transaction: leaving it OPEN
    // would make the partial unique index reject the incident we are about to
    // create, and an incident nothing has reported in over a window is over.
    return {
      action: 'CREATE',
      closeIncidentId: open.id,
      reason:
        `Same fingerprint as an incident last seen ${Math.round(gapMs / 1000)}s away ` +
        `(limit ${windowSeconds}s); closed it and opened a new occurrence.`,
      details: {
        fingerprint: alert.fingerprint,
        normalizedMessage: alert.normalizedMessage,
        gapSeconds: Math.round(gapMs / 1000),
        windowSeconds,
        closedIncidentId: open.id,
      },
    };
  }
}
