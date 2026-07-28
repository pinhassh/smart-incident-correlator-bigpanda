# Alert Noise Reducer

Takes a stream of raw monitoring alerts and reduces it to the small set of **incidents** worth
paging someone about — once per underlying problem, not once per symptom.

On the provided dataset:

```
50 alerts  →  19 incidents        62% fewer pages to triage
```

The interesting part is not the number. It is that `payment-api` never appears in that list of
19: twelve timeout alerts across four machines are folded into the `fraud-check`
OutOfMemoryError that caused them, and the console shows you why.

---

## Quick start

```bash
docker compose up -d     # PostgreSQL 16 on localhost:5432
npm install              # both workspaces
npm run dev              # API on :3000, console on :5173
```

Then open <http://localhost:5173>. **The 50 sample alerts are already there** — no seeding step,
no API keys, no accounts, nothing to configure.

`npm run dev` does the setup itself: it creates `.env` from `.env.example` if you have none
(the defaults match `docker-compose.yml`), applies migrations, generates the Prisma client, and
loads `data/sample_alerts.json` on boot whenever the database is empty. Run it against a fresh
clone and an empty volume and you get a populated console.

To reload the data by hand at any point — after `npm test`, say, which clears the database:

```bash
npm run seed             # idempotent; running it twice changes nothing
```

| Where                            | What                                    |
| -------------------------------- | --------------------------------------- |
| <http://localhost:5173>          | The incident console                    |
| <http://localhost:3000/api/docs> | Swagger, every endpoint                 |
| <http://localhost:3000/health>   | Readiness probe, including the database |

### Check the result yourself

```bash
curl -s localhost:3000/api/v1/stats
# {"totalAlerts":50,"totalIncidents":19,"reductionRate":0.62,...}

# payment-api is not a top-level incident — it was merged into its root cause
curl -s 'localhost:3000/api/v1/incidents?limit=500' \
  | grep -o '"service":"payment-api"' | wc -l                   # 0

# it appears only as the blast radius of the incident that swallowed it
curl -s 'localhost:3000/api/v1/incidents?service=fraud-check' \
  | grep -o '"impactedServices":\["payment-api"\]'              # 1
```

### Replay it as a live stream

`sample_alerts.json` is a recording of an event stream. The simulator turns it back into one,
pushing alerts over HTTP at a realistic cadence:

```bash
npm run simulate                                          # replay in order
npm run simulate -- --shuffle --duplicate 0.2 --chunk 5   # out of order, 20% redelivered
```

Both produce **the same 19 incidents**. Ingestion is keyed on the source's own alert id and
correlation is measured in event time, so neither reordering nor redelivery changes the answer.

---

## Scope note — please read this first

The core of this exercise is roughly three hours of work: group the alerts, expose them, show
them. That core is here and is the part worth reviewing closely.

I spent longer than that, and the extra time went into a specific list. Each item is here
because I would have been asked about it in review, not to pad the diff:

| Beyond the core                                         | Why it earned its place                                                                                                                                                                         |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL + Prisma rather than SQLite or memory        | The concurrency-safety argument is only demonstrable with a real database. A partial unique index is the entire answer to "what happens with two workers?"                                      |
| Collector endpoints + stream simulator                  | This is an _event pipeline_ problem. Reading a JSON file models the data but not the system; pushing it over HTTP with duplicates and reordering exercises the properties that actually matter. |
| Correlation evidence and audit trail                    | Grouping that cannot be explained will not be trusted. Every decision is a stored row, and the console shows the chain.                                                                         |
| Structured logging with request ids and source location | Hours of debugging saved per incident, in exchange for about forty lines.                                                                                                                       |
| 199 tests                                               | The engine has non-obvious edge cases — out-of-order delivery, window expiry, merge depth, concurrent writers. I would not claim it works without them.                                         |
| Optional AI enrichment                                  | Explicitly outside the correlation path, off by default, and the whole app runs without it. It demonstrates where an LLM does and does not belong in this system.                               |

