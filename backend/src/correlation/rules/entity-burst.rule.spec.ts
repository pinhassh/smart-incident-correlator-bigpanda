import sampleAlerts from '../../../../data/sample_alerts.json';
import {
  anAlert,
  anIncident,
  FakeCorrelationStore,
  TEN_MINUTES_MS,
} from '../../../test/fake-correlation.store';
import { computeFingerprint } from '../fingerprint';
import { ENTITY_BURST_RULE, EntityBurstRule } from './entity-burst.rule';
import { GroupByHostDecision, RuleContext } from './rule.interface';

/**
 * This rule is proven entirely on synthetic data, because it deliberately does
 * not fire on `sample_alerts.json` -- no host there reports more than one
 * distinct problem. The last test in this file asserts that fact rather than
 * leaving it as a claim in the documentation.
 */
describe('EntityBurstRule', () => {
  const rule = new EntityBurstRule();
  let store: FakeCorrelationStore;
  let ctx: RuleContext;

  beforeEach(() => {
    store = new FakeCorrelationStore();
    ctx = { store, windowMs: TEN_MINUTES_MS, entityBurstThreshold: 3 };
  });

  /** Adds an incident on `db-07` for one distinct failure. */
  function addFailure(id: string, message: string, time = '09:40:00') {
    return store.add(
      anIncident({
        id,
        service: 'postgres',
        fingerprint: computeFingerprint('postgres', message),
        hosts: ['db-07'],
        firstSeen: new Date(`2026-07-09T${time}Z`),
        lastSeen: new Date(`2026-07-09T${time}Z`),
      }),
    );
  }

  const burstAlert = () =>
    anAlert({
      host: 'db-07',
      service: 'postgres',
      message: 'Network unreachable on eth0',
      timestamp: new Date('2026-07-09T09:42:00Z'),
    });

  it('groups the host once distinct failures reach the threshold', async () => {
    addFailure('inc-disk', 'Disk usage at 98%', '09:40:00');
    addFailure('inc-raid', 'RAID array degraded', '09:41:00');
    addFailure('inc-net', 'Network unreachable on eth0', '09:42:00');
    ctx.placement = { incidentId: 'inc-net', created: true };

    const decision = (await rule.evaluate(burstAlert(), ctx)) as GroupByHostDecision;

    expect(decision.action).toBe('GROUP_BY_HOST');
    expect(decision.host).toBe('db-07');
    expect(decision.sourceIncidentIds.sort()).toEqual(['inc-disk', 'inc-net', 'inc-raid']);
    expect(decision.details).toMatchObject({ distinctFailures: 3, threshold: 3 });
  });

  it('stays quiet one failure below the threshold', async () => {
    addFailure('inc-disk', 'Disk usage at 98%', '09:40:00');
    addFailure('inc-net', 'Network unreachable on eth0', '09:42:00');
    ctx.placement = { incidentId: 'inc-net', created: true };

    expect(await rule.evaluate(burstAlert(), ctx)).toBeNull();
  });

  it('counts distinct failures, not alert volume', async () => {
    // One very loud problem is not a sick host. These three incidents share a
    // fingerprint, so they are one problem recurring.
    const fingerprint = computeFingerprint('postgres', 'Disk usage at 98%');
    for (const [id, time] of [
      ['inc-a', '09:40:00'],
      ['inc-b', '09:41:00'],
      ['inc-c', '09:42:00'],
    ]) {
      store.add(
        anIncident({
          id,
          service: 'postgres',
          fingerprint,
          hosts: ['db-07'],
          alertCount: 200,
          firstSeen: new Date(`2026-07-09T${time}Z`),
          lastSeen: new Date(`2026-07-09T${time}Z`),
        }),
      );
    }
    ctx.placement = { incidentId: 'inc-c', created: false };

    expect(await rule.evaluate(burstAlert(), ctx)).toBeNull();
  });

  it('ignores failures that fall outside the window', async () => {
    addFailure('inc-disk', 'Disk usage at 98%', '08:00:00');
    addFailure('inc-raid', 'RAID array degraded', '08:10:00');
    addFailure('inc-net', 'Network unreachable on eth0', '09:42:00');
    ctx.placement = { incidentId: 'inc-net', created: true };

    expect(await rule.evaluate(burstAlert(), ctx)).toBeNull();
  });

  it('does not count an existing host incident as one of the failures', async () => {
    // The rule's own output must not feed back into it, or one grouping would
    // keep re-triggering forever.
    addFailure('inc-disk', 'Disk usage at 98%', '09:40:00');
    addFailure('inc-net', 'Network unreachable on eth0', '09:42:00');
    store.add(
      anIncident({
        id: 'inc-host',
        service: 'postgres',
        fingerprint: computeFingerprint('host:db-07', 'multiple distinct failures'),
        hosts: ['db-07'],
        triggeredByRule: ENTITY_BURST_RULE,
        firstSeen: new Date('2026-07-09T09:40:00Z'),
        lastSeen: new Date('2026-07-09T09:42:00Z'),
      }),
    );
    ctx.placement = { incidentId: 'inc-net', created: true };

    expect(await rule.evaluate(burstAlert(), ctx)).toBeNull();
  });

  it('ignores failures on other hosts', async () => {
    addFailure('inc-disk', 'Disk usage at 98%');
    addFailure('inc-net', 'Network unreachable on eth0', '09:42:00');
    store.add(
      anIncident({
        id: 'inc-elsewhere',
        service: 'postgres',
        fingerprint: computeFingerprint('postgres', 'RAID array degraded'),
        hosts: ['db-99'],
        firstSeen: new Date('2026-07-09T09:41:00Z'),
        lastSeen: new Date('2026-07-09T09:41:00Z'),
      }),
    );
    ctx.placement = { incidentId: 'inc-net', created: true };

    expect(await rule.evaluate(burstAlert(), ctx)).toBeNull();
  });

  it('honours a raised threshold', async () => {
    addFailure('inc-disk', 'Disk usage at 98%', '09:40:00');
    addFailure('inc-raid', 'RAID array degraded', '09:41:00');
    addFailure('inc-net', 'Network unreachable on eth0', '09:42:00');
    const stricter: RuleContext = {
      ...ctx,
      entityBurstThreshold: 4,
      placement: { incidentId: 'inc-net', created: true },
    };

    expect(await rule.evaluate(burstAlert(), stricter)).toBeNull();
  });

  it('cannot fire on the provided sample data', async () => {
    // The honest version of "this rule is in the pipeline": every host in the
    // sample produces exactly one distinct problem, so the 50 -> 19 reduction
    // owes nothing to this rule.
    const distinctPerHost = new Map<string, Set<string>>();
    for (const alert of sampleAlerts) {
      const fingerprints = distinctPerHost.get(alert.host) ?? new Set<string>();
      fingerprints.add(computeFingerprint(alert.service, alert.message));
      distinctPerHost.set(alert.host, fingerprints);
    }

    const worst = Math.max(...[...distinctPerHost.values()].map((set) => set.size));

    expect(worst).toBe(1);
    expect(worst).toBeLessThan(ctx.entityBurstThreshold);
  });
});
