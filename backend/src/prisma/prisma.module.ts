import { Global, Module } from '@nestjs/common';

import { PrismaService } from './prisma.service';

/**
 * Provides {@link PrismaService} application-wide.
 *
 * Marked global because every feature module (correlation, alerts, incidents)
 * needs database access; registering it once here keeps those modules from
 * repeating the same import.
 */
@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
