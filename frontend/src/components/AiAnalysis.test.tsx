import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { aRootCauseIncident } from '../test/fixtures';
import type { IncidentDetail } from '../types';
import AiAnalysis from './AiAnalysis';

afterEach(() => vi.unstubAllGlobals());

const ANALYSIS = {
  incidentId: 'inc-fraud',
  summary: 'fraud-check ran out of memory and payment-api is timing out behind it.',
  probableRootCause: 'A memory leak in the fraud-check request handler.',
  suggestedActions: ['Restart fraud-01', 'Check heap usage since the last deploy'],
  model: 'claude-opus-5',
  generatedAt: '2026-07-28T10:00:00.000Z',
  cached: false,
};

function stubFetch(response: { ok?: boolean; status?: number; json: () => Promise<unknown> }) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, ...response });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** An incident carrying a previously stored analysis. */
function withStoredAnalysis(): IncidentDetail {
  return {
    ...aRootCauseIncident(),
    aiSummary: 'stored summary',
    aiProbableRootCause: 'stored cause',
    aiSuggestedActions: ['stored action'],
    aiModel: 'claude-opus-5',
    aiGeneratedAt: '2026-07-28T09:00:00.000Z',
  };
}

describe('AiAnalysis', () => {
  it('explains what is off and how to turn it on', () => {
    // The reviewer runs without a key, so this is the state that ships.
    render(<AiAnalysis incident={aRootCauseIncident()} enabled={false} />);

    expect(screen.getByText(/AI analysis is disabled/)).toBeInTheDocument();
    expect(screen.getByText(/ENRICHMENT_ENABLED=true/)).toBeInTheDocument();
    // The reassurance that matters: nothing else depends on it.
    expect(screen.getByText(/never calls a model/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows a stored analysis even when the server can no longer generate one', () => {
    render(<AiAnalysis incident={withStoredAnalysis()} enabled={false} />);

    expect(screen.getByText('stored summary')).toBeInTheDocument();
    expect(screen.getByText('stored action')).toBeInTheDocument();
  });

  it('generates an analysis on request', async () => {
    const fetchMock = stubFetch({ json: async () => ANALYSIS });
    render(<AiAnalysis incident={aRootCauseIncident()} enabled />);

    await userEvent.click(screen.getByRole('button', { name: /analyse this incident/i }));

    await waitFor(() => expect(screen.getByText(ANALYSIS.summary)).toBeInTheDocument());
    expect(screen.getByText(ANALYSIS.probableRootCause)).toBeInTheDocument();
    expect(screen.getByText('Restart fraud-01')).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/incidents/inc-fraud/enrich');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST' });
  });

  it('offers a regenerate once an analysis exists', async () => {
    const fetchMock = stubFetch({ json: async () => ANALYSIS });
    render(<AiAnalysis incident={withStoredAnalysis()} enabled />);

    await userEvent.click(screen.getByRole('button', { name: /regenerate/i }));

    await waitFor(() => expect(screen.getByText(ANALYSIS.summary)).toBeInTheDocument());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ force: true });
  });

  it('names the model and when it ran', () => {
    render(<AiAnalysis incident={withStoredAnalysis()} enabled />);

    expect(screen.getByText(/claude-opus-5/)).toBeInTheDocument();
    expect(screen.getByText(/2026-07-28T09:00:00Z/)).toBeInTheDocument();
  });

  it('surfaces a failure without discarding the tab', async () => {
    stubFetch({
      ok: false,
      status: 503,
      json: async () => ({ message: 'AI enrichment is rate limited. Try again shortly.' }),
    });
    render(<AiAnalysis incident={aRootCauseIncident()} enabled />);

    await userEvent.click(screen.getByRole('button', { name: /analyse/i }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('rate limited');
    expect(screen.getByRole('button')).toBeEnabled();
  });
});
