import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { HealthController } from './health/health.controller';

/**
 * Root module.
 *
 * Feature modules (correlation, alerts, incidents, enrichment) are registered
 * here as they are built out; this scaffold stage wires configuration and the
 * liveness probe only.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../.env'],
    }),
  ],
  controllers: [HealthController],
})
export class AppModule {}
