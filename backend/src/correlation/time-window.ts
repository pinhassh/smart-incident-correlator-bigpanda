/** A half-open activity span of an incident, in event time. */
export interface TimeSpan {
  firstSeen: Date;
  lastSeen: Date;
}

/**
 * Distance in milliseconds from an instant to a span; `0` when it falls inside.
 *
 * Measuring against the whole span rather than only against `lastSeen` is what
 * makes ingestion order-independent. Delivery is at-least-once and unordered:
 * an alert timestamped 09:40:25 can arrive after one timestamped 09:41:00.
 * Comparing only forwards would push that late arrival outside the window and
 * split one incident in two.
 *
 * @param instant Event time of the alert being placed.
 * @param span Incident's current activity span.
 * @returns Milliseconds to the nearest edge of the span, or 0 if inside.
 */
export function gapToSpanMs(instant: Date, span: TimeSpan): number {
  const t = instant.getTime();
  const first = span.firstSeen.getTime();
  const last = span.lastSeen.getTime();

  if (t < first) return first - t;
  if (t > last) return t - last;
  return 0;
}

/**
 * Distance in milliseconds between two spans; `0` when they overlap.
 *
 * Used by the dependency rule, which relates two incidents rather than an
 * incident and a single alert.
 *
 * @param a First span.
 * @param b Second span.
 * @returns Milliseconds between the spans, or 0 if they overlap.
 */
export function gapBetweenSpansMs(a: TimeSpan, b: TimeSpan): number {
  if (a.lastSeen.getTime() < b.firstSeen.getTime()) {
    return b.firstSeen.getTime() - a.lastSeen.getTime();
  }
  if (b.lastSeen.getTime() < a.firstSeen.getTime()) {
    return a.firstSeen.getTime() - b.lastSeen.getTime();
  }
  return 0;
}
