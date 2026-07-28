import { NestFactory } from '@nestjs/core';

import { AppModule } from '../src/app.module';
import { IncidentsService } from '../src/incidents/incidents.service';
import { SeedingService } from '../src/seeding/seeding.service';

// This process seeds explicitly, so the bootstrap hook must not do it first.
// Without this, AUTO_SEED=true would load the file during module init and the
// explicit pass below would report "0 new, 50 already present" immediately
// after a reset -- true of the second load, and thoroughly misleading. Set
// before the context is created so `configuration()` reads it.
process.env.AUTO_SEED = 'false';

/**
 * Loads `data/sample_alerts.json` directly, without a running server.
 *
 * Uses `createApplicationContext`, so the same providers the HTTP API uses are
 * wired up but no port is opened. Seeding through the real
 * `CorrelationService` is the point: a separate insert path would let the demo
 * data diverge from what ingestion actually produces.
 *
 * Run with `npm run seed`. Safe to run twice -- alerts are keyed by their
 * source id, so a second run reports zero new alerts and identical totals.
 */
async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    const { read, ingested } = await app.get(SeedingService).seedFromFile();
    const stats = await app.get(IncidentsService).stats();

    process.stdout.write(
      [
        '',
        `  Alerts read      : ${read}`,
        `  Newly ingested   : ${ingested} (${read - ingested} already present)`,
        `  Incidents        : ${stats.totalIncidents}`,
        `  Noise reduction  : ${(stats.reductionRate * 100).toFixed(0)}%`,
        '',
      ].join('\n'),
    );
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`Seed failed: ${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
