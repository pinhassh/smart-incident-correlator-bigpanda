import { Controller, Get } from '@nestjs/common';

/** Shape returned by the liveness probe. */
export interface HealthStatus {
  status: 'ok';
  uptimeSeconds: number;
  timestamp: string;
}

/**
 * Liveness probe, served from `/health` (outside the `/api/v1` prefix) so that
 * uptime checks do not need to track the API version.
 *
 * A database readiness check is added once the persistence layer exists.
 */
@Controller('health')
export class HealthController {
  @Get()
  check(): HealthStatus {
    return {
      status: 'ok',
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }
}
