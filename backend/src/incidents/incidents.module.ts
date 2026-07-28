import { Module } from '@nestjs/common';

import { CorrelationModule } from '../correlation/correlation.module';
import { IncidentsController } from './incidents.controller';
import { IncidentsService } from './incidents.service';

/** The read side of the collector. */
@Module({
  imports: [CorrelationModule],
  controllers: [IncidentsController],
  providers: [IncidentsService],
  exports: [IncidentsService],
})
export class IncidentsModule {}
