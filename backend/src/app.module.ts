import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';

import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { LoggingModule } from './common/logging/logging.module';
import configuration from './config/configuration';
import { validateEnvironment } from './config/env.validation';
import { CorrelationModule } from './correlation/correlation.module';
import { HealthController } from './health/health.controller';
import { PrismaModule } from './prisma/prisma.module';

/**
 * Root module.
 *
 * Feature modules (alerts, incidents, enrichment) are registered here as they
 * are built out. Currently wired: validated configuration, structured logging,
 * global error handling, database access, the correlation engine, and the
 * health probe.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../.env'],
      load: [configuration],
      // A bad environment stops the process at boot with every problem listed,
      // rather than surfacing later as an undefined value deep inside a request.
      validate: validateEnvironment,
    }),
    LoggingModule,
    PrismaModule,
    CorrelationModule,
  ],
  controllers: [HealthController],
  providers: [
    // Registered as a provider rather than through useGlobalFilters so Nest can
    // inject the logger into it.
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
