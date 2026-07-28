# Design

Why this system is built the way it is: the approach, the trade-offs I made, how it behaves at
scale, and what I would do next.

---

## 1. The approach

### What the data actually contains

I started by reading the fifty alerts rather than by picking an algorithm. Five patterns are in
there, and each one rules out a naive approach:

| Pattern          | In the data                                                           | What it rules out                               |
| ---------------- | --------------------------------------------------------------------- | ----------------------------------------------- |
| Flapping         | `web-03`/`nginx` 502s — 8 alerts, 09:05–09:08:30, every 30s           | Nothing; this is the easy case                  |
| Slow burn        | `db-01`/`postgres` query latency — 6 alerts, 90s apart                | A window narrower than ~2 minutes               |
| Multi-host storm | `payment-api` across `pay-01`–`pay-04` — 12 alerts                    | **Grouping by host**                            |
| Causal chain     | `fraud-check` OOM while payment alerts carry `dependency:fraud-check` | Treating every group as independent             |
| Long gaps        | `cache-02`/`redis` at 10:10, 10:15, 10:20, 10:25 — exactly 300s apart | A window anchored to `firstSeen`                |
| Noise            | 15 unrelated singletons (deploys, backups, config reloads)            | Any "merge everything in this window" heuristic |

35 alerts belong to the five clusters, 15 stand alone. 15 + 4 root incidents = **19**.

### Correlation is incremental, not batch

Each alert is placed against the currently **open** incidents and nothing is recomputed. This
is the single most important structural decision in the system.

The obvious alternative — load all alerts, sort, group — is O(n²) in comparisons and has to be
re-run whenever anything arrives. It works beautifully on fifty alerts and is unrunnable at
fifty million. Incremental placement costs a handful of index lookups per alert regardless of
how much history exists, because the lookups are bounded by the number of _live_ incidents, not
by the size of the alert table.

Everything else follows from that: state lives in Postgres rather than in memory, so workers
are stateless and can be scaled horizontally; counters are denormalised onto the incident row,
so listing incidents never touches the alert table.

### Rules are additive and independent

```ts
interface CorrelationRule {
  readonly name: string;
  evaluate(alert: NormalizedAlert, ctx: RuleContext): Promise<RuleDecision | null>;
}
```

Rules are **pure decision functions over a read-only store port**. They decide; the service
applies. Two things fall out of that:

- Every rule is unit-testable against an in-memory fake with no database.
- A rule cannot leave state half-written when a later rule in the pipeline fails.

Which rules run, and in what order, comes from `CORRELATION_RULES` in the environment. Removing
`dependency-merge` from that list is a supported way to see the un-merged output.

---

## 2. Trade-offs

### Host is excluded from the fingerprint

**Cost:** two genuinely independent failures that happen to produce the same message on the same
service will merge.

**Why anyway:** the alternative is worse and more common. Including host would split the
`payment-api` storm into four incidents — precisely the noise the system exists to remove. In
practice a service emitting an identical message twice _is_ usually one problem; a service
emitting it from four machines almost always is.

The host list is preserved on the incident and shown in the console, so nothing is lost — the
information moves from the grouping key to the display.

### Merging does not move alerts

When `payment-api` merges into `fraud-check`, the symptom incident keeps its own twelve alerts
and gains a `mergedIntoId` pointer. The alternative — reassigning every alert row — was
rejected for two reasons:

- A merge stays a single `UPDATE` no matter how many alerts are involved. Re-pointing N rows is
  O(N) work in a transaction, at exactly the moment a storm is generating load.
- The sub-structure survives. The console can show "fraud-check: 5 alerts, root cause" above
  "payment-api: 12 alerts, symptom", which is what an engineer needs to see. Flattening would
  destroy that.

The cost is that reads have to resolve one hop. Merge depth is capped at one level — when
merging X into Y, X's existing children are re-pointed at Y — so a read is never more than a
single resolution. An integration test asserts the graph stays flat.

### Only OPEN incidents are candidates

**Cost:** a problem that recurs after the window has lapsed opens a new incident rather than
reopening the old one.

**Why anyway:** this is what bounds per-alert work. If closed incidents were candidates, the
search space would grow with history and the system would get slower every day it ran. It is
also usually the right semantics — a recurrence hours later is a new event, not a continuation.

### Deterministic rules, no clustering or ML

I considered similarity-based grouping (edit distance, embeddings) and rejected it. An on-call
engineer must be able to answer "why are these two alerts together?" with a rule, not with a
similarity score. Every grouping here has a stored `CorrelationDecision` explaining it in one
sentence, and the same alerts always produce the same incidents.

That constraint is why the AI enrichment module sits strictly _outside_ the correlation path.

### The window is measured against event time

`alert.timestamp`, never `now()`. The sample data is dated 2026-07-09 and is replayed long
afterwards; comparing against wall-clock time would place every alert outside every window and
produce 50 incidents. Event time is also the only correct choice in production, where collector
lag and replays are routine — and it is what makes the out-of-order simulator run produce
identical results. There is a dedicated test for it.

### PostgreSQL rather than SQLite

Three things justify the container:

- **`CREATE UNIQUE INDEX ... ON "Incident"(fingerprint) WHERE status = 'OPEN'`.** A partial
  unique index makes "two workers, one fingerprint" safe at the database level. The loser takes
  a unique violation, the transaction retries, and the alert attaches to the winner's incident.
  No distributed lock, no single-writer bottleneck. An integration test runs three concurrent
  writers and asserts one incident.
