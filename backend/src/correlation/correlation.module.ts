import { Module } from '@nestjs/common';

import { CorrelationService } from './correlation.service';

/**
 * Bundles the correlation engine.
 *
 * Exports only {@link CorrelationService}: the rules and the store are
 * implementation detail, and nothing outside this module should be able to
 * reach past the engine and place an alert by hand.
 */
@Module({
  providers: [CorrelationService],
  exports: [CorrelationService],
})
export class CorrelationModule {}
