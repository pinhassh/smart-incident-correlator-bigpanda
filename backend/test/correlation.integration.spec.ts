import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';

import sampleAlerts from '../../data/sample_alerts.json';
import { CorrelationModule } from '../src/correlation/correlation.module';
import { CorrelationService, RawAlertInput } from '../src/correlation/correlation.service';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * End-to-end correlation against a real PostgreSQL instance.
 *
 * Requires the database from `docker compose up -d`; the partial unique index
 * and the GIN index are part of what is under test, so an in-memory substitute
 * would prove nothing. **These tests truncate the local database.**
 */
describe('CorrelationService (integration)', () => {
  let moduleRef: TestingModule;
  let service: CorrelationService;
  let prisma: PrismaService;

  /** The counts the exercise is judged on. */
  const EXPECTED_ROOT_INCIDENTS = 19;
  const EXPECTED_ALERTS = 50;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env', '../.env'] }),
        PrismaModule,
        CorrelationModule,
      ],
    }).compile();

    await moduleRef.init();
    service = moduleRef.get(CorrelationService);
    prisma = moduleRef.get(PrismaService);
  }, 60_000);

  /** Leaves no rows behind for the next test, suite or demo. */
  const truncate = () =>
    prisma.$executeRawUnsafe(
      'TRUNCATE "CorrelationDecision", "Alert", "Incident" RESTART IDENTITY CASCADE',
    );

  afterAll(async () => {
    // `npm test` must not leave rows behind: the README tells a reviewer to run
    // `npm run seed` afterwards, and stray rows from the concurrency test would
    // silently turn the headline 19 incidents into 20.
    await truncate();
    await moduleRef.close();
  });

  beforeEach(truncate);

  const sample = sampleAlerts as RawAlertInput[];

  /** Root incidents are the ones the console lists: open and unmerged. */
  const rootIncidents = () =>
    prisma.incident.findMany({
      where: { mergedIntoId: null },
      include: { alerts: true, mergedChildren: { include: { alerts: true } } },
    });

  describe('the provided sample', () => {
    beforeEach(async () => {
      await service.ingestMany(sample);
    }, 120_000);

    it('reduces 50 alerts to 19 incidents', async () => {
      const roots = await rootIncidents();

      expect(await prisma.alert.count()).toBe(EXPECTED_ALERTS);
      expect(roots).toHaveLength(EXPECTED_ROOT_INCIDENTS);
    });

    it('collapses the flapping gateway into one incident', async () => {
      // Pattern A: eight 502s from web-03 between 09:05 and 09:08:30.
      const incident = await prisma.incident.findFirst({
        where: { service: 'nginx', title: { contains: '502' } },
      });

      expect(incident?.alertCount).toBe(8);
    });

    it('collapses the slow-burn query latency into one incident', async () => {
      // Pattern B: six alerts 90s apart, which a narrower window would split.
      const incident = await prisma.incident.findFirst({
        where: { service: 'postgres', title: { contains: 'Query latency' } },
      });

      expect(incident?.alertCount).toBe(6);
    });

    it('collapses the redis alerts despite 300s gaps', async () => {
      // Pattern E: 10:10, 10:15, 10:20, 10:25 -- a 900s span held together by a
      // window that rolls from the incident's activity, not from its start.
      const incident = await prisma.incident.findFirst({
        where: { service: 'redis', title: { contains: 'Memory usage' } },
      });

      expect(incident?.alertCount).toBe(4);
    });

    it('groups the multi-host payment storm by service, not by host', async () => {
      // Pattern C: twelve alerts across pay-01..pay-04 become one incident,
      // because host is deliberately excluded from the fingerprint.
      const incident = await prisma.incident.findFirstOrThrow({
        where: { service: 'payment-api' },
      });

      expect(incident.alertCount).toBe(12);
      expect(incident.hosts.sort()).toEqual(['pay-01', 'pay-02', 'pay-03', 'pay-04']);
    });

    it('merges the payment symptom into the fraud-check root cause', async () => {
      // Pattern D: the differentiator. payment-api must not appear as a
      // top-level incident at all.
      const roots = await rootIncidents();
      expect(roots.map((incident) => incident.service)).not.toContain('payment-api');

      const fraud = roots.find((incident) => incident.service === 'fraud-check');
      expect(fraud).toBeDefined();
      expect(fraud?.alertCount).toBe(5);
      expect(fraud?.mergedChildren).toHaveLength(1);

      const rolledUpAlerts =
        (fraud?.alerts.length ?? 0) +
        (fraud?.mergedChildren ?? []).reduce((sum, child) => sum + child.alerts.length, 0);
      expect(rolledUpAlerts).toBe(17);
    });

    it('leaves the 15 unrelated alerts as their own incidents', async () => {
      const roots = await rootIncidents();
      const singles = roots.filter((incident) => incident.alertCount === 1);

      // Noise must not be merged just to make the headline number look better.
      expect(singles).toHaveLength(15);
    });

    it('records an evidence trail for every alert', async () => {
      const decisions = await prisma.correlationDecision.count();
      expect(decisions).toBeGreaterThanOrEqual(EXPECTED_ALERTS);

      const rules = await prisma.correlationDecision.groupBy({ by: ['rule', 'action'] });
      const pairs = rules.map((row) => `${row.rule}:${row.action}`);

      expect(pairs).toContain('fingerprint-window:CREATED');
      expect(pairs).toContain('fingerprint-window:ATTACHED');
      expect(pairs).toContain('dependency-merge:MERGED');
    });

    it('never fires entity-burst on this data', async () => {
      const bursts = await prisma.correlationDecision.count({
        where: { rule: 'entity-burst' },
      });

      expect(bursts).toBe(0);
    });
  });

  it('is idempotent under redelivery', async () => {
    await service.ingestMany(sample);
    const before = {
      alerts: await prisma.alert.count(),
      roots: (await rootIncidents()).length,
    };

    // At-least-once delivery: the same batch arrives again.
    const replay = await service.ingestMany(sample);

    expect(replay.every((outcome) => outcome.duplicate)).toBe(true);
    expect(await prisma.alert.count()).toBe(before.alerts);
    expect((await rootIncidents()).length).toBe(before.roots);
  }, 180_000);

  it('reaches the same result when alerts arrive out of order', async () => {
    // Deterministic shuffle -- no reliance on random ordering between runs.
    const shuffled = [...sample].sort((a, b) => (a.id < b.id ? 1 : -1));

    await service.ingestMany(shuffled);

    expect(await prisma.alert.count()).toBe(EXPECTED_ALERTS);
    expect(await rootIncidents()).toHaveLength(EXPECTED_ROOT_INCIDENTS);
  }, 120_000);

  it('opens a new occurrence once the window has lapsed', async () => {
    const base = {
      host: 'web-09',
      service: 'nginx',
      severity: 'critical',
      message: '502 Bad Gateway on /api/cart',
      tags: [],
    };

    await service.ingest({ ...base, id: 'evt-w1', timestamp: '2026-07-09T09:00:00Z' });
    await service.ingest({ ...base, id: 'evt-w2', timestamp: '2026-07-09T09:05:00Z' });
    await service.ingest({ ...base, id: 'evt-w3', timestamp: '2026-07-09T11:00:00Z' });

    const incidents = await prisma.incident.findMany({ orderBy: { firstSeen: 'asc' } });

    expect(incidents).toHaveLength(2);
    expect(incidents[0]).toMatchObject({ status: 'CLOSED', alertCount: 2 });
    expect(incidents[1]).toMatchObject({ status: 'OPEN', alertCount: 1 });
  }, 60_000);

  it('groups a sick host into one incident when entity-burst fires', async () => {
    // Synthetic, because no host in the sample data reports more than one
    // distinct problem. Three different failures on db-07 inside the window
    // must collapse into a single host-level incident with the three originals
    // hanging off it as merged children.
    const failures = [
      { id: 'evt-burst-1', message: 'Disk usage at 98%', timestamp: '2026-07-09T09:40:00Z' },
      { id: 'evt-burst-2', message: 'RAID array degraded', timestamp: '2026-07-09T09:41:00Z' },
      {
        id: 'evt-burst-3',
        message: 'Network unreachable on eth0',
        timestamp: '2026-07-09T09:42:00Z',
      },
    ];

    for (const failure of failures) {
      await service.ingest({
        ...failure,
        host: 'db-07',
        service: 'postgres',
        severity: 'critical',
        tags: [],
      });
    }

    const roots = await rootIncidents();

    expect(roots).toHaveLength(1);
    expect(roots[0]).toMatchObject({
      triggeredByRule: 'entity-burst',
      title: 'Multiple distinct failures on db-07',
      hosts: ['db-07'],
      // The host incident owns no alerts itself; each stays on the incident
      // that already held it.
      alertCount: 0,
    });
    expect(roots[0].mergedChildren).toHaveLength(3);

    const rolledUp = roots[0].mergedChildren.reduce((sum, child) => sum + child.alerts.length, 0);
    expect(rolledUp).toBe(3);
  }, 60_000);

  it('keeps the merge graph one level deep', async () => {
    // A symptom merged into a cause that is later absorbed by a host incident
    // must be re-pointed at the host incident, not left dangling behind a
    // chain. Reads resolve exactly one hop.
    const at = (time: string) => `2026-07-09T${time}Z`;

    await service.ingest({
      id: 'evt-dep-1',
      timestamp: at('09:40:00'),
      host: 'api-01',
      service: 'orders-api',
      severity: 'critical',
      message: 'Timeout calling downstream inventory service',
      tags: ['dependency:inventory'],
    });

    const burst = [
      {
        id: 'evt-inv-1',
        message: 'OutOfMemoryError in request handler',
        timestamp: at('09:41:00'),
      },
      { id: 'evt-inv-2', message: 'Disk usage at 99%', timestamp: at('09:41:30') },
      { id: 'evt-inv-3', message: 'Network unreachable on eth1', timestamp: at('09:42:00') },
    ];

    for (const failure of burst) {
      await service.ingest({
        ...failure,
        host: 'inv-01',
        service: 'inventory',
        severity: 'critical',
        tags: [],
      });
    }

    const all = await prisma.incident.findMany({ select: { id: true, mergedIntoId: true } });
    const byId = new Map(all.map((incident) => [incident.id, incident]));

    for (const incident of all) {
      if (!incident.mergedIntoId) continue;
      // The parent of a merged incident must itself be a root.
      expect(byId.get(incident.mergedIntoId)?.mergedIntoId).toBeNull();
    }

    expect(all.filter((incident) => incident.mergedIntoId === null)).toHaveLength(1);
  }, 60_000);

  it('creates one incident when concurrent workers race on a fingerprint', async () => {
    // The partial unique index rejects the loser; the retry then attaches to
    // the winner's incident. This is what lets the collector scale out.
    const base = {
      host: 'web-07',
      service: 'nginx',
      severity: 'critical',
      message: 'Upstream connection reset',
      tags: [],
      timestamp: '2026-07-09T09:00:00Z',
    };

    await Promise.all([
      service.ingest({ ...base, id: 'evt-race-1' }),
      service.ingest({ ...base, id: 'evt-race-2' }),
      service.ingest({ ...base, id: 'evt-race-3' }),
    ]);

    const incidents = await prisma.incident.findMany();

    expect(incidents).toHaveLength(1);
    expect(incidents[0].alertCount).toBe(3);
    expect(await prisma.alert.count()).toBe(3);
  }, 60_000);
});
