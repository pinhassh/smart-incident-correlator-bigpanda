import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';

import { Prisma } from '../../../prisma/generated/client';
import { REQUEST_ID_HEADER } from '../logging/logging.module';

/** Uniform error body. Every failure the API returns looks like this. */
export interface ErrorResponseBody {
  statusCode: number;
  error: string;
  message: string | string[];
  /** Echoes the log correlation id so a reported failure can be found. */
  requestId: string;
  path: string;
  timestamp: string;
}

/** A parsed stack frame pointing at first-party code. */
export interface SourceLocation {
  file: string;
  line: number;
  column: number;
  function?: string;
}

/** `at fn (/path/file.ts:12:34)` and the bare `at /path/file.ts:12:34`. */
const STACK_FRAME = /^\s*at\s+(?:(.+?)\s+\()?(.+?):(\d+):(\d+)\)?$/;

/** Frames from these paths are noise when locating a bug. */
const VENDOR_FRAGMENTS = ['node_modules', 'node:internal'];

/**
 * Catches everything that escapes a handler.
 *
 * Two jobs, deliberately kept apart:
 *
 * **What the client sees** -- one envelope shape for every failure, carrying
 * the request id and never a stack trace. Leaking internals to callers is both
 * an information disclosure and useless to them.
 *
 * **What the operator sees** -- the full stack plus a `source` field naming the
 * first frame that belongs to this codebase rather than to a dependency. A raw
 * stack usually opens with a dozen framework frames; `source` answers "which
 * file and line of ours actually broke" without reading any of them.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(AllExceptionsFilter.name);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();

    const { status, message, error } = describe(exception);
    const requestId = String(
      request.headers[REQUEST_ID_HEADER] ?? response.getHeader(REQUEST_ID_HEADER) ?? '',
    );
    const source = locateSource(exception);

    const logPayload = {
      requestId,
      method: request.method,
      path: request.url,
      statusCode: status,
      errorName: exception instanceof Error ? exception.name : typeof exception,
      message,
      // "Exactly where in the code this failed", ahead of the raw stack.
      source: source ? `${source.file}:${source.line}:${source.column}` : undefined,
      sourceFunction: source?.function,
      stack: exception instanceof Error ? exception.stack : undefined,
    };

    // Client mistakes are not operational problems; logging them as errors
    // makes a genuine 500 impossible to spot.
    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(logPayload, 'Unhandled exception');
    } else {
      this.logger.warn(logPayload, 'Request rejected');
    }

    const body: ErrorResponseBody = {
      statusCode: status,
      error,
      message,
      requestId,
      path: request.url,
      timestamp: new Date().toISOString(),
    };

    response.status(status).json(body);
  }
}

/** Maps any thrown value onto an HTTP status, title and message. */
function describe(exception: unknown): {
  status: number;
  error: string;
  message: string | string[];
} {
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const payload = exception.getResponse();

    if (typeof payload === 'object' && payload !== null) {
      const shaped = payload as { message?: string | string[]; error?: string };
      return {
        status,
        error: shaped.error ?? exception.name,
        // ValidationPipe returns an array of constraint failures; keeping it an
        // array lets a form highlight each offending field.
        message: shaped.message ?? exception.message,
      };
    }

    return { status, error: exception.name, message: String(payload) };
  }

  const prismaFailure = describePrisma(exception);
  if (prismaFailure) return prismaFailure;

  if (exception instanceof RangeError) {
    // Thrown by the normalisation layer for unusable input, e.g. an unknown
    // severity or an unparseable timestamp.
    return { status: HttpStatus.BAD_REQUEST, error: 'Bad Request', message: exception.message };
  }

  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    error: 'Internal Server Error',
    // Anything unrecognised may carry internal detail, so the client gets a
    // fixed string while the log keeps the real message.
    message: 'An unexpected error occurred.',
  };
}

/** Turns the Prisma error codes this API can actually hit into HTTP status. */
function describePrisma(
  exception: unknown,
): { status: number; error: string; message: string } | null {
  if (!(exception instanceof Prisma.PrismaClientKnownRequestError)) return null;

  switch (exception.code) {
    case 'P2002':
      return {
        status: HttpStatus.CONFLICT,
        error: 'Conflict',
        message: 'A record with these values already exists.',
      };
    case 'P2025':
      return {
        status: HttpStatus.NOT_FOUND,
        error: 'Not Found',
        message: 'The requested record does not exist.',
      };
    case 'P2003':
      return {
        status: HttpStatus.BAD_REQUEST,
        error: 'Bad Request',
        message: 'Referenced record does not exist.',
      };
    default:
      return null;
  }
}

/**
 * Finds the first stack frame belonging to this codebase.
 *
 * @param exception The thrown value.
 * @returns The location, or `null` when there is no usable stack.
 */
export function locateSource(exception: unknown): SourceLocation | null {
  if (!(exception instanceof Error) || !exception.stack) return null;

  for (const rawLine of exception.stack.split('\n').slice(1)) {
    const match = STACK_FRAME.exec(rawLine);
    if (!match) continue;

    const [, fn, file, line, column] = match;
    if (VENDOR_FRAGMENTS.some((fragment) => file.includes(fragment))) continue;

    return {
      file,
      line: Number(line),
      column: Number(column),
      function: fn?.trim() || undefined,
    };
  }

  return null;
}
