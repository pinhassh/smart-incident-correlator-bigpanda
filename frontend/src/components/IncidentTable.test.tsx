import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { anIncident } from '../test/fixtures';
import IncidentTable from './IncidentTable';

const noop = () => undefined;

describe('IncidentTable', () => {
  it('renders one row per incident with its rolled-up alert count', () => {
    render(
      <IncidentTable
        incidents={[
          anIncident(),
          anIncident({ id: 'inc-db', title: 'Query latency', alertCount: 6 }),
        ]}
        selectedId={null}
        onSelect={noop}
        loading={false}
        error={null}
      />,
    );

    expect(screen.getAllByRole('row')).toHaveLength(3); // header + 2
    expect(screen.getByText('8')).toBeInTheDocument();
    expect(screen.getByText('6')).toBeInTheDocument();
  });

  it('shows the rule and the human-readable reason on every row', () => {
    render(
      <IncidentTable
        incidents={[anIncident()]}
        selectedId={null}
        onSelect={noop}
        loading={false}
        error={null}
      />,
    );

    expect(screen.getByText('fingerprint-window')).toBeInTheDocument();
    expect(screen.getByText(/Same fingerprint as an open incident/)).toBeInTheDocument();
  });

  it('marks a root cause with its blast radius', () => {
    render(
      <IncidentTable
        incidents={[
          anIncident({
            service: 'fraud-check',
            isRootCause: true,
            mergedIncidentCount: 1,
            impactedServices: ['payment-api'],
          }),
        ]}
        selectedId={null}
        onSelect={noop}
        loading={false}
        error={null}
      />,
    );

    expect(screen.getByText(/Root cause of 1 incident/)).toBeInTheDocument();
    expect(screen.getByText(/payment-api impacted/)).toBeInTheDocument();
  });

  it('collapses a long host list rather than overflowing the cell', () => {
    render(
      <IncidentTable
        incidents={[anIncident({ hosts: ['pay-01', 'pay-02', 'pay-03', 'pay-04'] })]}
        selectedId={null}
        onSelect={noop}
        loading={false}
        error={null}
      />,
    );

    expect(screen.getByText('pay-01 +3')).toBeInTheDocument();
  });

  it('selects an incident when its title is activated', async () => {
    const onSelect = vi.fn();
    render(
      <IncidentTable
        incidents={[anIncident()]}
        selectedId={null}
        onSelect={onSelect}
        loading={false}
        error={null}
      />,
    );

    await userEvent.click(screen.getByRole('button', { name: /502 Bad Gateway/ }));

    expect(onSelect).toHaveBeenCalledWith('inc-nginx');
  });

  it('marks the selected row for assistive technology', () => {
    render(
      <IncidentTable
        incidents={[anIncident()]}
        selectedId="inc-nginx"
        onSelect={noop}
        loading={false}
        error={null}
      />,
    );

    expect(screen.getAllByRole('row')[1]).toHaveAttribute('aria-selected', 'true');
  });

  it('explains an empty result instead of showing a bare table', () => {
    render(
      <IncidentTable
        incidents={[]}
        selectedId={null}
        onSelect={noop}
        loading={false}
        error={null}
      />,
    );

    expect(screen.getByText(/No incidents match these filters/)).toBeInTheDocument();
  });

  it('surfaces a load failure as an alert', () => {
    render(
      <IncidentTable
        incidents={[]}
        selectedId={null}
        onSelect={noop}
        loading={false}
        error="Request failed with status 500"
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Request failed with status 500');
  });

  it('shows a loading state before the first response', () => {
    render(<IncidentTable incidents={[]} selectedId={null} onSelect={noop} loading error={null} />);

    expect(screen.getByText(/loading incidents/i)).toBeInTheDocument();
  });
});
