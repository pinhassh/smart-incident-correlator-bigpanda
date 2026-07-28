import { timingSafeEqual } from 'node:crypto';

import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

/**
 * Bearer-token guard for the ingest endpoints.
 *
 * The collector accepts events from monitoring agents, which makes these the
 * only endpoints that write. Leaving them open would let anyone fabricate
 * incidents, so agents authenticate with a shared token (`INGEST_TOKEN`) --
 * the same model real collectors use for agent-to-collector traffic.
 *
 * Read endpoints stay unauthenticated: this is a take-home exercise and the
 * reviewer needs the console to work without credentials. In production the
 * read side would sit behind the organisation's SSO.
 */
@Injectable()
export class IngestTokenGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const header = request.headers.authorization ?? '';

    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) {
      throw new UnauthorizedException('Missing bearer token.');
    }

    const expected = this.config.get<string>('ingestToken') ?? '';
    if (!constantTimeEquals(token, expected)) {
      throw new UnauthorizedException('Invalid ingest token.');
    }

    return true;
  }
}

/**
 * Compares two secrets without leaking their contents through timing.
 *
 * A plain `===` returns as soon as two bytes differ, which lets an attacker
 * recover the token one character at a time by measuring response latency.
 * Lengths are compared first because `timingSafeEqual` throws on a mismatch;
 * the length of a token is not the secret.
 */
function constantTimeEquals(candidate: string, expected: string): boolean {
  if (expected.length === 0 || candidate.length !== expected.length) return false;

  return timingSafeEqual(Buffer.from(candidate), Buffer.from(expected));
}
