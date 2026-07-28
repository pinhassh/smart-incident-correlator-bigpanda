import 'reflect-metadata';

import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';

import { AppModule } from './app.module';

/**
 * Boots the collector API.
 *
 * Everything is namespaced under `/api/v1` except `/health`, which stays at the
 * root so container orchestrators and uptime checks can probe it without
 * knowing the API version.
 */
async function bootstrap(): Promise<void> {
  // Buffered so the lines logged during module initialisation are replayed
  // through pino once it exists, instead of being printed in a second format.
  const app = await NestFactory.create(AppModule, { bufferLogs: true });

  // Routes Nest's own Logger through pino, so framework output and application
  // output share one format and one request id.
  app.useLogger(app.get(Logger));
  app.flushLogs();

  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.enableCors({ origin: true });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Lets `docker stop` and Ctrl+C run onModuleDestroy, which closes the
  // database connection instead of dropping it.
  app.enableShutdownHooks();

  SwaggerModule.setup(
    'api/docs',
    app,
    SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('Alert Noise Reducer')
        .setDescription(
          'Collector API. Monitoring agents push alerts to /alerts; the correlation engine ' +
            'groups them into incidents and records why. Ingest requires the bearer token ' +
            'from INGEST_TOKEN.',
        )
        .setVersion('1.0')
        .addBearerAuth({ type: 'http', scheme: 'bearer', description: 'INGEST_TOKEN' })
        .build(),
    ),
    { jsonDocumentUrl: 'api/docs.json' },
  );

  const config = app.get(ConfigService);
  const port = config.get<number>('port') ?? 3000;
  await app.listen(port);

  app.get(Logger).log(`Collector API listening on http://localhost:${port}`);
}

void bootstrap();
