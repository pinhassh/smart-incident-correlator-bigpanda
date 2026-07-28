import { Severity } from '../../prisma/generated/client';

/**
 * Orders severities so they can be compared. Higher wins.
 *
 * An incident always reports the worst severity among its members: once a
 * flapping service escalates from WARNING to CRITICAL, the incident must not
 * drift back down because the next alert happened to be a warning.
 */
export const SEVERITY_RANK: Record<Severity, number> = {
  [Severity.INFO]: 0,
  [Severity.WARNING]: 1,
  [Severity.CRITICAL]: 2,
};

/** Lookup for {@link parseSeverity}, keyed by lowercase source value. */
const SEVERITY_BY_NAME = new Map<string, Severity>([
  ['info', Severity.INFO],
  ['warning', Severity.WARNING],
  ['warn', Severity.WARNING],
  ['critical', Severity.CRITICAL],
  ['crit', Severity.CRITICAL],
  ['fatal', Severity.CRITICAL],
  ['error', Severity.CRITICAL],
]);

/**
 * Maps a source system's severity string onto the internal enum.
 *
 * Sources disagree on vocabulary -- the sample data sends lowercase
 * `info`/`warning`/`critical`, while other agents emit `warn`, `error` or
 * `fatal`. Normalising at the edge keeps that vocabulary out of the engine.
 *
 * @param raw Severity as received.
 * @returns The matching {@link Severity}.
 * @throws {RangeError} When the value is not recognised. Ingest turns this into
 * a 400 rather than silently downgrading an unknown level to INFO, which would
 * hide a critical alert.
 */
export function parseSeverity(raw: string): Severity {
  const severity = SEVERITY_BY_NAME.get(raw.trim().toLowerCase());
  if (!severity) {
    throw new RangeError(
      `Unknown severity "${raw}". Expected one of: ${[...SEVERITY_BY_NAME.keys()].join(', ')}.`,
    );
  }
  return severity;
}

/**
 * Returns whichever of the two severities is worse.
 *
 * @param a First severity.
 * @param b Second severity.
 * @returns The higher-ranked severity.
 */
export function maxSeverity(a: Severity, b: Severity): Severity {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}
