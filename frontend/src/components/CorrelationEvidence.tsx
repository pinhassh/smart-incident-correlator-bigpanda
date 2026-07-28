import type { EvidenceEntry, IncidentDetail } from '../types';

interface Props {
  incident: IncidentDetail;
  evidence: EvidenceEntry[];
  loading: boolean;
  error: string | null;
}

/** Detail keys worth surfacing, in the order an operator would read them. */
const DETAIL_ORDER = [
  'fingerprint',
  'normalizedMessage',
  'gapSeconds',
  'windowSeconds',
  'matchedTag',
  'direction',
  'dependencyService',
  'causeService',
  'impactedServices',
  'distinctFailures',
  'threshold',
];

const LABELS: Record<string, string> = {
  fingerprint: 'Fingerprint',
  normalizedMessage: 'Normalised message',
  gapSeconds: 'Gap from incident',
  windowSeconds: 'Correlation window',
  matchedTag: 'Matched tag',
  direction: 'Detection direction',
  dependencyService: 'Depends on',
  causeService: 'Root-cause service',
  impactedServices: 'Impacted services',
  distinctFailures: 'Distinct failures',
  threshold: 'Threshold',
};

function formatValue(key: string, value: unknown): string {
  if (Array.isArray(value)) return value.join(', ');
  if (key === 'gapSeconds' || key === 'windowSeconds') return `${String(value)}s`;
  return String(value);
}

/**
 * Why these alerts are one incident.
 *
 * This panel is the answer to the requirement that a user can reach every piece
 * of information and analysis behind a grouping. It is not a summary written
 * after the fact: each entry is a `CorrelationDecision` row written by the
 * engine at the moment it decided, so what is displayed is what actually
 * happened rather than a plausible reconstruction.
 */
export default function CorrelationEvidence({ incident, evidence, loading, error }: Props) {
  if (error) {
    return (
      <div className="state-error" role="alert">
        <strong>Could not load the evidence trail.</strong>
        <p className="muted">{error}</p>
      </div>
    );
  }

  if (loading)
    return (
      <p className="muted" aria-busy="true">
        Loading evidence…
      </p>
    );

  if (evidence.length === 0) {
    return <p className="muted">No decisions recorded for this incident.</p>;
  }

  const merges = evidence.filter((entry) => entry.action === 'MERGED');

  return (
    <div className="evidence">
      <section className="evidence-summary">
        <h4>Grouping key</h4>
        <dl className="kv">
          <dt>Fingerprint</dt>
          <dd className="mono">{incident.fingerprint}</dd>
          <dt>Rule that opened it</dt>
          <dd>
            <span className="rule-chip">{incident.triggeredByRule}</span>
          </dd>
          <dt>Reason</dt>
          <dd>{incident.correlationReason}</dd>
        </dl>
        <p className="muted evidence-note">
          The fingerprint is <code>service</code> plus the message with variable parts replaced by{' '}
          <code>#</code>. Host is deliberately excluded, which is why alerts from several machines
          in one service group together.
        </p>
      </section>

      {merges.length > 0 && (
        <section className="evidence-merge">
          <h4>Root cause</h4>
          <div className="merge-tree">
            <div className="merge-node merge-root">
              <span className="merge-role">Cause</span>
              <span className="mono">{incident.service}</span>
              <span className="muted"> · {incident.directAlertCount} alerts</span>
            </div>
            {incident.mergedChildren.map((child) => (
              <div key={child.id} className="merge-node merge-child">
                <span className="merge-role">Symptom</span>
                <span className="mono">{child.service}</span>
                <span className="muted"> · {child.alertCount} alerts</span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section>
        <h4>Decision trail</h4>
        <ol className="evidence-list">
          {evidence.map((entry) => {
            const details = DETAIL_ORDER.filter((key) => entry.details[key] !== undefined);

            return (
              <li key={entry.id} className="evidence-entry">
                <div className="evidence-head">
                  <span className={`action-chip action-${entry.action.toLowerCase()}`}>
                    {entry.action}
                  </span>
                  <span className="rule-chip">{entry.rule}</span>
                  <span className="mono muted">{entry.alertId}</span>
                </div>
                <p className="evidence-reason">{entry.reason}</p>
                {details.length > 0 && (
                  <dl className="kv kv-compact">
                    {details.map((key) => (
                      <span key={key} className="kv-pair">
                        <dt>{LABELS[key] ?? key}</dt>
                        <dd className="mono">{formatValue(key, entry.details[key])}</dd>
                      </span>
                    ))}
                  </dl>
                )}
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
