# Alert Noise Reducer

Takes a stream of raw monitoring alerts and reduces them into a much smaller set of
**incidents**, so an on-call engineer is paged once per underlying problem instead of
once per symptom.

> **Status: scaffold.** The monorepo, tooling, database container and both app shells are in
> place. The correlation engine, persistence layer, API and console are added in the steps that
> follow. This README is expanded into the full write-up (design rationale, correlation logic,
> trade-offs) once the system is complete.

## Prerequisites

| Tool           | Version | Notes                                       |
| -------------- | ------- | ------------------------------------------- |
| Node.js        | >= 20   | Required by NestJS 11                       |
| npm            | >= 10   | Workspaces are used to link the two apps    |
| Docker Desktop | any     | Runs PostgreSQL 16; nothing else is needed  |

## Running locally

```bash
docker compose up -d          # PostgreSQL 16 on localhost:5432
npm install                   # installs both workspaces
npm run dev                   # API on :3000, console on :5173
```

Copy `.env.example` to `.env` first — it documents every setting, and the defaults line up
with `docker-compose.yml` out of the box.

```bash
cp .env.example .env          # macOS / Linux
Copy-Item .env.example .env   # Windows PowerShell
```

## Layout

```
backend/    NestJS collector API + correlation engine
frontend/   React + Vite incident console
data/       sample_alerts.json — the provided alert stream
docs/       focused design notes (architecture, correlation, API, testing)
```

## Scripts

| Command                | What it does                                          |
| ---------------------- | ----------------------------------------------------- |
| `npm run dev`          | Runs the API and the console together                 |
| `npm run build`        | Builds both workspaces                                |
| `npm test`             | Runs every test suite (backend + frontend)            |
| `npm run lint`         | ESLint across the repo                                |
| `npm run format`       | Prettier write                                        |
| `npm run db:up` / `db:down` | Starts / stops the PostgreSQL container          |
| `npm run db:reset`     | Drops the volume and starts a clean database          |
