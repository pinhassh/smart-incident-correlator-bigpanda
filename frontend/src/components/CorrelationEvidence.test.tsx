import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { aRootCauseIncident, evidenceTrail } from '../test/fixtures';
import CorrelationEvidence from './CorrelationEvidence';

function renderEvidence(overrides: Partial<Parameters<typeof CorrelationEvidence>[0]> = {}) {
  return render(
    <CorrelationEvidence
      incident={aRootCauseIncident()}
      evidence={evidenceTrail()}
      loading={false}
      error={null}
      {...overrides}
    />,
  );
}

describe('CorrelationEvidence', () => {
  it('shows the grouping key and explains what it is made of', () => {
    renderEvidence();

    expect(screen.getByText('deadbeef12345678')).toBeInTheDocument();
    // The reason host is excluded is the question a reviewer will ask first.
    expect(screen.getByText(/Host is deliberately excluded/)).toBeInTheDocument();
  });

  it('renders the cause above the symptom in the merge tree', () => {
    renderEvidence();

    expect(screen.getByText('Cause').parentElement).toHaveTextContent('fraud-check');
    expect(screen.getByText('Symptom').parentElement).toHaveTextContent('payment-api');
  });

  it('lists every decision with the rule and action that produced it', () => {
    renderEvidence();

    expect(screen.getByText('CREATED')).toBeInTheDocument();
    expect(screen.getByText('MERGED')).toBeInTheDocument();
    // Twice: as the rule that opened the incident, and in the decision trail.
    expect(screen.getAllByText('fingerprint-window')).toHaveLength(2);
    expect(screen.getAllByText('dependency-merge').length).toBeGreaterThan(0);
  });

  it('surfaces the machine-readable details behind each decision', () => {
    renderEvidence();

    expect(screen.getByText('Matched tag').nextElementSibling).toHaveTextContent(
      'dependency:fraud-check',
    );
    expect(screen.getByText('Correlation window').nextElementSibling).toHaveTextContent('600s');
    expect(screen.getByText('Normalised message').nextElementSibling).toHaveTextContent(
      'timeout calling downstream fraud-check service',
    );
  });

  it('names the alert each decision was taken for', () => {
    renderEvidence();

    expect(screen.getByText('evt-0021')).toBeInTheDocument();
    expect(screen.getByText('evt-0024')).toBeInTheDocument();
  });

  it('omits the merge tree for an incident that absorbed nothing', () => {
    renderEvidence({ evidence: [evidenceTrail()[0]] });

    expect(screen.queryByText('Root cause')).not.toBeInTheDocument();
  });

  it('says so when there is nothing recorded', () => {
    renderEvidence({ evidence: [] });

    expect(screen.getByText(/No decisions recorded/)).toBeInTheDocument();
  });

  it('surfaces a load failure as an alert', () => {
    renderEvidence({ error: 'Request failed with status 500' });

    expect(screen.getByRole('alert')).toHaveTextContent('Request failed with status 500');
  });
});
