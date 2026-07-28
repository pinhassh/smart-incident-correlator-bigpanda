import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import type { Response } from 'express';

import { PrismaService } from '../prisma/prisma.service';

/** Shape returned by the health probe. */
export interface HealthStatus {
  status: 'ok' | 'degraded';
  uptimeSeconds: number;
  timestamp: string;
  checks: {
    database: 'up' | 'down';
  };
}

/**
 * Health probe, served from `/health` (outside the `/api/v1` prefix) so uptime
 * checks do not need to track the API version.
 *
 * Readiness, not just liveness: the process being up is not useful if it cannot
 * reach Postgres, since every request either reads or writes. A failed database
 * check returns 503 so an orchestrator stops routing traffic here rather than
 * sending it to an instance that can only produce errors.
 */
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async check(@Res({ passthrough: true }) response: Response): Promise<HealthStatus> {
    const database = await this.pingDatabase();

    response.status(database === 'up' ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);

    return {
      status: database === 'up' ? 'ok' : 'degraded',
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      checks: { database },
    };
  }

  /** Cheapest possible round trip that proves the connection is alive. */
  private async pingDatabase(): Promise<'up' | 'down'> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return 'up';
    } catch {
      // Deliberately swallowed: the probe's job is to report, not to throw. The
      // underlying failure is already logged by PrismaService.
      return 'down';
    }
  }
}
