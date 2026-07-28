import { ArgumentsHost, BadRequestException, NotFoundException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';

import { Prisma } from '../../../prisma/generated/client';
import { AllExceptionsFilter, ErrorResponseBody, locateSource } from './all-exceptions.filter';

describe('locateSource', () => {
  it('skips framework frames and returns the first frame of our own code', () => {
    const error = new Error('boom');
    error.stack = [
      'Error: boom',
      '    at Object.<anonymous> (/app/node_modules/@nestjs/core/router.js:10:5)',
      '    at CorrelationService.ingest (/app/backend/src/correlation/correlation.service.ts:142:11)',
      '    at /app/backend/src/alerts/alerts.controller.ts:31:7',
    ].join('\n');

    expect(locateSource(error)).toEqual({
      file: '/app/backend/src/correlation/correlation.service.ts',
      line: 142,
      column: 11,
      function: 'CorrelationService.ingest',
    });
  });

  it('parses a frame with no function name', () => {
    const error = new Error('boom');
    error.stack = ['Error: boom', '    at /app/backend/src/main.ts:9:1'].join('\n');

    expect(locateSource(error)).toMatchObject({ file: '/app/backend/src/main.ts', line: 9 });
  });

  it('ignores node internals', () => {
    const error = new Error('boom');
    error.stack = [
      'Error: boom',
      '    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)',
      '    at PrismaService.onModuleInit (/app/backend/src/prisma/prisma.service.ts:20:5)',
    ].join('\n');

    expect(locateSource(error)?.file).toBe('/app/backend/src/prisma/prisma.service.ts');
  });

  it('returns null when every frame belongs to a dependency', () => {
    const error = new Error('boom');
    error.stack = ['Error: boom', '    at x (/app/node_modules/pg/lib/client.js:1:1)'].join('\n');

    expect(locateSource(error)).toBeNull();
  });

  it('returns null for a thrown non-error', () => {
    expect(locateSource('just a string')).toBeNull();
  });
});

describe('AllExceptionsFilter', () => {
  let filter: AllExceptionsFilter;
  let logger: { setContext: jest.Mock; error: jest.Mock; warn: jest.Mock };
  let json: jest.Mock;
  let status: jest.Mock;
  let host: ArgumentsHost;

  beforeEach(() => {
    logger = { setContext: jest.fn(), error: jest.fn(), warn: jest.fn() };
    json = jest.fn();
    status = jest.fn().mockReturnValue({ json });

    const request = {
      method: 'POST',
      url: '/api/v1/alerts',
      headers: { 'x-request-id': 'req-123' },
    } as unknown as Request;

    const response = { status, getHeader: jest.fn() } as unknown as Response;

    host = {
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
    } as unknown as ArgumentsHost;

    filter = new AllExceptionsFilter(logger as unknown as PinoLogger);
  });

  const body = (): ErrorResponseBody => json.mock.calls[0][0] as ErrorResponseBody;

  it('returns the uniform envelope with the request id', () => {
    filter.catch(new NotFoundException('Incident not found'), host);

    expect(status).toHaveBeenCalledWith(404);
    expect(body()).toMatchObject({
      statusCode: 404,
      message: 'Incident not found',
      requestId: 'req-123',
      path: '/api/v1/alerts',
    });
  });

  it('never leaks a stack trace to the client', () => {
    filter.catch(new Error('connection string is postgres://user:hunter2@db'), host);

    expect(body()).not.toHaveProperty('stack');
    // An unrecognised failure may carry internals, so the client gets a fixed
    // string while the log keeps the real message.
    expect(body().message).toBe('An unexpected error occurred.');
    expect(status).toHaveBeenCalledWith(500);
  });

  it('logs the source location of the failing frame', () => {
    const error = new Error('boom');
    error.stack = [
      'Error: boom',
      '    at fn (/app/node_modules/@nestjs/core/router.js:1:1)',
      '    at CorrelationService.ingest (/app/backend/src/correlation/correlation.service.ts:142:11)',
    ].join('\n');

    filter.catch(error, host);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        source: '/app/backend/src/correlation/correlation.service.ts:142:11',
        sourceFunction: 'CorrelationService.ingest',
        requestId: 'req-123',
        statusCode: 500,
      }),
      'Unhandled exception',
    );
  });

  it('logs a client mistake as a warning, not an error', () => {
    // Otherwise a genuine 500 is impossible to spot in the stream.
    filter.catch(new BadRequestException('validation failed'), host);

    expect(logger.warn).toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('keeps validation messages as an array so a form can highlight each field', () => {
    filter.catch(
      new BadRequestException({ message: ['id must be a string', 'host should not be empty'] }),
      host,
    );

    expect(body().message).toEqual(['id must be a string', 'host should not be empty']);
  });

  it('maps a unique violation to 409', () => {
    const conflict = new Prisma.PrismaClientKnownRequestError('duplicate', {
      code: 'P2002',
      clientVersion: '6.19.3',
    });

    filter.catch(conflict, host);

    expect(status).toHaveBeenCalledWith(409);
  });

  it('maps a missing record to 404', () => {
    const missing = new Prisma.PrismaClientKnownRequestError('not found', {
      code: 'P2025',
      clientVersion: '6.19.3',
    });

    filter.catch(missing, host);

    expect(status).toHaveBeenCalledWith(404);
  });

  it('maps a normalisation RangeError to 400', () => {
    // Thrown for an unknown severity or an unparseable timestamp.
    filter.catch(new RangeError('Unknown severity "apocalyptic".'), host);

    expect(status).toHaveBeenCalledWith(400);
    expect(body().message).toContain('apocalyptic');
  });
});
