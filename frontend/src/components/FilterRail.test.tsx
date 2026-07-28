import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_FILTERS } from '../types';
import FilterRail from './FilterRail';

function renderRail(overrides: Partial<Parameters<typeof FilterRail>[0]> = {}) {
  const onChange = vi.fn();
  render(
    <FilterRail
      filters={DEFAULT_FILTERS}
      onChange={onChange}
      services={['nginx', 'postgres']}
      hosts={['web-03', 'db-01']}
      resultCount={19}
      {...overrides}
    />,
  );
  return onChange;
}

describe('FilterRail', () => {
  it('reports how many incidents are showing', () => {
    renderRail();

    expect(screen.getByText('19 incidents')).toBeInTheDocument();
  });

  it('uses the singular for a single result', () => {
    renderRail({ resultCount: 1 });

    expect(screen.getByText('1 incident')).toBeInTheDocument();
  });

  it('toggles a severity on', async () => {
    const onChange = renderRail();

    await userEvent.click(screen.getByRole('checkbox', { name: /critical/i }));

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ severity: ['CRITICAL'] }));
  });

  it('toggles a severity back off', async () => {
    const onChange = renderRail({ filters: { ...DEFAULT_FILTERS, severity: ['CRITICAL'] } });

    await userEvent.click(screen.getByRole('checkbox', { name: /critical/i }));

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ severity: [] }));
  });

  it('offers only the services present in the data', () => {
    renderRail();

    const options = screen.getByLabelText('Service').querySelectorAll('option');
    expect([...options].map((option) => option.textContent)).toEqual([
      'All services',
      'nginx',
      'postgres',
    ]);
  });

  it('filters by host', async () => {
    const onChange = renderRail();

    await userEvent.selectOptions(screen.getByLabelText('Host'), 'db-01');

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ host: 'db-01' }));
  });

  it('searches free text', async () => {
    const onChange = renderRail();

    await userEvent.type(screen.getByLabelText('Search'), 'g');

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ q: 'g' }));
  });

  it('changes the sort field', async () => {
    const onChange = renderRail();

    await userEvent.selectOptions(screen.getByLabelText('Sort by'), 'alertCount');

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ sortBy: 'alertCount' }));
  });

  it('flips the sort direction', async () => {
    const onChange = renderRail();

    await userEvent.click(screen.getByRole('button', { name: /descending/i }));

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ sortDir: 'asc' }));
  });

  it('offers a reset only once something is filtered', async () => {
    expect(screen.queryByRole('button', { name: /clear filters/i })).not.toBeInTheDocument();

    const onChange = renderRail({ filters: { ...DEFAULT_FILTERS, service: 'nginx' } });
    await userEvent.click(screen.getByRole('button', { name: /clear filters/i }));

    expect(onChange).toHaveBeenCalledWith(DEFAULT_FILTERS);
  });
});
