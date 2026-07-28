import {
  anAlert,
  anIncident,
  FakeCorrelationStore,
  TEN_MINUTES_MS,
} from '../../../test/fake-correlation.store';
import { computeFingerprint } from '../fingerprint';
import { FingerprintWindowRule } from './fingerprint-window.rule';
import { RuleContext } from './rule.interface';

describe('FingerprintWindowRule', () => {
  const rule = new FingerprintWindowRule();
  let store: FakeCorrelationStore;
  let ctx: RuleContext;

  beforeEach(() => {
    store = new FakeCorrelationStore();
    ctx = { store, windowMs: TEN_MINUTES_MS, entityBurstThreshold: 3 };
  });

  it('opens a new incident when nothing matches the fingerprint', async () => {
    const decision = await rule.evaluate(anAlert(), ctx);

    expect(decision.action).toBe('CREATE');
    expect(decision).not.toHaveProperty('closeIncidentId');
  });

  it('attaches to the open incident sharing the fingerprint', async () => {
    const alert = anAlert({ timestamp: new Date('2026-07-09T09:41:00Z') });
    store.add(
      anIncident({
        id: 'inc-payments',
        fingerprint: alert.fingerprint,
        lastSeen: new Date('2026-07-09T09:40:50Z'),
      }),
    );

    const decision = await rule.evaluate(alert, ctx);

    expect(decision).toMatchObject({ action: 'ATTACH', incidentId: 'inc-payments' });
    expect(decision.details).toMatchObject({ gapSeconds: 10, windowSeconds: 600 });
  });

  it('measures the window against event time, not wall-clock time', async () => {
    // The sample data is dated 2026-07-09 and is replayed much later. If the
    // window were measured against now(), nothing would ever group and the
    // result would be 50 incidents instead of 19.
    const alert = anAlert({ timestamp: new Date('2026-07-09T09:41:00Z') });
    store.add(
      anIncident({
        id: 'inc-historical',
        fingerprint: alert.fingerprint,
        firstSeen: new Date('2026-07-09T09:40:00Z'),
        lastSeen: new Date('2026-07-09T09:40:50Z'),
      }),
    );

    const decision = await rule.evaluate(alert, ctx);

    expect(decision.action).toBe('ATTACH');
    expect(Date.now() - alert.timestamp.getTime()).toBeGreaterThan(TEN_MINUTES_MS);
  });

  it('keeps one incident alive across repeated 300s gaps', async () => {
    // Pattern E: redis reports at 10:10, 10:15, 10:20, 10:25. Each gap is 300s
    // against a 600s window, but the total span is 900s. Anchoring the window
    // to firstSeen would split this; anchoring to the activity span does not.
    const fingerprint = computeFingerprint('redis', 'Memory usage above 85% threshold');
    const firstSeen = new Date('2026-07-09T10:10:00Z');
    let lastSeen = firstSeen;
    store.add(anIncident({ id: 'inc-redis', fingerprint, service: 'redis', firstSeen, lastSeen }));

    for (const time of ['10:15:00', '10:20:00', '10:25:00']) {
      const timestamp = new Date(`2026-07-09T${time}Z`);
      const decision = await rule.evaluate(
        anAlert({ service: 'redis', message: 'Memory usage above 85% threshold', timestamp }),
        ctx,
      );

      expect(decision).toMatchObject({ action: 'ATTACH', incidentId: 'inc-redis' });

      lastSeen = timestamp;
      store.add(
        anIncident({ id: 'inc-redis', fingerprint, service: 'redis', firstSeen, lastSeen }),
      );
    }

    expect(lastSeen.getTime() - firstSeen.getTime()).toBeGreaterThan(TEN_MINUTES_MS);
  });

  it('closes the stale incident and opens a new occurrence past the window', async () => {
    const alert = anAlert({ timestamp: new Date('2026-07-09T10:00:00Z') });
    store.add(
      anIncident({
        id: 'inc-old',
        fingerprint: alert.fingerprint,
        firstSeen: new Date('2026-07-09T09:40:00Z'),
        lastSeen: new Date('2026-07-09T09:45:00Z'),
      }),
    );

    const decision = await rule.evaluate(alert, ctx);

    // The stale incident must be closed in the same transaction, or the partial
    // unique index would reject the incident being created.
    expect(decision).toMatchObject({ action: 'CREATE', closeIncidentId: 'inc-old' });
    expect(decision.details).toMatchObject({ gapSeconds: 900 });
  });

  it('attaches an out-of-order alert that lands before the incident started', async () => {
    // Delivery is unordered: an alert timestamped 09:38 can arrive after one
    // timestamped 09:40. Measuring only forwards from lastSeen would reject it.
    const alert = anAlert({ timestamp: new Date('2026-07-09T09:38:00Z') });
    store.add(
      anIncident({
        id: 'inc-payments',
        fingerprint: alert.fingerprint,
        firstSeen: new Date('2026-07-09T09:40:00Z'),
        lastSeen: new Date('2026-07-09T09:44:00Z'),
      }),
    );

    const decision = await rule.evaluate(alert, ctx);

    expect(decision).toMatchObject({ action: 'ATTACH', incidentId: 'inc-payments' });
    expect(decision.details).toMatchObject({ gapSeconds: 120 });
  });

  it('reports a zero gap for an alert inside the existing span', async () => {
    const alert = anAlert({ timestamp: new Date('2026-07-09T09:42:00Z') });
    store.add(
      anIncident({
        id: 'inc-payments',
        fingerprint: alert.fingerprint,
        firstSeen: new Date('2026-07-09T09:40:00Z'),
        lastSeen: new Date('2026-07-09T09:44:00Z'),
      }),
    );

    const decision = await rule.evaluate(alert, ctx);

    expect(decision.details).toMatchObject({ gapSeconds: 0 });
  });

  it('ignores a closed incident and opens a fresh one', async () => {
    const alert = anAlert();
    store.add(anIncident({ id: 'inc-closed', fingerprint: alert.fingerprint, status: 'CLOSED' }));

    const decision = await rule.evaluate(alert, ctx);

    expect(decision.action).toBe('CREATE');
  });
});
