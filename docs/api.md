# API

Base path `/api/v1`. Interactive docs at <http://localhost:3000/api/docs>, machine-readable at
`/api/docs.json`.

`/health` sits **outside** the version prefix so uptime checks do not need to track the API
version.

| Method | Path                      | Auth   | Purpose                                      |
| ------ | ------------------------- | ------ | -------------------------------------------- |
| POST   | `/alerts`                 | bearer | Ingest one alert                             |
| POST   | `/alerts/bulk`            | bearer | Ingest a batch                               |
| GET    | `/incidents`              | —      | List root incidents                          |
| GET    | `/incidents/:id`          | —      | One incident with alerts and merged children |
| GET    | `/incidents/:id/evidence` | —      | The correlation decision trail               |
| POST   | `/incidents/:id/enrich`   | —      | Optional AI analysis (503 when disabled)     |
| GET    | `/stats`                  | —      | Headline numbers                             |
| POST   | `/admin/reset`            | —      | Delete everything, for repeat demos          |
| GET    | `/health`                 | —      | Liveness + database readiness                |

Ingest is authenticated because it is the only side that writes, and because that models how a
real collector accepts agent traffic. The token is `INGEST_TOKEN` and is compared in constant
time. Read endpoints are deliberately open so the console runs with no credentials; in
production they would sit behind the organisation's SSO.

---

## Ingest

### `POST /alerts`

```bash
curl -X POST localhost:3000/api/v1/alerts \
  -H 'authorization: Bearer local-dev-token' \
  -H 'content-type: application/json' \
  -d '{
    "id": "evt-0002",
    "timestamp": "2026-07-09T09:05:00Z",
    "host": "web-03",
    "service": "nginx",
    "severity": "critical",
    "message": "502 Bad Gateway on /api/checkout",
    "tags": ["env:prod", "region:us-east-1"]
  }'
```

```json
{
  "alertId": "evt-0002",
  "incidentId": "9f1c…",
  "rootIncidentId": "9f1c…",
  "fingerprint": "a4d2f8b1c0e37596",
  "duplicate": false,
  "decisions": [
    {
      "rule": "fingerprint-window",
      "action": "CREATED",
      "reason": "No open incident for fingerprint a4d2f8b1c0e37596; opened a new one.",
      "details": {
        "fingerprint": "a4d2f8b1c0e37596",
        "normalizedMessage": "# bad gateway on /api/checkout"
      }
    }
  ]
}
```

`severity` accepts `info`, `warning`/`warn`, and `critical`/`crit`/`error`/`fatal`. An
unrecognised value is a **400** — silently downgrading an unknown level to INFO would bury a
critical alert.

**Redelivering an alert is a no-op.** The response reports `duplicate: true` and nothing is
counted twice; `alert.id` is the source's own id and is the primary key.

`rootIncidentId` differs from `incidentId` when the alert's incident has been merged into a
root cause.

### `POST /alerts/bulk`

```bash
curl -X POST localhost:3000/api/v1/alerts/bulk \
  -H 'authorization: Bearer local-dev-token' \
  -H 'content-type: application/json' \
  -d "{\"alerts\": $(cat data/sample_alerts.json)}"
```

```json
{ "received": 50, "duplicates": 0, "incidentsTouched": 19, "outcomes": [ … ] }
```

Up to 1000 alerts, correlated in order. Each commits in its own transaction, so one malformed
event cannot roll back the ones already accepted.

---

## Read

### `GET /incidents`

Returns **root incidents only**. A symptom merged into its root cause still exists and keeps
its own alerts, but is rolled up rather than listed beside its cause — listing both would
reinstate the duplication the merge removed.

| Parameter         | Notes                                                                       |
| ----------------- | --------------------------------------------------------------------------- |
| `severity`        | `INFO` / `WARNING` / `CRITICAL`. Repeat it, or pass a comma-separated list. |
| `status`          | `OPEN` / `CLOSED`                                                           |
| `service`, `host` | Exact match; `host` matches any host the incident has seen                  |
| `q`               | Case-insensitive substring on title and service                             |
| `from`, `to`      | ISO timestamps; matches incidents overlapping the range                     |
| `sortBy`          | `lastSeen` (default), `firstSeen`, `alertCount`, `severity`                 |
| `sortDir`         | `desc` (default) / `asc`                                                    |
| `limit`, `offset` | Default 100, max 500                                                        |

