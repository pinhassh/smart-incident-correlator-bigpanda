# Testing and observability

## Test strategy

199 tests across four levels. `npm test` runs all of them.

| Level       | Tool                     | Covers                                                                                                                                |
| ----------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Unit        | Jest                     | `fingerprint`, `severity`, `time-window`, each rule in isolation, config validation, the exception filter, the enrichment service     |
| Integration | Jest + real Postgres     | `CorrelationService` end to end: the five patterns, idempotency, out-of-order arrival, window expiry, merge depth, concurrent writers |
| E2E         | Jest + supertest         | Every endpoint over HTTP against the real app and database                                                                            |
| Component   | Vitest + Testing Library | Stats bar, filters, incident list, drill-down, evidence panel, AI tab                                                                 |

Coverage on `src/correlation` — the part that would have to be explained in review — is **96%
of statements and 98% of lines**.

### What the tests actually assert

The counts are not the interesting part. These are:

- **50 → 19**, and the shape behind it: 8 / 6 / 4 clusters, a fraud-check root holding 17 alerts
  (5 direct + 12 from the merged symptom), and 15 untouched singletons. Noise is _not_ merged to
  make the headline look better.
- **`payment-api` never appears as a root incident.**
- **Idempotency** — replaying the whole dataset reports every alert as a duplicate and leaves
  the numbers identical.
- **Out-of-order arrival** — a deterministically reversed stream produces the same 19.
- **Concurrency** — three parallel ingests of one fingerprint produce one incident with three
  alerts. This exercises the partial unique index and the retry path.
- **Merge depth stays 1** — after a symptom merges into a cause that is later absorbed by a host
  incident, every merged incident's parent is itself a root.
- **`entity-burst` cannot fire on the sample** — a test reads the real `sample_alerts.json`,
  computes distinct fingerprints per host, and asserts the maximum is 1. The claim in the docs
  is tested, not asserted in prose.
- **Event time, not wall-clock time** — an incident dated 2026-07-09 still accepts an alert from
  2026-07-09 today, and the test asserts the gap to `now()` exceeds the window.

### Two things worth knowing before running them

**`npm test` clears the local database.** The integration and e2e suites test against real
Postgres because the partial unique index and the GIN index are part of what is under test — an
in-memory substitute would prove nothing. Both suites truncate on the way out, so `npm run seed`
afterwards gives exactly 19 incidents again.

**Jest runs with `maxWorkers: 1`.** Both database-backed suites truncate the same tables; in
parallel workers they deleted each other's data and failed only when run together. Serialising
is the honest fix — a database per worker is more setup than this exercise justifies. The
reasoning is written down in `backend/jest.config.js` next to the setting.

```bash
npm test                              # everything
npm run -w backend test -- --coverage # backend with coverage
npm run -w frontend test              # console only
```

---

## Observability

### Every log line carries a request id

`x-request-id` is taken from the inbound header when a caller supplied one — so a trace started
by an upstream gateway stays intact — and generated otherwise. It goes back on the response
header **and** into every error body.

That is the point: a user reports "it failed", pastes the id from the response, and every line
that request produced is one grep away.

nestjs-pino keeps the id in AsyncLocalStorage, so a service logging deep inside the correlation
engine is tagged with its request without threading a context object through every call.

Pretty-printed in development, single-line JSON everywhere else. Authorization headers are
redacted. Passing health probes are not logged — they fire constantly and say nothing when they
pass.

### The exception filter answers "where did it break?"

`AllExceptionsFilter` does two separate jobs.

**For the client:** one envelope shape for every failure, carrying the request id and never a
stack trace. Leaking internals to callers is both an information disclosure and useless to them.

**For the operator:** the full stack _plus_ a `source` field naming the first frame that belongs
to this codebase rather than to a dependency.

```json
{
  "requestId": "1fc6dd33-…",
  "method": "POST",
  "path": "/api/v1/alerts",
  "statusCode": 401,
  "errorName": "UnauthorizedException",
  "message": "Invalid ingest token.",
  "source": "…/backend/src/alerts/ingest-token.guard.ts:34:13",
  "sourceFunction": "IngestTokenGuard.canActivate",
  "stack": "…"
}
```

A raw stack usually opens with a dozen framework frames. `source` answers which file and line of
_ours_ actually broke, without reading any of them.

Client mistakes are logged at `warn`, not `error`. Otherwise a genuine 500 is impossible to spot
in the stream.

### Domain logging

`CorrelationService` logs at `debug`:

```
Alert evt-0024 -> incident 3e7e… (root 3e7e…) via [fingerprint-window:CREATED, dependency-merge:MERGED]
```

One line per alert showing every rule that acted. Set `LOG_LEVEL=debug` to see the engine think.

### Health is readiness, not just liveness

`GET /health` pings the database and returns **503** when it cannot reach it. A process that is
up but cannot reach Postgres can only produce errors; an orchestrator needs to stop routing to
it rather than keep sending traffic.

```json
{ "status": "ok", "uptimeSeconds": 41, "timestamp": "…", "checks": { "database": "up" } }
```

### Configuration fails at boot

`validateEnvironment` runs before anything starts and reports **every** problem at once. A typo
in `CORRELATION_WINDOW_MINUTES` stops the process with a precise message rather than silently
becoming `NaN` and quietly correlating nothing.

---

## Trying the failure paths

```bash
# Bad token → 401, and a log line whose `source` points at the guard
curl -X POST localhost:3000/api/v1/alerts \
  -H 'authorization: Bearer wrong' -H 'content-type: application/json' -d '{}'

# Unknown severity → 400 naming the value, not a silent downgrade
curl -X POST localhost:3000/api/v1/alerts \
  -H 'authorization: Bearer local-dev-token' -H 'content-type: application/json' \
  -d '{"id":"x","timestamp":"2026-07-09T09:00:00Z","host":"h","service":"s","severity":"apocalyptic","message":"m"}'

# Your own trace id, echoed back on the response and present in the logs
curl -i -H 'x-request-id: my-trace' localhost:3000/api/v1/incidents/nope
```
