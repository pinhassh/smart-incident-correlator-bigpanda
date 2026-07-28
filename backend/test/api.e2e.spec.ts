import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';

import sampleAlerts from '../../data/sample_alerts.json';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * HTTP-level tests against the real application and a real database.
 *
 * **These tests truncate the local database.**
 */
describe('Collector API (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const token = process.env.INGEST_TOKEN ?? 'local-dev-token';
  const auth = `Bearer ${token}`;
  const sample = sampleAlerts as Array<Record<string, unknown>>;

  const anAlert = (overrides: Record<string, unknown> = {}) => ({
    id: 'evt-9001',
    timestamp: '2026-07-09T09:05:00Z',
    host: 'web-03',
    service: 'nginx',
    severity: 'critical',
    message: '502 Bad Gateway on /api/checkout',
    tags: ['env:prod'],
    ...overrides,
  });

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    // Mirrors main.ts, so the tests exercise the same request pipeline.
    app.setGlobalPrefix('api/v1', { exclude: ['health'] });
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();

    prisma = app.get(PrismaService);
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
    await app.close();
  });

  beforeEach(truncate);

  const api = () => request(app.getHttpServer());

  describe('POST /api/v1/alerts', () => {
    it('rejects a request with no token', async () => {
      await api().post('/api/v1/alerts').send(anAlert()).expect(401);
    });

    it('rejects a wrong token', async () => {
      await api()
        .post('/api/v1/alerts')
        .set('authorization', 'Bearer not-the-token')
        .send(anAlert())
        .expect(401);
    });

    it('accepts an alert and reports where it landed', async () => {
      const response = await api()
        .post('/api/v1/alerts')
        .set('authorization', auth)
        .send(anAlert())
        .expect(201);

      expect(response.body).toMatchObject({ alertId: 'evt-9001', duplicate: false });
      expect(response.body.incidentId).toEqual(expect.any(String));
      expect(response.body.decisions[0]).toMatchObject({
        rule: 'fingerprint-window',
        action: 'CREATED',
      });
    });

    it('reports a redelivered alert as a duplicate without counting it twice', async () => {
      await api().post('/api/v1/alerts').set('authorization', auth).send(anAlert()).expect(201);
      const second = await api()
        .post('/api/v1/alerts')
        .set('authorization', auth)
        .send(anAlert())
        .expect(201);

      expect(second.body.duplicate).toBe(true);
      expect(await prisma.alert.count()).toBe(1);
    });

    it('rejects a malformed alert with per-field messages', async () => {
      const response = await api()
        .post('/api/v1/alerts')
        .set('authorization', auth)
        .send({ id: '', timestamp: 'yesterday', host: 'web-03' })
        .expect(400);

      expect(Array.isArray(response.body.message)).toBe(true);
      expect(response.body.message.join(' ')).toMatch(/timestamp/);
      expect(response.body.requestId).toEqual(expect.any(String));
    });

    it('rejects unknown fields rather than silently dropping them', async () => {
      await api()
        .post('/api/v1/alerts')
        .set('authorization', auth)
        .send(anAlert({ priority: 'p1' }))
        .expect(400);
    });

    it('rejects an unknown severity instead of downgrading it', async () => {
      const response = await api()
        .post('/api/v1/alerts')
        .set('authorization', auth)
        .send(anAlert({ severity: 'apocalyptic' }))
        .expect(400);

      expect(response.body.message).toMatch(/apocalyptic/);
    });

    it('echoes the caller request id on the response', async () => {
      const response = await api()
        .post('/api/v1/alerts')
        .set('authorization', auth)
        .set('x-request-id', 'trace-me')
        .send(anAlert({ severity: 'nonsense' }))
        .expect(400);

      expect(response.headers['x-request-id']).toBe('trace-me');
      expect(response.body.requestId).toBe('trace-me');
    });
  });

  describe('the full sample over HTTP', () => {
    beforeEach(async () => {
      await api()
        .post('/api/v1/alerts/bulk')
        .set('authorization', auth)
        .send({ alerts: sample })
        .expect(201);
    }, 120_000);

    it('reports 50 alerts reduced to 19 incidents', async () => {
      const response = await api().get('/api/v1/stats').expect(200);

      expect(response.body).toMatchObject({
        totalAlerts: 50,
        totalIncidents: 19,
        reductionRate: 0.62,
      });
      expect(response.body.activeRules).toEqual([
        'fingerprint-window',
        'dependency-merge',
        'entity-burst',
      ]);
    });

    it('lists 19 incidents and never payment-api at the top level', async () => {
      const response = await api().get('/api/v1/incidents?limit=500').expect(200);

      expect(response.body.total).toBe(19);
      expect(response.body.incidents).toHaveLength(19);
      expect(response.body.incidents.map((i: { service: string }) => i.service)).not.toContain(
        'payment-api',
      );
    });

    it('rolls the payment symptom up into the fraud-check root cause', async () => {
      const list = await api().get('/api/v1/incidents?service=fraud-check').expect(200);
      const fraud = list.body.incidents[0];

      expect(fraud).toMatchObject({
        service: 'fraud-check',
        isRootCause: true,
        directAlertCount: 5,
        alertCount: 17,
        impactedServices: ['payment-api'],
        mergedIncidentCount: 1,
      });
      // The blast radius is visible without opening the incident.
      expect(fraud.hosts).toEqual(
        expect.arrayContaining(['fraud-01', 'pay-01', 'pay-02', 'pay-03', 'pay-04']),
      );
    });

    it('returns the merged child and all 17 alerts on drill-down', async () => {
      const list = await api().get('/api/v1/incidents?service=fraud-check').expect(200);
      const detail = await api().get(`/api/v1/incidents/${list.body.incidents[0].id}`).expect(200);

      expect(detail.body.alerts).toHaveLength(5);
      expect(detail.body.mergedChildren).toHaveLength(1);
      expect(detail.body.mergedChildren[0].alerts).toHaveLength(12);
    });

    it('exposes the decision trail behind the merge', async () => {
      const list = await api().get('/api/v1/incidents?service=fraud-check').expect(200);
      const evidence = await api()
        .get(`/api/v1/incidents/${list.body.incidents[0].id}/evidence`)
        .expect(200);

      const merge = evidence.body.find((e: { rule: string }) => e.rule === 'dependency-merge');

      expect(merge).toMatchObject({ action: 'MERGED' });
      expect(merge.details).toMatchObject({
        matchedTag: 'dependency:fraud-check',
        direction: 'cause-found-symptoms',
      });
      // Evidence covers the merged child too, or half the story is missing.
      expect(new Set(evidence.body.map((e: { incidentId: string }) => e.incidentId)).size).toBe(2);
    });

    it('filters by severity, service and host', async () => {
      const critical = await api().get('/api/v1/incidents?severity=CRITICAL').expect(200);
      expect(
        critical.body.incidents.every((i: { severity: string }) => i.severity === 'CRITICAL'),
      ).toBe(true);

      const byHost = await api().get('/api/v1/incidents?host=db-01').expect(200);
      expect(byHost.body.incidents).toHaveLength(1);
      expect(byHost.body.incidents[0].service).toBe('postgres');

      const search = await api().get('/api/v1/incidents?q=gateway').expect(200);
      expect(search.body.incidents[0].title).toMatch(/Bad Gateway/);
    });

    it('sorts by alert count', async () => {
      const response = await api()
        .get('/api/v1/incidents?sortBy=alertCount&sortDir=desc&limit=3')
        .expect(200);

      const counts = response.body.incidents.map(
        (i: { directAlertCount: number }) => i.directAlertCount,
      );
      expect(counts).toEqual([...counts].sort((a: number, b: number) => b - a));
    });

    it('pages without repeating rows', async () => {
      const first = await api().get('/api/v1/incidents?limit=10&offset=0').expect(200);
      const second = await api().get('/api/v1/incidents?limit=10&offset=10').expect(200);

      const ids = new Set([
        ...first.body.incidents.map((i: { id: string }) => i.id),
        ...second.body.incidents.map((i: { id: string }) => i.id),
      ]);

      expect(first.body.incidents).toHaveLength(10);
      expect(ids.size).toBe(19);
    });

    it('rejects an out-of-range page size', async () => {
      await api().get('/api/v1/incidents?limit=5000').expect(400);
    });

    it('clears everything on admin reset', async () => {
      await api().post('/api/v1/admin/reset').expect(200);

      const stats = await api().get('/api/v1/stats').expect(200);
      expect(stats.body).toMatchObject({ totalAlerts: 0, totalIncidents: 0, reductionRate: 0 });
    });
  });

  describe('errors', () => {
    it('returns the uniform envelope for an unknown incident', async () => {
      const response = await api().get('/api/v1/incidents/does-not-exist').expect(404);

      expect(response.body).toMatchObject({
        statusCode: 404,
        error: 'Not Found',
        path: '/api/v1/incidents/does-not-exist',
      });
      expect(response.body.requestId).toEqual(expect.any(String));
      expect(response.body).not.toHaveProperty('stack');
    });

    it('returns 503 with an explanation when AI enrichment is disabled', async () => {
      // This is the path a reviewer with no API key hits. The endpoint must
      // exist and say why it cannot serve, rather than 404 as if the incident
      // were missing.
      await api().post('/api/v1/alerts').set('authorization', auth).send(anAlert()).expect(201);

      const list = await api().get('/api/v1/incidents').expect(200);
      const response = await api()
        .post(`/api/v1/incidents/${list.body.incidents[0].id}/enrich`)
        .send({})
        .expect(503);

      expect(response.body.message).toMatch(/ENRICHMENT_ENABLED/);
      expect(response.body.requestId).toEqual(expect.any(String));
    });

    it('reports that enrichment is off in the stats payload', async () => {
      const response = await api().get('/api/v1/stats').expect(200);
      expect(response.body.aiEnrichmentEnabled).toBe(false);
    });

    it('serves the health probe outside the version prefix', async () => {
      const response = await api().get('/health').expect(200);
      expect(response.body).toMatchObject({ status: 'ok', checks: { database: 'up' } });

      await api().get('/api/v1/health').expect(404);
    });
  });
});
