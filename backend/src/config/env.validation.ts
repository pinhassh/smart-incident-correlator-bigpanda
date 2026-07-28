import { plainToInstance, Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
  validateSync,
} from 'class-validator';

/** Deployment mode. Controls log format and a few safety defaults. */
export enum NodeEnv {
  Development = 'development',
  Test = 'test',
  Production = 'production',
}

/** Pino levels, ordered least to most verbose. */
export enum LogLevel {
  Fatal = 'fatal',
  Error = 'error',
  Warn = 'warn',
  Info = 'info',
  Debug = 'debug',
  Trace = 'trace',
}

/** Reads `"true"`/`"1"` from the environment as a boolean. */
const toBoolean = () =>
  Transform(({ value }) => value === true || value === 'true' || value === '1');

/** Reads a numeric environment string as a number. */
const toNumber = () => Transform(({ value }) => (value === undefined ? value : Number(value)));

/**
 * The environment this service accepts, as a validated schema.
 *
 * Every value the application reads is declared here with its type and bounds.
 * Nothing else is trusted: a typo in `CORRELATION_WINDOW_MINUTES` should stop
 * the process at boot with a precise message, not silently produce `NaN` and
 * quietly correlate nothing.
 */
export class EnvironmentVariables {
  @IsEnum(NodeEnv)
  @IsOptional()
  NODE_ENV: NodeEnv = NodeEnv.Development;

  @toNumber()
  @IsInt()
  @Min(1)
  @Max(65535)
  @IsOptional()
  PORT = 3000;

  /** Postgres connection string. The one setting with no safe default. */
  @IsString()
  @IsNotEmpty()
  DATABASE_URL!: string;

  @IsEnum(LogLevel)
  @IsOptional()
  LOG_LEVEL: LogLevel = LogLevel.Info;

  /** Bearer token the collector requires on ingest endpoints. */
  @IsString()
  @IsNotEmpty()
  INGEST_TOKEN!: string;

  @toNumber()
  @IsInt()
  @Min(1)
  @IsOptional()
  CORRELATION_WINDOW_MINUTES = 10;

  @IsString()
  @IsNotEmpty()
  @IsOptional()
  CORRELATION_RULES = 'fingerprint-window,dependency-merge,entity-burst';

  @toNumber()
  @IsInt()
  @Min(2)
  @IsOptional()
  ENTITY_BURST_THRESHOLD = 3;

  @toBoolean()
  @IsBoolean()
  @IsOptional()
  AUTO_SEED = false;

  @toBoolean()
  @IsBoolean()
  @IsOptional()
  ENRICHMENT_ENABLED = false;

  @IsString()
  @IsOptional()
  ANTHROPIC_API_KEY?: string;
}

/**
 * Validates the process environment at boot.
 *
 * Wired into `ConfigModule.forRoot({ validate })`, so an invalid environment
 * fails startup with every problem listed at once rather than surfacing as a
 * confusing runtime error on the first request that happens to need the value.
 *
 * @param raw Environment as read from `process.env` and the `.env` file.
 * @returns The validated, type-coerced configuration.
 * @throws {Error} Listing every constraint that failed.
 */
export function validateEnvironment(raw: Record<string, unknown>): EnvironmentVariables {
  const config = plainToInstance(EnvironmentVariables, raw, {
    enableImplicitConversion: false,
    exposeDefaultValues: true,
  });

  const errors = validateSync(config, { skipMissingProperties: false });

  if (errors.length > 0) {
    const details = errors
      .map((error) => `  ${error.property}: ${Object.values(error.constraints ?? {}).join('; ')}`)
      .join('\n');

    throw new Error(`Invalid environment configuration:\n${details}`);
  }

  return config;
}
