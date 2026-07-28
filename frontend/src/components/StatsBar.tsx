import type { CorrelationStats } from '../types';

interface Props {
  stats: CorrelationStats | null;
  loading: boolean;
}

/**
 * The console's headline.
 *
 * The reduction is a single ratio against a limit, so it is a **meter** rather
 * than a two-slice pie: the track is the alerts an operator would have had to
 * read, the fill is what the engine removed, and the two are directly
 * comparable because they share a baseline.
 *
 * The lead number is a hero figure rather than a chart because there is exactly
 * one of it. Everything supporting it sits in a row of stat tiles.
 */
export default function StatsBar({ stats, loading }: Props) {
  if (loading && !stats) {
    return (
      <section className="stats-bar" aria-busy="true">
        <p className="muted">Loading statistics…</p>
      </section>
    );
  }

  if (!stats) return null;

  const percent = Math.round(stats.reductionRate * 100);
  const removed = stats.totalAlerts - stats.totalIncidents;

  return (
    <section className="stats-bar" aria-label="Correlation summary">
      <div className="hero">
        <p className="hero-figure">
          <span className="hero-from">{stats.totalAlerts}</span>
          <span className="hero-arrow" aria-hidden="true">
            →
          </span>
          <span className="hero-to">{stats.totalIncidents}</span>
        </p>
        <p className="hero-label">
          {stats.totalAlerts} alerts correlated into {stats.totalIncidents} incidents
        </p>

        <div
          className="meter"
          role="meter"
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Noise reduction"
        >
          <div className="meter-fill" style={{ width: `${percent}%` }} />
        </div>
        <p className="meter-caption">
          <strong>{percent}% noise reduction</strong>
          <span className="muted"> · {removed} fewer pages to triage</span>
        </p>
      </div>

      <dl className="kpi-row">
        <StatTile label="Critical" value={stats.bySeverity.CRITICAL} tone="critical" />
        <StatTile label="Warning" value={stats.bySeverity.WARNING} tone="warning" />
        <StatTile label="Info" value={stats.bySeverity.INFO} tone="info" />
        <StatTile
          label="Merged as symptoms"
          value={stats.mergedIncidents}
          hint="Incidents folded into a root cause"
        />
        <StatTile
          label="Correlation window"
          value={`${Math.round(stats.correlationWindowSeconds / 60)}m`}
          hint={`Rules: ${stats.activeRules.join(' → ')}`}
        />
      </dl>
    </section>
  );
}

interface TileProps {
  label: string;
  value: number | string;
  tone?: 'critical' | 'warning' | 'info';
  hint?: string;
}

/** Label, value, and an optional hint. The value never wears the status colour. */
function StatTile({ label, value, tone, hint }: TileProps) {
  return (
    <div className="stat-tile" title={hint}>
      <dt className="stat-label">
        {tone && <span className={`tone-dot tone-${tone}`} aria-hidden="true" />}
        {label}
      </dt>
      <dd className="stat-value">{value}</dd>
    </div>
  );
}
