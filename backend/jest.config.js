/**
 * Jest configuration.
 *
 * Lives in its own file rather than in package.json so the reasoning below can
 * be written down next to the setting it explains.
 */
module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '.',
  testRegex: '.*\\.spec\\.ts$',

  // Only TypeScript is compiled. Matching .js as well would pull the generated
  // Prisma client through ts-jest and warn on every run.
  transform: { '^.+\\.ts$': 'ts-jest' },

  // The integration and e2e suites both talk to the Postgres from
  // docker-compose and truncate the tables between tests. Jest runs test files
  // in parallel workers by default, which lets those two suites delete each
  // other's data mid-run -- they pass alone and fail together. Serialising is
  // the honest fix; isolating them would mean a database per worker, which is
  // more setup than this exercise justifies.
  maxWorkers: 1,

  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.spec.ts',
    '!src/main.ts',
    // Module classes are declaration-only.
    '!src/**/*.module.ts',
  ],
  coverageDirectory: './coverage',
  testEnvironment: 'node',
};