What I deliberately did **not** build is in [DESIGN.md](DESIGN.md#what-i-left-out-on-purpose) —
the omissions are as considered as the additions.

---

## How the correlation works

Three rules run in order. Adding a fourth means adding one file and one name to
`CORRELATION_RULES`.

**1. `fingerprint-window`** — places every alert.

```
fingerprint = sha1(service + '|' + normalize(message)).slice(0, 16)
normalize   = lowercase, then collapse UUIDs, long hex runs and digits to '#'
```

An alert joins the open incident sharing its fingerprint when the two are close enough in
event time. Two choices carry most of the reduction:

- **`host` is not in the key.** That is what turns a storm across `pay-01`–`pay-04` into one
  incident instead of four. An engineer paged at 3am cares that payments are failing, not
  which of four machines said so first.
- **The window rolls from the incident's activity span, not its start.** The redis alerts
  arrive at 10:10, 10:15, 10:20 and 10:25 — each gap is 300s against a 600s window, but the
  total span is 900s. Anchoring to `firstSeen` would split them.

**2. `dependency-merge`** — folds symptoms into their root cause, checking **both directions on
every alert**. A stream gives no ordering guarantee about which side of an outage reports
first, and in this dataset the symptom leads: `payment-api` starts timing out at 09:40:00, a
full minute before `fraud-check` reports the OOM at 09:41:00. A one-directional rule would
never fire here.

**3. `entity-burst`** — one host reporting several _different_ failures at once means the host
is the incident. **It does not fire on this dataset**, because no host in it produces more than
one distinct problem. It is in the pipeline because the model would be incomplete without an
entity dimension, and it is proven by unit tests on synthetic data — including one that reads
the real sample file and asserts no host reaches the threshold. The 50 → 19 number owes it
nothing.

Full reasoning, including the rules I chose _not_ to write:
[docs/correlation.md](docs/correlation.md).

---

## Layout

```
backend/     NestJS 11 collector API + correlation engine
  prisma/    schema, migrations (one index is hand-written SQL — see docs/architecture.md)
  scripts/   seed.ts, simulator.ts
  src/
    correlation/   the engine: fingerprint, severity, window, the three rules
    alerts/        ingest endpoints (bearer token)
    incidents/     read model, roll-up, evidence, stats
    enrichment/    optional AI layer, off by default
    common/        logging, global exception filter
frontend/    React 19 + Vite incident console
data/        sample_alerts.json — the provided stream
docs/        architecture, correlation, api, testing-and-observability
```

---

## Scripts

| Command                                  | What it does                                                 |
| ---------------------------------------- | ------------------------------------------------------------ |
| `npm run dev`                            | Everything: env, migrations, client, then API and console    |
| `npm run setup`                          | The same preparation, without starting the servers           |
| `npm test`                               | Every suite — unit, integration, e2e, component              |
| `npm run simulate`                       | Replay the sample over HTTP (`-- --shuffle --duplicate 0.2`) |
| `npm run seed`                           | Load `data/sample_alerts.json`. Safe to run twice.           |
| `npm run build` / `lint` / `format`      | Build, lint, format                                          |
| `npm run db:up` / `db:down` / `db:reset` | PostgreSQL container                                         |

> `npm test` runs against the local database and clears it. Restart `npm run dev`, or run
> `npm run seed`, to get the sample data back.

---

## Documentation

| Document                                                               | Contents                                                |
| ---------------------------------------------------------------------- | ------------------------------------------------------- |
| [DESIGN.md](DESIGN.md)                                                 | Approach, trade-offs, scalability, what I would do next |
| [docs/architecture.md](docs/architecture.md)                           | Components, data model, the two indexes that matter     |
| [docs/correlation.md](docs/correlation.md)                             | The engine in detail, and the rules I rejected          |
| [docs/api.md](docs/api.md)                                             | Every endpoint with examples                            |
| [docs/testing-and-observability.md](docs/testing-and-observability.md) | Test strategy, logging, debugging                       |
| [CLAUDE.md](CLAUDE.md)                                                 | Notes for AI assistants working in this repo            |

---

## Requirements

| Tool    | Version | Notes                            |
| ------- | ------- | -------------------------------- |
| Node.js | >= 20   | Required by NestJS 11            |
| npm     | >= 10   | Workspaces link the two apps     |
| Docker  | any     | Runs PostgreSQL 16; nothing else |
