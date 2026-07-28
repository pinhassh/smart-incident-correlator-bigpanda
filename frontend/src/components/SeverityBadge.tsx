import type { Severity } from '../types';

/**
 * Glyph carried alongside the colour.
 *
 * Severity is a status scale, so it is never encoded by colour alone: the badge
 * always ships a shape and a label. That is what keeps it readable for a
 * colour-blind operator, in a screenshot pasted into a monochrome ticket, and
 * under forced-colours mode.
 */
const GLYPH: Record<Severity, string> = {
  CRITICAL: '◆', // filled diamond
  WARNING: '▲', // filled triangle
  INFO: '●', // filled circle
};

interface Props {
  severity: Severity;
  /** Drops the text label, for dense rows where a heading already names it. */
  compact?: boolean;
}

/** Severity chip: glyph plus label, coloured by the reserved status palette. */
export default function SeverityBadge({ severity, compact = false }: Props) {
  return (
    <span
      className={`severity-badge severity-${severity.toLowerCase()}`}
      data-testid={`severity-${severity.toLowerCase()}`}
    >
      <span aria-hidden="true" className="severity-glyph">
        {GLYPH[severity]}
      </span>
      {compact ? <span className="visually-hidden">{severity}</span> : severity}
    </span>
  );
}
