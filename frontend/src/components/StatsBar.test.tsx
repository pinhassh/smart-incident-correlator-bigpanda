import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { someStats } from '../test/fixtures';
import StatsBar from './StatsBar';

describe('StatsBar', () => {
  it('leads with the reduction the engine achieved', () => {
    render(<StatsBar stats={someStats()} loading={false} />);

    expect(screen.getByText('50')).toBeInTheDocument();
    expect(screen.getByText('19')).toBeInTheDocument();
    expect(screen.getByText(/62% noise reduction/)).toBeInTheDocument();
    expect(screen.getByText(/31 fewer pages to triage/)).toBeInTheDocument();
  });

  it('exposes the reduction as an accessible meter', () => {
    render(<StatsBar stats={someStats()} loading={false} />);

    const meter = screen.getByRole('meter', { name: /noise reduction/i });
    expect(meter).toHaveAttribute('aria-valuenow', '62');
    expect(meter).toHaveAttribute('aria-valuemax', '100');
  });

  it('breaks incidents down by severity', () => {
    render(<StatsBar stats={someStats()} loading={false} />);

    expect(screen.getByText('Critical').parentElement).toHaveTextContent('2');
    expect(screen.getByText('Warning').parentElement).toHaveTextContent('10');
    expect(screen.getByText('Info').parentElement).toHaveTextContent('7');
  });

  it('shows the correlation window in minutes', () => {
    render(<StatsBar stats={someStats()} loading={false} />);

    expect(screen.getByText('Correlation window').parentElement).toHaveTextContent('10m');
  });

  it('reports 0% rather than NaN for an empty database', () => {
    render(
      <StatsBar
        stats={someStats({ totalAlerts: 0, totalIncidents: 0, reductionRate: 0 })}
        loading={false}
      />,
    );

    expect(screen.getByText(/0% noise reduction/)).toBeInTheDocument();
  });

  it('shows a loading state before the first response', () => {
    render(<StatsBar stats={null} loading />);

    expect(screen.getByText(/loading statistics/i)).toBeInTheDocument();
  });
});
