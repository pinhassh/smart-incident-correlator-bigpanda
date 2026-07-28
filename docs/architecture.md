# Architecture

## Shape of the system

```
monitoring agents
      │  POST /api/v1/alerts        (bearer token)
      ▼
┌─────────────────────────────────────────────────┐
│ NestJS collector                                │
│                                                 │
│  AlertsController ──▶ CorrelationService        │
│                          │                      │
│                          ├─ fingerprint-window  │  places the alert
│                          ├─ dependency-merge    │  folds symptom into cause
│                          └─ entity-burst        │  groups a sick host
│                          │                      │
│                          ▼  one transaction     │
│                    PrismaService                │
│                                                 │
│  IncidentsController ◀── IncidentsService       │  read model, roll-up
│  EnrichmentController ◀─ EnrichmentService      │  optional, off by default
└─────────────────────────────────────────────────┘
      │                                    ▲
      ▼                                    │  GET /api/v1/incidents
  PostgreSQL 16                       React console
```

The system is a **collector**, not a poller. Agents push events to it, which is how a real
alerting pipeline works — `sample_alerts.json` is replayed through the same endpoints by
`npm run simulate` rather than being read as though the file were the architecture.

## Why these pieces

| Choice              | Reason                                                                                                                                                      |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **NestJS 11**       | Dependency injection is what lets the correlation engine be a pure service with a swappable store port, which is what makes it testable without a database. |
| **PostgreSQL 16**   | The partial unique index and the GIN index below. Neither is expressible in SQLite.                                                                         |
| **Prisma 6**        | Typed queries against the generated client, and migrations that are plain reviewable SQL.                                                                   |
| **React 19 + Vite** | The console is a read-mostly table with a drill-down; nothing here needs a heavier framework. Plain CSS in one file — no Tailwind setup to explain.         |

## Data model

Three tables carry the whole domain.

```
Alert                          Incident                        CorrelationDecision
─────                          ────────                        ───────────────────
id  ← natural key from         id                              id
     the source (evt-0001)     fingerprint                     alertId
timestamp  ← event time        service, title                  incidentId ──┐
host, service, severity        status  OPEN | CLOSED           rule         │
message, tags[]                severity  (max of members)      action       │
fingerprint                    firstSeen, lastSeen             reason       │
receivedAt                     alertCount, hosts[]  ← denorm   details jsonb│
incidentId ──────────────────▶ triggeredByRule                 createdAt    │
                               correlationReason                            │
                               mergedIntoId ──▶ Incident ◀──────────────────┘
                               ai* (optional enrichment)
```

Three properties of this model do most of the work:

**`Alert.id` is the source's own id, not a generated one.** Ingest is an insert keyed on it, so
redelivering an event is a no-op. That single choice is what makes at-least-once delivery safe
and lets the simulator redeliver 20% of the stream without changing the result.

**Counters are denormalised onto `Incident`.** `alertCount`, `hosts` and `severity` are
maintained at write time, so listing incidents never touches the alert table.

**Merging is a pointer, not a move.** `mergedIntoId` makes a merge O(1) and preserves the
symptom/cause structure for the UI. Depth is capped at one level: when X merges into Y, X's
existing children are re-pointed at Y, so a read resolves at most one hop.

## The two indexes that matter

Both live in `backend/prisma/migrations/20260728114028_init/migration.sql`.

### Partial unique index — concurrency safety

```sql
CREATE UNIQUE INDEX "incident_open_fingerprint_uniq"
    ON "Incident" ("fingerprint")
    WHERE "status" = 'OPEN'::"IncidentStatus";
```

At most one OPEN incident per fingerprint, enforced by Postgres across connections. Two workers
racing on the same fingerprint cannot both create an incident: the loser takes a unique
violation, and since that aborts the transaction, `CorrelationService` retries — on the retry
the winner's incident is visible and the alert attaches to it. No distributed lock, no
single-writer bottleneck.

The `WHERE` clause is the whole point. A plain unique index would be wrong: once an incident is
CLOSED the same fingerprint must be free to open a new occurrence.

**This is hand-written SQL** because Prisma's schema language cannot express a predicate.
Introspection ignores indexes carrying a `WHERE` clause, so `prisma migrate diff` stays empty
and will not try to drop it.

### GIN index — dependency lookups

```prisma
@@index([tags(ops: ArrayOps)], type: Gin)
```

The dependency rule looks up alerts by tag containment (`tags @> ARRAY['dependency:fraud-check']`).
A B-tree cannot serve that; GIN indexes the array elements themselves.

Worth noting: this one **is** expressible in Prisma, so it is not hand-written. Declaring it as
raw SQL instead would leave the database permanently ahead of the schema — `prisma migrate diff`
would return `DROP INDEX` and `migrate dev` would prompt for a corrective migration on every
run.

## Configuration

Every setting is validated at boot by `src/config/env.validation.ts`. A typo in
`CORRELATION_WINDOW_MINUTES` stops the process with a precise message rather than silently
becoming `NaN` and quietly correlating nothing. Every problem is reported at once rather than
one per restart.

| Variable                     | Default   | Effect                                                  |
| ---------------------------- | --------- | ------------------------------------------------------- |
| `DATABASE_URL`               | —         | Required                                                |
| `INGEST_TOKEN`               | —         | Required; bearer token for the ingest endpoints         |
| `CORRELATION_WINDOW_MINUTES` | 10        | Rolling window                                          |
| `CORRELATION_RULES`          | all three | Pipeline and its order; remove a name to disable a rule |
| `ENTITY_BURST_THRESHOLD`     | 3         | Distinct failures per host before it is treated as sick |
| `AUTO_SEED`                  | false     | Load the sample on boot when the database is empty      |
| `ENRICHMENT_ENABLED`         | false     | Optional AI layer                                       |

## Build notes

- **The generated Prisma client lives at `backend/prisma/generated/client`** and is gitignored.
  It is imported by relative path. A tsconfig path alias would not work: `nest build` uses plain
  `tsc`, which does not rewrite aliases at runtime.
- **Prisma CLI runs from the repo root** (`--schema backend/prisma/schema.prisma`) so the single
  root `.env` is picked up automatically.
- **`backend/scripts/` is excluded from `tsconfig.build.json`.** Those files import from `src/`,
  which would widen the computed `rootDir` and emit `dist/src/main.js` instead of
  `dist/main.js`. They run through `ts-node`.
