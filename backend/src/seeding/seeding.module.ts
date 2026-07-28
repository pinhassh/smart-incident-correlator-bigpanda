import { Module } from '@nestjs/common';

import { CorrelationModule } from '../correlation/correlation.module';
import { SeedingService } from './seeding.service';

/** Optional bootstrap seeding, controlled by `AUTO_SEED`. */
@Module({
  imports: [CorrelationModule],
  providers: [SeedingService],
  exports: [SeedingService],
})
export class SeedingModule {}
