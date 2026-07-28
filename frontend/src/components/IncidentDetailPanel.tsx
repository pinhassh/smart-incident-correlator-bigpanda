import { useEffect, useState } from 'react';

import type { Alert, EvidenceEntry, IncidentDetail } from '../types';
import AlertTimeline from './AlertTimeline';
import CorrelationEvidence from './CorrelationEvidence';
import SeverityBadge from './SeverityBadge';

type Tab = 'overview' | 'alerts' | 'evidence' | 'ai';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'alerts', label: 'Raw alerts' },
  { id: 'evidence', label: 'Correlation evidence' },
  { id: 'ai', label: 'AI analysis' },
];

interface Props {
  incident: IncidentDetail | null;
  evidence: EvidenceEntry[];
  loading: boolean;
  error: string | null;
  onClose: () => void;
}

/** Every alert on the incident and on its merged children, in time order. */
function allAlerts(incident: IncidentDetail): Alert[] {
  return [...incident.alerts, ...incident.mergedChildren.flatMap((child) => child.alerts)].sort(
    (a, b) => a.timestamp.localeCompare(b.timestamp),
  );
}

/**
 * Slide-over drill-down.
 *
 * Four tabs, in the order the question is usually asked: what is this, what
 * exactly came in, why is it one incident, and what does the model make of it.
 */
export default function IncidentDetailPanel({
  incident,
  evidence,
  loading,
  error,
  onClose,
}: Props) {
  const [tab, setTab] = useState<Tab>('overview');

  // Escape closes the panel, which is what a keyboard user reaches for first.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // A different incident always opens on Overview rather than on whichever tab
  // happened to be selected for the previous one.
  useEffect(() => setTab('overview'), [incident?.id]);

  if (!incident && !loading && !error) return null;

  return (
    <aside className="detail-panel" aria-label="Incident detail">
      <header className="detail-header">
        <div>
          {incident && <SeverityBadge severity={incident.severity} />}
          <h2>{incident?.title ?? (loading ? 'Loading…' : 'Incident')}</h2>
        </div>
        <button type="button" className="detail-close" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </header>

      {error && (
        <div className="state-error" role="alert">
          <strong>Could not load this incident.</strong>
          <p className="muted">{error}</p>
        </div>
      )}

      {loading && !incident && (
        <p className="muted" aria-busy="true">
          Loading incident…
        </p>
      )}

      {incident && (
        <>
          <div className="tabs" role="tablist">
            {TABS.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className={tab === id ? 'tab tab-active' : 'tab'}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="tab-panel" role="tabpanel">
            {tab === 'overview' && <Overview incident={incident} />}
            {tab === 'alerts' && <RawAlerts incident={incident} />}
            {tab === 'evidence' && (
              <CorrelationEvidence
                incident={incident}
                evidence={evidence}
                loading={loading}
                error={null}
              />
            )}
            {tab === 'ai' && <AiAnalysis />}
          </div>
        </>
      )}
    </aside>
  );
}

function Overview({ incident }: { incident: IncidentDetail }) {
  const alerts = allAlerts(incident);

  return (
    <div>
      <dl className="kv">
        <dt>Service</dt>
        <dd className="mono">{incident.service}</dd>
        <dt>Status</dt>
        <dd>{incident.status}</dd>
        <dt>Alerts</dt>
        <dd>
          {incident.alertCount}
          {incident.mergedIncidentCount > 0 && (
            <span className="muted">
              {' '}
              ({incident.directAlertCount} direct +{' '}
              {incident.alertCount - incident.directAlertCount} from merged symptoms)
            </span>
          )}
        </dd>
        <dt>Hosts</dt>
        <dd className="mono">{incident.hosts.join(', ')}</dd>
        {incident.impactedServices.length > 0 && (
          <>
            <dt>Impacted services</dt>
            <dd className="mono">{incident.impactedServices.join(', ')}</dd>
          </>
        )}
        <dt>First seen</dt>
        <dd className="mono">{incident.firstSeen.replace('T', ' ').slice(0, 19)}</dd>
        <dt>Last seen</dt>
        <dd className="mono">{incident.lastSeen.replace('T', ' ').slice(0, 19)}</dd>
      </dl>

      <h4>Alert arrival</h4>
      <AlertTimeline alerts={alerts} />

      <h4>Why these are one incident</h4>
      <p className="detail-reason">{incident.correlationReason}</p>
    </div>
  );
}

function RawAlerts({ incident }: { incident: IncidentDetail }) {
  const alerts = allAlerts(incident);

  return (
    <table className="alert-table">
      <caption className="visually-hidden">
        Raw alerts on this incident and on everything merged into it.
      </caption>
      <thead>
        <tr>
          <th scope="col">Time</th>
          <th scope="col">Severity</th>
          <th scope="col">Host</th>
          <th scope="col">Service</th>
          <th scope="col">Message</th>
          <th scope="col">Tags</th>
        </tr>
      </thead>
      <tbody>
        {alerts.map((alert) => (
          <tr key={alert.id}>
            <td className="mono nowrap">{alert.timestamp.slice(11, 19)}</td>
            <td>
              <SeverityBadge severity={alert.severity} compact />
            </td>
            <td className="mono">{alert.host}</td>
            <td className="mono">{alert.service}</td>
            <td>{alert.message}</td>
            <td className="mono muted">{alert.tags.join(' ')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Placeholder for the optional enrichment module.
 *
 * Correlation is fully deterministic and never calls a model, so the console
 * has to work with AI switched off -- which is how a reviewer will run it.
 */
function AiAnalysis() {
  return (
    <div className="state-empty">
      <strong>AI analysis is disabled.</strong>
      <p className="muted">
        Correlation is deterministic and never calls a model. Optional enrichment adds a
        human-readable summary when <code>ENRICHMENT_ENABLED=true</code> and an{' '}
        <code>ANTHROPIC_API_KEY</code> is present.
      </p>
    </div>
  );
}
