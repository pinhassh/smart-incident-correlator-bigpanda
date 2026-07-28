import { Module } from '@nestjs/common';

import { IncidentsModule } from '../incidents/incidents.module';
import { EnrichmentController } from './enrichment.controller';
import { EnrichmentService } from './enrichment.service';

/**
 * Optional AI enrichment.
 *
 * Registered unconditionally so the endpoint always exists and can answer with
 * an explicit 503 when switched off -- a route that vanishes with configuration
 * gives the console a 404 it cannot distinguish from a missing incident.
 */
@Module({
  imports: [IncidentsModule],
  controllers: [EnrichmentController],
  providers: [EnrichmentService],
  exports: [EnrichmentService],
})
export class EnrichmentModule {}
