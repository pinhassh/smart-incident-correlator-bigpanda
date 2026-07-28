import { LogLevel, NodeEnv } from './env.validation';

/** Application settings, grouped by concern. */
export interface AppConfiguration {
  nodeEnv: NodeEnv;
  isProduction: boolean;
  port: number;
  logLevel: LogLevel;
  ingestToken: string;
  correlation: {
    windowMinutes: number;
    rules: string[];
    entityBurstThreshold: number;
  };
  autoSeed: boolean;
  enrichment: {
    enabled: boolean;
    apiKey?: string;
  };
}

/**
 * Builds the typed configuration object.
 *
 * Registered as a `ConfigModule` load function, so callers can read
 * `config.get('correlation.windowMinutes')` instead of re-parsing raw strings
 * at every call site. `validateEnvironment` has already run by this point, so
 * every value here is known to be well-formed.
 *
 * @returns The application configuration.
 */
export default function configuration(): AppConfiguration {
  const nodeEnv = (process.env.NODE_ENV as NodeEnv) ?? NodeEnv.Development;

  return {
    nodeEnv,
    isProduction: nodeEnv === NodeEnv.Production,
    port: Number(process.env.PORT ?? 3000),
    logLevel: (process.env.LOG_LEVEL as LogLevel) ?? LogLevel.Info,
    ingestToken: process.env.INGEST_TOKEN ?? '',
    correlation: {
      windowMinutes: Number(process.env.CORRELATION_WINDOW_MINUTES ?? 10),
      rules: (process.env.CORRELATION_RULES ?? 'fingerprint-window,dependency-merge,entity-burst')
        .split(',')
        .map((rule) => rule.trim())
        .filter(Boolean),
      entityBurstThreshold: Number(process.env.ENTITY_BURST_THRESHOLD ?? 3),
    },
    autoSeed: process.env.AUTO_SEED === 'true',
    enrichment: {
      enabled: process.env.ENRICHMENT_ENABLED === 'true',
      apiKey: process.env.ANTHROPIC_API_KEY,
    },
  };
}
