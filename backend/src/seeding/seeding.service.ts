import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { CorrelationService, RawAlertInput } from '../correlation/correlation.service';
import { PrismaService } from '../prisma/prisma.service';

/** Where the provided dataset lives, relative to the repository root. */
const SAMPLE_PATH = join(__dirname, '..', '..', '..', 'data', 'sample_alerts.json');

/**
 * Loads the sample dataset so a fresh checkout has something to show.
 *
 * Runs on boot only when `AUTO_SEED=true` **and** the database is empty, so
 * restarting the API never re-seeds over real data. Seeding goes through the
 * same {@link CorrelationService} the HTTP endpoints use -- there is no second
 * ingestion path that could drift from the real one.
 */
@Injectable()
export class SeedingService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SeedingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly correlation: CorrelationService,
    private readonly config: ConfigService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.get<boolean>('autoSeed')) return;

    const existing = await this.prisma.alert.count();
    if (existing > 0) {
      this.logger.log(
        `AUTO_SEED is on but the database already holds ${existing} alerts; skipping`,
      );
      return;
    }

    await this.seedFromFile();
  }

  /**
   * Ingests `data/sample_alerts.json`.
   *
   * @param path Override for the dataset location.
   * @returns How many alerts were read and how many were new.
   */
  async seedFromFile(path = SAMPLE_PATH): Promise<{ read: number; ingested: number }> {
    const alerts = JSON.parse(await readFile(path, 'utf8')) as RawAlertInput[];
    const outcomes = await this.correlation.ingestMany(alerts);
    const ingested = outcomes.filter((outcome) => !outcome.duplicate).length;

    const incidents = await this.prisma.incident.count({ where: { mergedIntoId: null } });
    this.logger.log(
      `Seeded ${ingested}/${alerts.length} alerts into ${incidents} incidents from ${path}`,
    );

    return { read: alerts.length, ingested };
  }
}
