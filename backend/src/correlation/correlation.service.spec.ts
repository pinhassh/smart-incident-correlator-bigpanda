import { ConfigService } from '@nestjs/config';

import { Severity } from '../../prisma/generated/client';
import { PrismaService } from '../prisma/prisma.service';
import { CorrelationService, normalizeAlert } from './correlation.service';

/** Minimal ConfigService stand-in; the engine only ever reads three keys. */
function configWith(values: Record<string, unknown>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

/** The engine never touches Prisma during construction. */
const NO_DATABASE = {} as PrismaService;

describe('normalizeAlert', () => {
  const input = {
    id: 'evt-0021',
    timestamp: '2026-07-09T09:40:00Z',
    host: 'pay-01',
    service: 'payment-api',
    severity: 'critical',
    message: 'Timeout calling downstream fraud-check service',
    tags: ['env:prod', 'dependency:fraud-check'],
  };

  it('parses the source vocabulary into the internal model', () => {
    const alert = normalizeAlert(input);

    expect(alert.severity).toBe(Severity.CRITICAL);
    expect(alert.timestamp.toISOString()).toBe('2026-07-09T09:40:00.000Z');
    expect(alert.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(alert.normalizedMessage).toBe('timeout calling downstream fraud-check service');
  });

  it('accepts a Date that has already been parsed', () => {
    const alert = normalizeAlert({ ...input, timestamp: new Date('2026-07-09T09:40:00Z') });
    expect(alert.timestamp.toISOString()).toBe('2026-07-09T09:40:00.000Z');
  });

  it('defaults missing tags to an empty list', () => {
    const { tags: _omitted, ...withoutTags } = input;
    expect(normalizeAlert(withoutTags).tags).toEqual([]);
  });

  it('rejects an unparseable timestamp instead of correlating against NaN', () => {
    expect(() => normalizeAlert({ ...input, timestamp: 'yesterday' })).toThrow(RangeError);
  });

  it('rejects an unknown severity', () => {
    expect(() => normalizeAlert({ ...input, severity: 'apocalyptic' })).toThrow(RangeError);
  });
});

describe('CorrelationService configuration', () => {
  it('builds the pipeline named by CORRELATION_RULES, in order', () => {
    const service = new CorrelationService(
      NO_DATABASE,
      configWith({ 'correlation.rules': ['fingerprint-window', 'dependency-merge'] }),
    );

    expect(service.ruleNames).toEqual(['fingerprint-window', 'dependency-merge']);
  });

  it('lets a rule be disabled by removing it from the list', () => {
    const service = new CorrelationService(
      NO_DATABASE,
      configWith({ 'correlation.rules': ['fingerprint-window'] }),
    );

    expect(service.ruleNames).toEqual(['fingerprint-window']);
  });

  it('falls back to the full pipeline when nothing is configured', () => {
    const service = new CorrelationService(NO_DATABASE, configWith({}));

    expect(service.ruleNames).toEqual(['fingerprint-window', 'dependency-merge', 'entity-burst']);
    expect(service.windowSeconds).toBe(600);
  });

  it('reads the window from configuration', () => {
    const service = new CorrelationService(
      NO_DATABASE,
      configWith({ 'correlation.windowMinutes': 3 }),
    );

    expect(service.windowSeconds).toBe(180);
  });

  it('fails fast on an unknown rule name rather than silently skipping it', () => {
    // A typo in CORRELATION_RULES must not quietly disable correlation.
    expect(
      () =>
        new CorrelationService(NO_DATABASE, configWith({ 'correlation.rules': ['fingerprint'] })),
    ).toThrow(/Unknown correlation rule "fingerprint"/);
  });

  it('tolerates a raw comma-separated string with padding and empty entries', () => {
    const service = new CorrelationService(
      NO_DATABASE,
      configWith({ 'correlation.rules': ' fingerprint-window , , dependency-merge ' }),
    );

    expect(service.ruleNames).toEqual(['fingerprint-window', 'dependency-merge']);
  });
});
