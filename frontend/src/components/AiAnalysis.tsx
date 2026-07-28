import { useState } from 'react';

import { enrichIncident } from '../api';
import type { EnrichmentResult, IncidentDetail } from '../types';

interface Props {
  incident: IncidentDetail;
  /** From `GET /stats`; false unless a key is configured on the server. */
  enabled: boolean;
}

/** Reads the stored analysis off the incident, if enrichment has ever run. */
function storedAnalysis(incident: IncidentDetail): EnrichmentResult | null {
  if (!incident.aiSummary || !incident.aiGeneratedAt) return null;

  return {
    incidentId: incident.id,
    summary: incident.aiSummary,
    probableRootCause: incident.aiProbableRootCause ?? '',
    suggestedActions: incident.aiSuggestedActions,
    model: incident.aiModel ?? 'unknown',
    generatedAt: incident.aiGeneratedAt,
    cached: true,
  };
}

/**
 * The optional AI layer.
 *
 * Correlation is deterministic and never calls a model, so this tab is the only
 * place a model appears at all — and the console has to be fully usable with it
 * switched off, which is how it ships and how a reviewer will run it. The
 * disabled state therefore says what is off and how to turn it on, rather than
 * rendering an empty panel or a button that fails when pressed.
 */
export default function AiAnalysis({ incident, enabled }: Props) {
  const [analysis, setAnalysis] = useState<EnrichmentResult | null>(storedAnalysis(incident));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (force: boolean) => {
    setLoading(true);
    setError(null);
    try {
      setAnalysis(await enrichIncident(incident.id, force));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Enrichment failed');
    } finally {
      setLoading(false);
    }
  };

  if (!enabled && !analysis) {
    return (
      <div className="state-empty">
        <strong>AI analysis is disabled.</strong>
        <p className="muted">
          Correlation is fully deterministic and never calls a model — everything else in this
          console works without it. Set <code>ENRICHMENT_ENABLED=true</code> and provide an{' '}
          <code>ANTHROPIC_API_KEY</code> to add a written summary here.
        </p>
      </div>
    );
  }

  return (
    <div>
      <div className="ai-actions">
        <button
          type="button"
          className="filter-toggle"
          disabled={loading}
          onClick={() => run(!!analysis)}
        >
          {loading ? 'Analysing…' : analysis ? 'Regenerate' : 'Analyse this incident'}
        </button>
        {analysis && (
          <span className="muted ai-meta">
            {analysis.model} · {new Date(analysis.generatedAt).toISOString().slice(0, 19)}Z
          </span>
        )}
      </div>

      {error && (
        <div className="state-error" role="alert">
          <strong>Could not generate an analysis.</strong>
          <p className="muted">{error}</p>
        </div>
      )}

      {analysis && (
        <div className="ai-analysis">
          <h4>Summary</h4>
          <p>{analysis.summary}</p>

          <h4>Probable root cause</h4>
          <p>{analysis.probableRootCause}</p>

          <h4>Suggested actions</h4>
          <ol className="ai-actions-list">
            {analysis.suggestedActions.map((action) => (
              <li key={action}>{action}</li>
            ))}
          </ol>

          <p className="muted evidence-note">
            Generated from the incident and its correlation evidence. The grouping itself was
            decided deterministically and is not affected by this analysis.
          </p>
        </div>
      )}
    </div>
  );
}
