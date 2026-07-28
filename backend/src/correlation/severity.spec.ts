import { Severity } from '../../prisma/generated/client';
import { maxSeverity, parseSeverity, SEVERITY_RANK } from './severity';

describe('parseSeverity', () => {
  it('accepts the vocabulary used by the sample data', () => {
    expect(parseSeverity('info')).toBe(Severity.INFO);
    expect(parseSeverity('warning')).toBe(Severity.WARNING);
    expect(parseSeverity('critical')).toBe(Severity.CRITICAL);
  });

  it('accepts the aliases other agents emit', () => {
    expect(parseSeverity('warn')).toBe(Severity.WARNING);
    expect(parseSeverity('error')).toBe(Severity.CRITICAL);
    expect(parseSeverity('fatal')).toBe(Severity.CRITICAL);
  });

  it('is tolerant of casing and padding', () => {
    expect(parseSeverity('  CRITICAL ')).toBe(Severity.CRITICAL);
  });

  it('rejects unknown levels instead of guessing', () => {
    // Silently defaulting to INFO would bury a critical alert.
    expect(() => parseSeverity('catastrophic')).toThrow(RangeError);
  });
});

describe('maxSeverity', () => {
  it('keeps the worse of the two', () => {
    expect(maxSeverity(Severity.INFO, Severity.CRITICAL)).toBe(Severity.CRITICAL);
    expect(maxSeverity(Severity.CRITICAL, Severity.WARNING)).toBe(Severity.CRITICAL);
    expect(maxSeverity(Severity.INFO, Severity.WARNING)).toBe(Severity.WARNING);
  });

  it('never lets an incident drift back down', () => {
    const members = [Severity.WARNING, Severity.CRITICAL, Severity.INFO, Severity.WARNING];
    expect(members.reduce(maxSeverity, Severity.INFO)).toBe(Severity.CRITICAL);
  });

  it('is order-independent', () => {
    expect(maxSeverity(Severity.WARNING, Severity.INFO)).toBe(
      maxSeverity(Severity.INFO, Severity.WARNING),
    );
  });
});

describe('SEVERITY_RANK', () => {
  it('orders info below warning below critical', () => {
    expect(SEVERITY_RANK[Severity.INFO]).toBeLessThan(SEVERITY_RANK[Severity.WARNING]);
    expect(SEVERITY_RANK[Severity.WARNING]).toBeLessThan(SEVERITY_RANK[Severity.CRITICAL]);
  });
});
