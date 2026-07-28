import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { CorrelationModule } from './correlation/correlation.module';
import { HealthController } from './health/health.controller';
import { PrismaModule } from './prisma/prisma.module';

/**
 * Root module.
 *
 * Feature modules (correlation, alerts, incidents, enrichment) are registered
 * here as they are built out. Currently wired: configuration, database access,
 * and the liveness probe.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../.env'],
    }),
    PrismaModule,
    CorrelationModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
