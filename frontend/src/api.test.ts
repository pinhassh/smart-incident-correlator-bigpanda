import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError, fetchIncidents, fetchStats, toQueryString } from './api';
import { DEFAULT_FILTERS } from './types';

afterEach(() => vi.unstubAllGlobals());

/** Stubs fetch with one canned response. */
function stubFetch(response: Partial<Response> & { json: () => Promise<unknown> }) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, ...response });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('toQueryString', () => {
  it('repeats severity rather than joining it, so a value may contain a comma', () => {
    const query = toQueryString({ ...DEFAULT_FILTERS, severity: ['CRITICAL', 'WARNING'] });

    expect(query).toContain('severity=CRITICAL&severity=WARNING');
  });

  it('omits filters that are not set', () => {
    const query = toQueryString(DEFAULT_FILTERS);

    expect(query).not.toContain('service=');
    expect(query).not.toContain('host=');
    expect(query).toContain('sortBy=lastSeen');
  });

  it('encodes values that need it', () => {
    const query = toQueryString({ ...DEFAULT_FILTERS, q: 'bad gateway & 502' });

    expect(query).toContain('q=bad+gateway+%26+502');
  });
});

describe('request handling', () => {
  it('calls the relative API path so the host is never baked into the bundle', async () => {
    const fetchMock = stubFetch({ json: async () => ({ totalAlerts: 50 }) });

    await fetchStats();

    expect(fetchMock).toHaveBeenCalledWith('/api/v1/stats', undefined);
  });

  it('passes the filters through to the query string', async () => {
    const fetchMock = stubFetch({ json: async () => ({ total: 0, incidents: [] }) });

    await fetchIncidents({ ...DEFAULT_FILTERS, service: 'nginx' });

    expect(fetchMock.mock.calls[0][0]).toContain('service=nginx');
  });

  it('unwraps the error envelope and keeps the request id', async () => {
    stubFetch({
      ok: false,
      status: 404,
      json: async () => ({ message: 'Incident x not found.', requestId: 'req-42' }),
    });

    await expect(fetchStats()).rejects.toMatchObject({
      name: 'ApiError',
      status: 404,
      message: 'Incident x not found.',
      // Surfacing this is what lets a user report a failure that can be found.
      requestId: 'req-42',
    });
  });

  it('joins the per-field messages a validation failure returns', async () => {
    stubFetch({
      ok: false,
      status: 400,
      json: async () => ({ message: ['id must be a string', 'host should not be empty'] }),
    });

    await expect(fetchStats()).rejects.toThrow('id must be a string; host should not be empty');
  });

  it('still throws when the error body is not JSON', async () => {
    stubFetch({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error('not json');
      },
    });

    await expect(fetchStats()).rejects.toBeInstanceOf(ApiError);
  });
});
