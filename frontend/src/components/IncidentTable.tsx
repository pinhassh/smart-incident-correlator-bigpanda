import type { IncidentSummary } from '../types';
import SeverityBadge from './SeverityBadge';

interface Props {
  incidents: IncidentSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  loading: boolean;
  error: string | null;
}

/** "4m ago" against the newest event in the dataset, not against now(). */
function relativeTo(latest: number, iso: string): string {
  const seconds = Math.round((latest - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return `${seconds}s earlier`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m earlier`;
  return `${Math.round(seconds / 3600)}h earlier`;
}

/**
 * The incident list.
 *
 * Times are shown relative to the newest event in the data rather than to the
 * wall clock. The sample is historical, so "18 days ago" on every row would be
 * true and useless; what an operator reads a list like this for is how the
 * incidents sit relative to each other.
 */
export default function IncidentTable({ incidents, selectedId, onSelect, loading, error }: Props) {
  if (error) {
    return (
      <div className="panel state-error" role="alert">
        <strong>Could not load incidents.</strong>
        <p className="muted">{error}</p>
      </div>
    );
  }

  if (loading && incidents.length === 0) {
    return (
      <div className="panel state-loading" aria-busy="true">
        Loading incidents…
      </div>
    );
  }

  if (incidents.length === 0) {
    return (
      <div className="panel state-empty">
        <strong>No incidents match these filters.</strong>
        <p className="muted">
          Clear the filters, or run <code>npm run seed</code> if the database is empty.
        </p>
      </div>
    );
  }

  const latest = Math.max(...incidents.map((incident) => new Date(incident.lastSeen).getTime()));

  return (
    <table className="incident-table">
      <caption className="visually-hidden">
        Correlated incidents. Select a row to see its alerts and correlation evidence.
      </caption>
      <thead>
        <tr>
          <th scope="col">Severity</th>
          <th scope="col">Incident</th>
          <th scope="col">Service</th>
          <th scope="col" className="numeric">
            Alerts
          </th>
          <th scope="col">Hosts</th>
          <th scope="col">Last seen</th>
        </tr>
      </thead>
      <tbody>
        {incidents.map((incident) => (
          <tr
            key={incident.id}
            className={incident.id === selectedId ? 'row-selected' : undefined}
            aria-selected={incident.id === selectedId}
          >
            <td>
              <SeverityBadge severity={incident.severity} />
            </td>
            <td>
              <button type="button" className="row-title" onClick={() => onSelect(incident.id)}>
                {incident.title}
              </button>
              <p className="row-reason" title={incident.correlationReason}>
                <span className="rule-chip">{incident.triggeredByRule}</span>
                {incident.correlationReason}
              </p>
              {incident.isRootCause && (
                <p className="row-rootcause">
                  Root cause of {incident.mergedIncidentCount}{' '}
                  {incident.mergedIncidentCount === 1 ? 'incident' : 'incidents'} ·{' '}
                  {incident.impactedServices.join(', ')} impacted
                </p>
              )}
            </td>
            <td className="mono">{incident.service}</td>
            <td className="numeric">
              <span className="count-badge">{incident.alertCount}</span>
            </td>
            <td className="mono host-cell">
              {incident.hosts.length <= 2
                ? incident.hosts.join(', ')
                : `${incident.hosts[0]} +${incident.hosts.length - 1}`}
            </td>
            <td className="mono nowrap">
              {new Date(incident.lastSeen).toISOString().slice(11, 19)}
              <span className="muted"> · {relativeTo(latest, incident.lastSeen)}</span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
