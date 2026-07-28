import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { anAlert } from '../test/fixtures';
import AlertTimeline from './AlertTimeline';
import SeverityBadge from './SeverityBadge';

describe('AlertTimeline', () => {
  const at = (seconds: number, id: string) =>
    anAlert({ id, timestamp: new Date(Date.UTC(2026, 6, 9, 9, 40, seconds)).toISOString() });

  it('describes the burst for a screen reader instead of being a bare graphic', () => {
    render(<AlertTimeline alerts={[at(0, 'a'), at(30, 'b'), at(60, 'c')]} />);

    expect(screen.getByTestId('alert-timeline')).toHaveAttribute(
      'aria-label',
      '3 alerts over 60s, from 09:40:00 to 09:41:00',
    );
  });

  it('positions ticks by event time across the incident span', () => {
    render(<AlertTimeline alerts={[at(0, 'a'), at(30, 'b'), at(60, 'c')]} />);

    const ticks = screen.getByTestId('alert-timeline').querySelectorAll('.timeline-tick');
    expect([...ticks].map((tick) => (tick as HTMLElement).style.left)).toEqual([
      '0%',
      '50%',
      '100%',
    ]);
  });

  it('centres a lone alert rather than pinning it to the left edge', () => {
    render(<AlertTimeline alerts={[at(0, 'a')]} />);

    const tick = screen.getByTestId('alert-timeline').querySelector('.timeline-tick');
    expect((tick as HTMLElement).style.left).toBe('50%');
    expect(screen.getByTestId('alert-timeline')).toHaveAttribute(
      'aria-label',
      '1 alert at 09:40:00',
    );
  });

  it('colours each tick by its own severity', () => {
    render(
      <AlertTimeline
        alerts={[
          at(0, 'a'),
          anAlert({ id: 'b', severity: 'WARNING', timestamp: at(60, 'b').timestamp }),
        ]}
      />,
    );

    const ticks = screen.getByTestId('alert-timeline').querySelectorAll('.timeline-tick');
    expect(ticks[0]).toHaveClass('severity-critical');
    expect(ticks[1]).toHaveClass('severity-warning');
  });

  it('renders nothing for an incident with no alerts', () => {
    const { container } = render(<AlertTimeline alerts={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('SeverityBadge', () => {
  it('never encodes severity by colour alone', () => {
    // A glyph plus a label keeps this readable for a colour-blind operator and
    // in a monochrome screenshot.
    render(<SeverityBadge severity="CRITICAL" />);

    const badge = screen.getByTestId('severity-critical');
    expect(badge).toHaveTextContent('CRITICAL');
    expect(badge.querySelector('.severity-glyph')).toHaveTextContent('◆');
  });

  it('keeps the label available to screen readers in compact mode', () => {
    render(<SeverityBadge severity="WARNING" compact />);

    expect(screen.getByTestId('severity-warning')).toHaveTextContent('WARNING');
    expect(screen.getByText('WARNING')).toHaveClass('visually-hidden');
  });
});
