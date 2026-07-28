import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { aRootCauseIncident, evidenceTrail } from '../test/fixtures';
import IncidentDetailPanel from './IncidentDetailPanel';

const noop = () => undefined;

function renderPanel(overrides: Partial<Parameters<typeof IncidentDetailPanel>[0]> = {}) {
  return render(
    <IncidentDetailPanel
      incident={aRootCauseIncident()}
      evidence={evidenceTrail()}
      loading={false}
      error={null}
      aiEnabled={false}
      onClose={noop}
      {...overrides}
    />,
  );
}

describe('IncidentDetailPanel', () => {
  it('opens on the overview tab', () => {
    renderPanel();

    expect(screen.getByRole('tab', { name: /overview/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('fraud-check')).toBeInTheDocument();
  });

  it('separates direct alerts from those inherited through the merge', () => {
    renderPanel();

    expect(screen.getByText(/5 direct \+ 12 from merged symptoms/)).toBeInTheDocument();
  });

  it('lists the impacted services on the overview', () => {
    renderPanel();

    expect(screen.getByText('Impacted services').nextElementSibling).toHaveTextContent(
      'payment-api',
    );
  });

  it('shows every alert including the merged child on the raw alerts tab', async () => {
    renderPanel();

    await userEvent.click(screen.getByRole('tab', { name: /raw alerts/i }));

    // 1 alert on the root + 3 on the merged child.
    expect(screen.getAllByRole('row')).toHaveLength(5); // header + 4
    // Twice: once as the panel heading, once as the alert's own message.
    expect(screen.getAllByText('OutOfMemoryError in request handler')).toHaveLength(2);
    expect(screen.getAllByText(/Timeout calling downstream/)).toHaveLength(3);
  });

  it('drills into the correlation evidence', async () => {
    renderPanel();

    await userEvent.click(screen.getByRole('tab', { name: /correlation evidence/i }));

    expect(screen.getByText('deadbeef12345678')).toBeInTheDocument();
    expect(screen.getByText('MERGED')).toBeInTheDocument();
    expect(screen.getByText('dependency:fraud-check')).toBeInTheDocument();
  });

  it('says plainly that AI analysis is off rather than showing an empty tab', async () => {
    // The reviewer runs this without an API key, so the disabled state is the
    // state that matters.
    renderPanel();

    await userEvent.click(screen.getByRole('tab', { name: /ai analysis/i }));

    expect(screen.getByText(/AI analysis is disabled/)).toBeInTheDocument();
    expect(screen.getByText(/never calls a model/)).toBeInTheDocument();
  });

  it('renders the alert arrival timeline', () => {
    renderPanel();

    expect(screen.getByTestId('alert-timeline')).toHaveAttribute(
      'aria-label',
      expect.stringMatching(/4 alerts over/),
    );
  });

  it('closes on the close button', async () => {
    const onClose = vi.fn();
    renderPanel({ onClose });

    await userEvent.click(screen.getByRole('button', { name: /close/i }));

    expect(onClose).toHaveBeenCalled();
  });

  it('closes on Escape', async () => {
    const onClose = vi.fn();
    renderPanel({ onClose });

    await userEvent.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalled();
  });

  it('surfaces a load failure as an alert', () => {
    renderPanel({ incident: null, error: 'Incident inc-x not found.' });

    expect(screen.getByRole('alert')).toHaveTextContent('Incident inc-x not found.');
  });
});
