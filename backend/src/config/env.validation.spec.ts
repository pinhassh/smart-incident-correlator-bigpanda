import { LogLevel, NodeEnv, validateEnvironment } from './env.validation';

/** The two settings with no safe default. */
const REQUIRED = {
  DATABASE_URL: 'postgresql://correlator:correlator@localhost:5432/incidents?schema=public',
  INGEST_TOKEN: 'local-dev-token',
};

describe('validateEnvironment', () => {
  it('accepts a minimal environment and fills in the defaults', () => {
    const config = validateEnvironment({ ...REQUIRED });

    expect(config.NODE_ENV).toBe(NodeEnv.Development);
    expect(config.PORT).toBe(3000);
    expect(config.LOG_LEVEL).toBe(LogLevel.Info);
    expect(config.CORRELATION_WINDOW_MINUTES).toBe(10);
    expect(config.ENTITY_BURST_THRESHOLD).toBe(3);
    expect(config.AUTO_SEED).toBe(false);
    expect(config.ENRICHMENT_ENABLED).toBe(false);
  });

  it('coerces the numeric strings the environment always provides', () => {
    const config = validateEnvironment({
      ...REQUIRED,
      PORT: '4000',
      CORRELATION_WINDOW_MINUTES: '15',
      ENTITY_BURST_THRESHOLD: '5',
    });

    expect(config.PORT).toBe(4000);
    expect(config.CORRELATION_WINDOW_MINUTES).toBe(15);
    expect(config.ENTITY_BURST_THRESHOLD).toBe(5);
  });

  it('reads booleans from the strings dotenv produces', () => {
    expect(validateEnvironment({ ...REQUIRED, AUTO_SEED: 'true' }).AUTO_SEED).toBe(true);
    expect(validateEnvironment({ ...REQUIRED, AUTO_SEED: '1' }).AUTO_SEED).toBe(true);
    expect(validateEnvironment({ ...REQUIRED, AUTO_SEED: 'false' }).AUTO_SEED).toBe(false);
  });

  it('refuses to start without a database URL', () => {
    expect(() => validateEnvironment({ INGEST_TOKEN: 'token' })).toThrow(/DATABASE_URL/);
  });

  it('refuses to start without an ingest token', () => {
    // An empty token would leave the collector open to anyone.
    expect(() => validateEnvironment({ DATABASE_URL: REQUIRED.DATABASE_URL })).toThrow(
      /INGEST_TOKEN/,
    );
  });

  it('rejects a window that would silently become NaN', () => {
    expect(() => validateEnvironment({ ...REQUIRED, CORRELATION_WINDOW_MINUTES: 'ten' })).toThrow(
      /CORRELATION_WINDOW_MINUTES/,
    );
  });

  it('rejects an out-of-range port', () => {
    expect(() => validateEnvironment({ ...REQUIRED, PORT: '70000' })).toThrow(/PORT/);
  });

  it('rejects an unknown log level', () => {
    expect(() => validateEnvironment({ ...REQUIRED, LOG_LEVEL: 'chatty' })).toThrow(/LOG_LEVEL/);
  });

  it('reports every problem at once rather than one per restart', () => {
    expect(() => validateEnvironment({ PORT: 'abc', LOG_LEVEL: 'chatty' })).toThrow(
      /DATABASE_URL[\s\S]*INGEST_TOKEN/,
    );
  });
});
