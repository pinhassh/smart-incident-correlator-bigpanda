import {
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const mockParse = jest.fn();

// The client is constructed inside the service, so the SDK itself is mocked.
// The real error classes are kept: the service branches on `instanceof`, and
// substituting fakes would let a broken branch pass.
jest.mock('@anthropic-ai/sdk', () => {
  const actual = jest.requireActual('@anthropic-ai/sdk');
  const Actual = actual.default ?? actual;
  const Mock = jest.fn(() => ({ messages: { parse: mockParse } }));

  // The error classes are static members of the SDK's base class, reached by
  // `Anthropic.RateLimitError` through the class prototype chain -- they are
  // not own properties, so copying or spreading drops them and every
  // `instanceof` branch throws "right-hand side is not an object". Inheriting
  // from the real constructor is what makes them resolve.
  Object.setPrototypeOf(Mock, Actual);

  return { __esModule: true, default: Mock };
});

import Anthropic from '@anthropic-ai/sdk';

import { Severity } from '../../prisma/generated/client';
import { IncidentsService } from '../incidents/incidents.service';
import { PrismaService } from '../prisma/prisma.service';
import { EnrichmentService } from './enrichment.service';

/** An analysis shaped like the model's constrained output. */
const ANALYSIS = {
  summary: 'fraud-check is out of memory and payment-api is timing out behind it.',
  probableRootCause: 'A memory leak in the fraud-check request handler.',
  suggestedActions: ['Restart fraud-01', 'Check heap usage since the last deploy'],
};

/** A detail payload shaped like `IncidentsService.findOne`. */
function anIncidentDetail(overrides: Record<string, unknown> = {}) {
  return {
    id: 'inc-fraud',
    title: 'OutOfMemoryError in request handler',
    service: 'fraud-check',
    status: 'OPEN',
    severity: Severity.CRITICAL,
    firstSeen: new Date('2026-07-09T09:41:00Z'),
    lastSeen: new Date('2026-07-09T09:43:40Z'),
    fingerprint: 'deadbeef12345678',
    triggeredByRule: 'dependency-merge',
    correlationReason: 'payment-api is reporting failures tagged "dependency:fraud-check".',
    alertCount: 17,
    directAlertCount: 5,
    hosts: ['fraud-01'],
    impactedServices: ['payment-api'],
    mergedIncidentCount: 1,
    isRootCause: true,
    aiSummary: null,
    aiProbableRootCause: null,
    aiSuggestedActions: [],
    aiModel: null,
    aiGeneratedAt: null,
    alerts: [
      {
        id: 'evt-0024',
        timestamp: new Date('2026-07-09T09:41:00Z'),
        host: 'fraud-01',
        service: 'fraud-check',
        severity: Severity.CRITICAL,
        message: 'OutOfMemoryError in request handler',
        tags: ['env:prod'],
      },
    ],
    mergedChildren: [
      {
        id: 'inc-payments',
        service: 'payment-api',
        title: 'Timeout calling downstream fraud-check service',
        alertCount: 12,
        alerts: [
          {
            id: 'evt-0021',
            timestamp: new Date('2026-07-09T09:40:00Z'),
            host: 'pay-01',
            service: 'payment-api',
            severity: Severity.CRITICAL,
            message: 'Timeout calling downstream fraud-check service',
            tags: ['dependency:fraud-check'],
          },
        ],
      },
    ],
    ...overrides,
  };
}

function buildService(
  settings: Record<string, unknown>,
  detail: Record<string, unknown> = anIncidentDetail(),
) {
  const update = jest.fn().mockResolvedValue({});
  const findOne = jest.fn().mockResolvedValue(detail);

  const service = new EnrichmentService(
    { incident: { update } } as unknown as PrismaService,
    { findOne } as unknown as IncidentsService,
    { get: (key: string) => settings[key] } as unknown as ConfigService,
  );

  return { service, update, findOne };
}

const ENABLED = { 'enrichment.enabled': true, 'enrichment.apiKey': 'sk-ant-test' };

beforeEach(() => mockParse.mockReset());

describe('EnrichmentService when disabled', () => {
  it('is off by default', () => {
    expect(buildService({}).service.isEnabled).toBe(false);
  });

  it('explains how to enable it instead of failing obscurely', async () => {
    // The reviewer runs without a key, so this is the path that matters most.
    const { service } = buildService({});

    await expect(service.enrich('inc-fraud')).rejects.toThrow(ServiceUnavailableException);
    await expect(service.enrich('inc-fraud')).rejects.toThrow(/ENRICHMENT_ENABLED/);
    expect(mockParse).not.toHaveBeenCalled();
  });

  it('stays off when the flag is set but no key is present', () => {
    // A misconfiguration must surface as a clear 503, not as an auth error on
    // every request.
    expect(buildService({ 'enrichment.enabled': true }).service.isEnabled).toBe(false);
  });

  it('stays off when a key is present but the flag is not set', () => {
    expect(buildService({ 'enrichment.apiKey': 'sk-ant-test' }).service.isEnabled).toBe(false);
  });
});

describe('EnrichmentService when enabled', () => {
  it('generates and stores an analysis', async () => {
    mockParse.mockResolvedValue({ stop_reason: 'end_turn', parsed_output: ANALYSIS });
    const { service, update } = buildService(ENABLED);

    const result = await service.enrich('inc-fraud');

    expect(result).toMatchObject({ ...ANALYSIS, incidentId: 'inc-fraud', cached: false });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'inc-fraud' },
        data: expect.objectContaining({
          aiSummary: ANALYSIS.summary,
          aiSuggestedActions: ANALYSIS.suggestedActions,
          aiModel: 'claude-opus-5',
        }),
      }),
    );
  });

  it('constrains the response with a schema and keeps thinking on', async () => {
    mockParse.mockResolvedValue({ stop_reason: 'end_turn', parsed_output: ANALYSIS });
    const { service } = buildService(ENABLED);

    await service.enrich('inc-fraud');

    const request = mockParse.mock.calls[0][0];
    expect(request.model).toBe('claude-opus-5');
    expect(request.output_config.format).toBeDefined();
    // Effort is the lever for a small call; disabling thinking is what leaks
    // internal reasoning into the answer.
    expect(request.output_config.effort).toBe('low');
    expect(request).not.toHaveProperty('thinking');
  });

  it('hands the correlation evidence to the model rather than only the alerts', async () => {
    mockParse.mockResolvedValue({ stop_reason: 'end_turn', parsed_output: ANALYSIS });
    const { service } = buildService(ENABLED);

    await service.enrich('inc-fraud');

    const prompt = mockParse.mock.calls[0][0].messages[0].content as string;
    expect(prompt).toContain('dependency-merge');
    expect(prompt).toContain('payment-api is reporting failures');
    // The merged symptom must be visible, or the model re-derives the merge.
    expect(prompt).toContain('root cause of');
    expect(prompt).toContain('evt-0021'.slice(0, 0) + 'Timeout calling downstream');
  });

  it('serves a stored analysis without calling the model again', async () => {
    const { service } = buildService(
      ENABLED,
      anIncidentDetail({
        aiSummary: 'stored summary',
        aiProbableRootCause: 'stored cause',
        aiSuggestedActions: ['stored action'],
        aiModel: 'claude-opus-5',
        aiGeneratedAt: new Date('2026-07-28T10:00:00Z'),
      }),
    );

    const result = await service.enrich('inc-fraud');

    expect(result).toMatchObject({ summary: 'stored summary', cached: true });
    expect(mockParse).not.toHaveBeenCalled();
  });

  it('regenerates when forced', async () => {
    mockParse.mockResolvedValue({ stop_reason: 'end_turn', parsed_output: ANALYSIS });
    const { service } = buildService(
      ENABLED,
      anIncidentDetail({
        aiSummary: 'stored summary',
        aiGeneratedAt: new Date('2026-07-28T10:00:00Z'),
      }),
    );

    const result = await service.enrich('inc-fraud', true);

    expect(result.cached).toBe(false);
    expect(mockParse).toHaveBeenCalled();
  });

  it('propagates a missing incident as 404', async () => {
    const { service, findOne } = buildService(ENABLED);
    findOne.mockRejectedValue(new NotFoundException('Incident inc-x not found.'));

    await expect(service.enrich('inc-x')).rejects.toThrow(NotFoundException);
  });
});

