# CLAUDE.md

Notes for AI assistants working in this repository. Short and factual on purpose.

## What this is

A take-home exercise: reduce ~50 raw monitoring alerts into 19 incidents. Read
[README.md](README.md) first, then [DESIGN.md](DESIGN.md) for the reasoning.

## Ground rules

- **The correlation engine must stay deterministic.** No model call ever enters the grouping
  path. The `enrichment/` module summarises incidents that have _already_ been correlated, and
  is off by default. This boundary is the design, not an implementation detail.
- **The correlation window is measured against `alert.timestamp`, never `now()`.** The sample
  data is dated 2026-07-09 and is replayed long afterwards. Comparing against wall-clock time
  yields 50 incidents instead of 19. This is the easiest mistake to make here.
- **`host` is deliberately excluded from the fingerprint.** Adding it looks like a bug fix and
  silently breaks the multi-host storm case.
- **Repo content is English.** Code, comments, docs, commit messages.

## Getting it running

```bash
docker compose up -d && npm install && npm run dev
```

`npm run dev` has a `predev` hook that creates `.env` from `.env.example` if missing, applies
migrations and generates the Prisma client; `AUTO_SEED` then loads `data/sample_alerts.json` on
boot whenever the database is empty. A fresh clone against an empty volume comes up populated.

`npm test` clears the local database — restart `npm run dev` or run `npm run seed` to refill.

## Things that will trip you up

|                                                               |                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Prisma CLI runs from the repo root**                        | `--schema backend/prisma/schema.prisma`, so the single root `.env` is loaded. Running it with cwd=`backend` fails to find `DATABASE_URL`.                                                                                                                                                                                                                                       |
| **The generated client is imported by relative path**         | `../../prisma/generated/client`. A tsconfig path alias will not work — `nest build` uses plain `tsc` and does not rewrite aliases at runtime.                                                                                                                                                                                                                                   |
| **`backend/scripts/` is excluded from `tsconfig.build.json`** | Those files import from `src/`; including them widens the computed `rootDir` and emits `dist/src/main.js` instead of `dist/main.js`.                                                                                                                                                                                                                                            |
| **Do not use `tsx` for anything that boots Nest**             | It compiles with esbuild, which does not emit `emitDecoratorMetadata`, so DI resolves constructor params to `undefined`. Use `ts-node`.                                                                                                                                                                                                                                         |
| **Jest runs with `maxWorkers: 1`**                            | The integration and e2e suites truncate the same tables. In parallel they delete each other's data and fail only when run together.                                                                                                                                                                                                                                             |
| **Prisma is pinned to 6.x**                                   | `url` inside `datasource` is correct here. A current Prisma VS Code extension (v31+) lints against Prisma 7 and flags it as unsupported — that warning does not apply to the installed toolchain, and `prisma validate` passes. Upgrading to 7 needs `prisma.config.ts` plus a driver adapter, and would require re-validating the P2002 concurrency test through that adapter. |
| **One index is hand-written SQL**                             | The partial unique index on open incidents. Prisma cannot express a `WHERE` clause. The GIN index on `Alert.tags` **is** expressible (`@@index([tags(ops: ArrayOps)], type: Gin)`) — writing it as raw SQL instead causes permanent migration drift.                                                                                                                            |

## Layout

```
backend/src/correlation/   the engine — fingerprint, severity, time-window, three rules
backend/src/alerts/        ingest (bearer token)
backend/src/incidents/     read model, roll-up, evidence, stats
backend/src/enrichment/    optional AI layer, off by default
backend/src/common/        pino logging, global exception filter
frontend/src/              React console
docs/                      architecture, correlation, api, testing-and-observability
```

## Conventions

- Conventional Commits; a feature branch per layer, merged with `--no-ff`.
- TSDoc on public exports. Comments explain **why**, never what the next line does.
- Tests assert behaviour, not implementation. If a claim appears in the docs, prefer a test that
  enforces it — `entity-burst` not firing on the sample data is asserted by a test that reads
  the real sample file.

## On AI assistance

This project was built with Claude Code, which the exercise explicitly permits. The design
decisions, the trade-offs recorded in DESIGN.md, and the review of the correlation engine are
mine; the assistant accelerated implementation and test writing. Two conclusions in this repo
came from disagreeing with an initial plan and verifying against the actual tools — the GIN
index needing no raw SQL, and `tsx` breaking Nest's DI — and both are documented above.
