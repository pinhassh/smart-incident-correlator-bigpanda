import { Module } from '@nestjs/common';

import { CorrelationModule } from '../correlation/correlation.module';
import { AlertsController } from './alerts.controller';

/** The write side of the collector. */
@Module({
  imports: [CorrelationModule],
  controllers: [AlertsController],
})
export class AlertsModule {}