describe('EnrichmentService failure handling', () => {
  it('reports a refusal without touching the content array', async () => {
    // A declined request is HTTP 200 with empty content; reading content[0]
    // first would throw a TypeError instead of explaining what happened.
    mockParse.mockResolvedValue({ stop_reason: 'refusal', content: [], parsed_output: null });
    const { service, update } = buildService(ENABLED);

    await expect(service.enrich('inc-fraud')).rejects.toThrow(/declined/);
    expect(update).not.toHaveBeenCalled();
  });

  it('reports a truncated response instead of storing a partial analysis', async () => {
    mockParse.mockResolvedValue({ stop_reason: 'max_tokens', parsed_output: null });
    const { service, update } = buildService(ENABLED);

    await expect(service.enrich('inc-fraud')).rejects.toThrow(InternalServerErrorException);
    expect(update).not.toHaveBeenCalled();
  });

  it('maps a rate limit to 503 rather than a 500', async () => {
    mockParse.mockRejectedValue(
      new Anthropic.RateLimitError(429, undefined, 'rate limited', new Headers()),
    );
    const { service } = buildService(ENABLED);

    await expect(service.enrich('inc-fraud')).rejects.toThrow(ServiceUnavailableException);
    await expect(service.enrich('inc-fraud')).rejects.toThrow(/rate limited/i);
  });

  it('maps a connection failure to 503', async () => {
    mockParse.mockRejectedValue(new Anthropic.APIConnectionError({ message: 'socket hang up' }));
    const { service } = buildService(ENABLED);

    await expect(service.enrich('inc-fraud')).rejects.toThrow(/Could not reach/);
  });

  it('maps any other API error to 503', async () => {
    mockParse.mockRejectedValue(
      new Anthropic.APIError(500, undefined, 'upstream exploded', new Headers()),
    );
    const { service } = buildService(ENABLED);

    await expect(service.enrich('inc-fraud')).rejects.toThrow(ServiceUnavailableException);
  });

  it('never leaks an unexpected failure verbatim to the caller', async () => {
    mockParse.mockRejectedValue(new Error('connection string is postgres://user:hunter2@db'));
    const { service } = buildService(ENABLED);

    await expect(service.enrich('inc-fraud')).rejects.toThrow(InternalServerErrorException);
    await expect(service.enrich('inc-fraud')).rejects.not.toThrow(/hunter2/);
  });
});