- **`text[]` with a GIN index** for `dependency:*` tag containment.
- Real concurrent writes, which is the whole point of the first item.

### `npm test` clears the database

**Cost:** a reviewer who seeded, then ran the tests, has an empty console.

**Why anyway:** the integration and e2e suites test against real Postgres because the partial
unique index and the GIN index are part of what is under test — an in-memory substitute would
prove nothing. The suites truncate on the way out so the state is at least predictable, and the
README says to re-run `npm run seed`. A test-only database would be cleaner and is on the list
below.

---

## 3. Scale

The system is built for the shape of the problem at volume, not for fifty alerts.

**1. Per-alert work is flat.** Placement is a handful of index-backed lookups against open
incidents. `Incident_status_fingerprint_lastSeen_idx` serves the fingerprint lookup and
`Alert_tags_idx` (GIN) serves the dependency lookup. Neither degrades as the alert table grows.

**2. The read path never scans alerts.** `alertCount`, `hosts` and `severity` are denormalised
onto the incident row and maintained at write time, so listing incidents reads only incident
rows. Filtering, sorting and paging all happen in SQL — filtering after fetching would page
over rows that are then discarded.

**3. Concurrency is handled by the database.** The partial unique index means parallel workers
need no coordination. Ingest retries on a unique violation and converges.

**4. Ingest is idempotent.** `Alert.id` is the source's own id, so at-least-once delivery is
safe by construction. Replaying the entire dataset twice produces identical numbers — there is
a test, and `npm run simulate -- --duplicate 0.2` demonstrates it live.

**5. Workers are stateless.** All correlation state is in Postgres, so instances scale
horizontally with no sticky routing and no shared memory.

### What breaks first, and what I would do about it

**Row contention on a hot fingerprint.** A storm on one service serialises on that incident row,
and retries climb. The fix is a queue in front of ingest — Kafka or BullMQ — partitioned on
`hash(fingerprint)`, so the same fingerprint always lands on the same worker. Contention
disappears without locks and ordering per incident is preserved.

**Alert table growth.** Time-partitioning `Alert` by `timestamp` keeps indexes small and makes
retention a partition drop rather than a mass delete.

**Read load.** The read model is already separate from the write path; pointing it at a replica
is a connection-string change.

**Unbounded open incidents.** Nothing currently closes an incident that has gone quiet, so the
open set only grows. A sweeper closing incidents whose `lastSeen` is older than the window
would keep the candidate set proportional to _active_ problems.

---

## 4. What I would do next

In the order I would actually do it:

1. **Close stale incidents on a schedule.** The one real gap above: the open set grows without
   bound. A periodic sweeper, plus a test that a recurrence after the sweep opens a fresh
   incident.
2. **A dedicated test database.** Removes the "tests clear your data" caveat and lets the
   suites run in parallel again — they currently run with `maxWorkers: 1` because both
   database-backed suites truncate the same tables.
3. **Queue-backed ingest.** Kafka or BullMQ partitioned on `hash(fingerprint)`, as above. This
   is the change that takes the design from "correct under concurrency" to "fast under
   concurrency".
4. **Incident lifecycle.** Acknowledge, assign, resolve, and notes. The data model supports it;
   the exercise did not ask for it.
5. **Metrics.** Prometheus counters for alerts ingested, incidents opened, merges performed and
   retry rate. The retry-rate counter is the one that would tell me when item 3 became urgent.
6. **Learned rule suggestions.** Mine the `CorrelationDecision` log for pairs of incidents that
   an operator repeatedly merges by hand, and _propose_ a rule. Proposed, never applied — the
   deterministic guarantee is worth more than the automation.

---

## What I left out on purpose

These were considered and rejected. The reasoning matters more than the list.

**Grouping by `env:prod` or by time window alone.** Every alert in the sample carries
`env:prod`, so it would merge the entire dataset into one incident. "Everything in this window"
has the same problem in a milder form: it would fuse the postgres latency issue with the
unrelated kong rate-limit warning that happens to land at 09:23. A grouping that puts unrelated
failures together destroys trust in every other grouping the system produces.

**Fuzzy or ML-based similarity.** Covered above — explainability is the requirement, and a
similarity score is not an explanation.

**Multi-level merge chains.** Depth is capped at one. A chain A→B→C means every read walks an
unbounded number of hops, and the semantics get murky fast. One level covers the real case
(symptom → cause) and stays comprehensible.

**Playwright end-to-end tests.** The console is covered by component tests, and the API by
supertest against a real database. Browser automation would have cost more setup than the
additional signal was worth at this size.

**Authentication on the read endpoints.** Ingest is authenticated because it writes and because
that models how a real collector accepts agent traffic. The read side is deliberately open so a
reviewer can run the console with no credentials; in production it would sit behind the
organisation's SSO.

---

## Where AI fits — and where it does not

The correlation engine is 100% deterministic and never calls a model. That is a hard boundary,
not a default. An engineer has to be able to trust that the same alerts always produce the same
incidents; a model in that path removes the guarantee and replaces an auditable rule with an
unauditable judgement.

The optional `enrichment` module summarises an incident **that has already been correlated**. It
is off unless `ENRICHMENT_ENABLED=true` and an `ANTHROPIC_API_KEY` is present; without them the
endpoint returns 503 with an explanation and the console renders an explicit disabled state. It
is a genuinely optional layer, and removing the module entirely would leave the rest of the
system working exactly as before.