Every filter is applied in SQL. Filtering after fetching would page over rows that are then
discarded and make the page size meaningless.

```bash
curl -s 'localhost:3000/api/v1/incidents?service=fraud-check'
```

```json
{
  "total": 1,
  "incidents": [
    {
      "id": "3e7e…",
      "title": "OutOfMemoryError in request handler",
      "service": "fraud-check",
      "severity": "CRITICAL",
      "alertCount": 17,
      "directAlertCount": 5,
      "hosts": ["fraud-01", "pay-01", "pay-02", "pay-03", "pay-04"],
      "impactedServices": ["payment-api"],
      "mergedIncidentCount": 1,
      "isRootCause": true,
      "triggeredByRule": "fingerprint-window",
      "correlationReason": "payment-api is reporting failures tagged \"dependency:fraud-check\" at the same time, so this incident is their root cause."
    }
  ]
}
```

`alertCount` is the roll-up (5 direct + 12 from the merged symptom); `directAlertCount` is what
this incident holds itself.

### `GET /incidents/:id`

Adds `alerts` and `mergedChildren` (each with their own alerts), plus any stored AI analysis.

### `GET /incidents/:id/evidence`

The decision chain for this incident **and everything merged into it**.

```json
[
  {
    "rule": "fingerprint-window",
    "action": "CREATED",
    "alertId": "evt-0021",
    "reason": "No open incident for fingerprint …; opened a new one.",
    "details": {
      "fingerprint": "…",
      "normalizedMessage": "timeout calling downstream fraud-check service"
    }
  },
  {
    "rule": "dependency-merge",
    "action": "MERGED",
    "alertId": "evt-0024",
    "reason": "payment-api is reporting failures tagged \"dependency:fraud-check\" at the same time, so this incident is their root cause.",
    "details": {
      "direction": "cause-found-symptoms",
      "matchedTag": "dependency:fraud-check",
      "impactedServices": ["payment-api"],
      "windowSeconds": 600
    }
  }
]
```

### `GET /stats`

```json
{
  "totalAlerts": 50,
  "totalIncidents": 19,
  "reductionRate": 0.62,
  "bySeverity": { "INFO": 7, "WARNING": 10, "CRITICAL": 2 },
  "openIncidents": 19,
  "mergedIncidents": 1,
  "correlationWindowSeconds": 600,
  "activeRules": ["fingerprint-window", "dependency-merge", "entity-burst"],
  "aiEnrichmentEnabled": false
}
```

---

## Optional AI

### `POST /incidents/:id/enrich`

Off by default. Without `ENRICHMENT_ENABLED=true` and an `ANTHROPIC_API_KEY`:

```json
{
  "statusCode": 503,
  "error": "Service Unavailable",
  "message": "AI enrichment is disabled. Set ENRICHMENT_ENABLED=true and provide ANTHROPIC_API_KEY to turn it on. Correlation is deterministic and does not require it.",
  "requestId": "147f8d55-…"
}
```

The endpoint exists unconditionally and says why it cannot serve, rather than 404-ing as though
the incident were missing. When enabled, the result is stored on the incident and repeat calls
return it without contacting the model unless `{"force": true}` is sent.

**Correlation never calls a model.** See [DESIGN.md](../DESIGN.md#where-ai-fits--and-where-it-does-not).

---

## Errors

Every failure returns the same envelope:

```json
{
  "statusCode": 404,
  "error": "Not Found",
  "message": "Incident abc not found.",
  "requestId": "3f9a…",
  "path": "/api/v1/incidents/abc",
  "timestamp": "2026-07-28T14:03:31.579Z"
}
```

`message` is an array when validation fails, so a form can highlight each offending field.
`requestId` matches the `x-request-id` response header and every log line the request produced
— paste it into the logs and you have the whole story. Stack traces are never returned.

| Status | When                                                          |
| ------ | ------------------------------------------------------------- |
| 400    | Malformed body, unknown field, unusable severity or timestamp |
| 401    | Missing or invalid ingest token                               |
| 404    | No such incident                                              |
| 409    | Unique constraint violation                                   |
| 503    | Enrichment disabled, rate limited, or upstream unreachable    |
