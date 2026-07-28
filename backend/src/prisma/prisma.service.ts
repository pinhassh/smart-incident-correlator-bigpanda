import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { PrismaClient } from '../../prisma/generated/client';

/**
 * The application's single database handle.
 *
 * Extends the generated `PrismaClient` so every Prisma model and helper is
 * available on the injected instance, and ties the connection to Nest's
 * lifecycle: connect once on boot, disconnect cleanly on shutdown.
 *
 * The connection is opened eagerly in {@link onModuleInit} rather than lazily on
 * first query, so a bad `DATABASE_URL` fails the process at startup instead of
 * surfacing as a 500 on the first request.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Database connection established');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    this.logger.log('Database connection closed');
  }
}
