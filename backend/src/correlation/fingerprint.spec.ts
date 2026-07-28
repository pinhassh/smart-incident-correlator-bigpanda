import { computeFingerprint, normalizeMessage } from './fingerprint';

describe('normalizeMessage', () => {
  it('collapses runs of digits so re-reports of one problem match', () => {
    expect(normalizeMessage('Query latency p95 > 2s on orders table')).toBe(
      'query latency p# > #s on orders table',
    );
    expect(normalizeMessage('Memory usage above 85% threshold')).toBe(
      'memory usage above #% threshold',
    );
  });

  it('collapses UUIDs before the generic hex rule splits them', () => {
    expect(normalizeMessage('Request 3f8b1c2d-4e5f-6a7b-8c9d-0e1f2a3b4c5d failed')).toBe(
      'request # failed',
    );
  });

  it('collapses long hex runs such as trace ids', () => {
    expect(normalizeMessage('trace 9fceb02d1a2b3c4d aborted')).toBe('trace # aborted');
    expect(normalizeMessage('at address 0xdeadbeefcafe')).toBe('at address #');
  });

  it('leaves short words that happen to be hex characters alone', () => {
    // "faced" and "decade" are valid hex runs but obviously words; collapsing
    // them would merge unrelated messages.
    expect(normalizeMessage('faced a decade of debt')).toBe('faced a decade of debt');
  });

  it('lowercases and collapses whitespace', () => {
    expect(normalizeMessage('  Disk   Usage\tHIGH \n')).toBe('disk usage high');
  });

  it('is idempotent', () => {
    const once = normalizeMessage('502 Bad Gateway on /api/checkout');
    expect(normalizeMessage(once)).toBe(once);
  });
});

describe('computeFingerprint', () => {
  it('returns a stable 16-character hex digest', () => {
    const fingerprint = computeFingerprint('nginx', '502 Bad Gateway on /api/checkout');
    expect(fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(computeFingerprint('nginx', '502 Bad Gateway on /api/checkout')).toBe(fingerprint);
  });

  it('gives the eight flapping 502 alerts one key', () => {
    const fingerprints = new Set(
      Array.from({ length: 8 }, () =>
        computeFingerprint('nginx', '502 Bad Gateway on /api/checkout'),
      ),
    );
    expect(fingerprints.size).toBe(1);
  });

  it('keeps matching when only the numbers move', () => {
    expect(computeFingerprint('postgres', 'Query latency p95 > 2s on orders table')).toBe(
      computeFingerprint('postgres', 'Query latency p99 > 4s on orders table'),
    );
  });

  it('ignores host, so a service-wide storm collapses to one key', () => {
    // The reason pay-01..pay-04 become one incident rather than four: the
    // fingerprint never sees the host.
    const message = 'Timeout calling downstream fraud-check service';
    const perHost = ['pay-01', 'pay-02', 'pay-03', 'pay-04'].map(() =>
      computeFingerprint('payment-api', message),
    );
    expect(new Set(perHost).size).toBe(1);
  });

  it('separates services reporting the same message', () => {
    expect(computeFingerprint('nginx', 'Connection refused')).not.toBe(
      computeFingerprint('haproxy', 'Connection refused'),
    );
  });

  it('separates genuinely different problems on one service', () => {
    const messages = [
      '502 Bad Gateway on /api/checkout',
      'Certificate renewed',
      'Deploy completed successfully',
      'Autoscale event: +1 instance',
      'Slow response on /health',
    ];
    const fingerprints = new Set(messages.map((m) => computeFingerprint('nginx', m)));
    expect(fingerprints.size).toBe(messages.length);
  });
});
