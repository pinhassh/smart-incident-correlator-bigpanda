import type { Alert } from '../types';

interface Props {
  alerts: Alert[];
  /** Rendered small and unlabelled inside a table row. */
  compact?: boolean;
}

/** Timestamp shown on hover and in the accessible description. */
const timeOf = (iso: string) => new Date(iso).toISOString().slice(11, 19);

/**
 * Where an incident's alerts landed in time.
 *
 * A ticks-on-a-track strip rather than a chart with axes: there is one series,
 * the only question is "bunched or spread", and at this size axes would cost
 * more room than the data. Ticks are positioned by event time across the
 * incident's own span, so the shape is comparable between rows even though the
 * spans differ.
 *
 * A single-alert incident gets a centred tick rather than a degenerate strip
 * pinned to the left edge.
 */
export default function AlertTimeline({ alerts, compact = false }: Props) {
  if (alerts.length === 0) return null;

  const times = alerts.map((alert) => new Date(alert.timestamp).getTime());
  const first = Math.min(...times);
  const last = Math.max(...times);
  const span = last - first;

  const spanSeconds = Math.round(span / 1000);
  const description =
    alerts.length === 1
      ? `1 alert at ${timeOf(alerts[0].timestamp)}`
      : `${alerts.length} alerts over ${spanSeconds}s, from ${timeOf(
          new Date(first).toISOString(),
        )} to ${timeOf(new Date(last).toISOString())}`;

  return (
    <div
      className={compact ? 'timeline timeline-compact' : 'timeline'}
      role="img"
      aria-label={description}
      title={description}
      data-testid="alert-timeline"
    >
      <div className="timeline-track" />
      {alerts.map((alert, index) => (
        <span
          key={alert.id}
          className={`timeline-tick severity-${alert.severity.toLowerCase()}`}
          style={{ left: span === 0 ? '50%' : `${((times[index] - first) / span) * 100}%` }}
        />
      ))}
    </div>
  );
}
