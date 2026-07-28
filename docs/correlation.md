# The correlation engine

Everything here lives in `backend/src/correlation/`.

## The pipeline

```ts
interface CorrelationRule {
  readonly name: string;
  evaluate(alert: NormalizedAlert, ctx: RuleContext): Promise<RuleDecision | null>;
}
```

Rules run in the order given by `CORRELATION_RULES` and may decline by returning `null`. They
are **pure decision functions over a read-only store port** (`CorrelationStore`): they decide,
`CorrelationService` applies. That split buys two things — every rule is unit-testable against
an in-memory fake with no database, and a rule cannot leave state half-written when a later
rule fails.

Adding a strategy is one file plus one name in the environment variable.

Every ingest runs inside a single transaction: placement, the alert row and every decision
commit together, so a crash mid-pipeline can never leave an incident whose counters disagree
with its alerts.

---

## Rule 1 — `fingerprint-window`

The placement rule. Every alert goes through it.

### The fingerprint

```
normalize(message) = lowercase
                   → UUIDs      → '#'
                   → hex runs ≥8 → '#'
                   → digit runs → '#'
                   → collapse whitespace, trim

fingerprint = sha1(service + '|' + normalize(message)).slice(0, 16)
```

Order matters: UUIDs are collapsed before the generic hex rule (a UUID's dashes would otherwise
split it into fragments too short to match), and hex before digits (digits would eat a hex run's
numeric characters and strand the letters).

The 8-character floor on hex is deliberate. Shorter runs are almost always ordinary words —
`faced`, `decade` — and collapsing those would merge genuinely different messages. There is a
test for exactly that.

```
"502 Bad Gateway on /api/checkout"        → "# bad gateway on /api/checkout"
"Query latency p95 > 2s on orders table"  → "query latency p# > #s on orders table"
"Memory usage above 85% threshold"        → "memory usage above #% threshold"
```

The second example shows why normalisation matters beyond deduplication: the same problem
re-reported as `p99 > 4s` still matches.

### Why `host` is excluded

This is the single choice that produces most of the reduction. `payment-api` fails on `pay-01`
through `pay-04`; without host in the key that is one incident, with it that is four. An
engineer paged at 3am cares that payments are failing, not which of four machines said so
first.

`service` stays in the key because two services failing with a similar message are two problems
owned by two teams.

The host list is preserved on the incident and displayed, so the information is not lost — it
moves from the grouping key to the presentation.

### Why the window rolls

An alert joins the open incident sharing its fingerprint when the gap between the alert's event
time and the incident's **activity span** is within the window.

Anchoring to `firstSeen` would cap every incident at ten minutes and slice long-running
problems. Anchoring to the span means an incident stays open as long as alerts keep arriving:
the redis alerts at 10:10, 10:15, 10:20 and 10:25 are each 300s apart against a 600s window,
and stay one incident across a 900s span.

Measuring to the whole span (rather than forwards from `lastSeen` only) is also what makes
ingestion order-independent. An alert timestamped 09:40:25 can arrive after one timestamped
09:41:00; comparing only forwards would push that late arrival outside the window and split one
incident in two.

### Event time, never wall-clock time

The window is measured against `alert.timestamp`. This is the most dangerous mistake available
in this codebase: the sample data is dated 2026-07-09 and is replayed long afterwards, so
comparing against `now()` would place every alert outside every window and yield 50 incidents
instead of 19. It is also the only correct choice in production, where collector lag and
replays are routine. A test asserts it explicitly.

### When the window has lapsed

Same fingerprint, but far enough away in time to be a separate occurrence: the stale incident is
**closed in the same transaction** and a new one is opened. Leaving it OPEN would make the
partial unique index reject the incident being created — and an incident nothing has reported
in over a window is over.

---

## Rule 2 — `dependency-merge`

The rule that turns deduplication into root-cause analysis.

Deduplication alone still leaves an engineer with two pages — "payment-api is timing out" and
"fraud-check is out of memory" — and it is on them to notice these are one outage. Alerts carry
`dependency:<service>` tags, so the system can notice instead: the incident for the service
being _called_ is the cause, and the incidents for its _callers_ are symptoms.

### Both directions, on every alert

A stream gives no ordering guarantee about which side of an outage reports first. So:

1. **Symptom arrives** — the alert carries `dependency:X`. Look for an open incident on service
   `X`; if one exists and overlaps in time, this alert's incident is a symptom of it.
2. **Cause arrives** — the alert's own service is `X`. Look for open incidents whose alerts are
   tagged `dependency:X`; every one that overlaps in time is a symptom of this incident.

**Direction 2 is what fires on this dataset.** `payment-api` starts timing out at 09:40:00, a
full minute before `fraud-check` reports the OutOfMemoryError at 09:41:00. A one-directional
rule that only asked "does this alert's dependency already have an incident?" would find nothing
for every payment alert, and nothing would ever merge.

Direction 2 can also claim several waiting symptom incidents at once, which is why a merge
decision carries a list of sources rather than one.

### Time overlap is still required

Without it, any incident on a popular downstream service would swallow unrelated callers hours
later purely because a dependency tag matched.

### Merging never moves alerts

The symptom incident keeps its own alerts and gains a `mergedIntoId` pointer. A merge is O(1)
regardless of how many alerts the symptom holds, and the structure survives for the UI to show
cause above symptom.

Both directions resolve to the **root** before acting. Every later `payment-api` alert re-enters
the rule; resolving first is what stops it merging the same pair over and over.

---

## Rule 3 — `entity-burst`

When one machine reports several _different_ failures at once, the machine is the incident.

Distinctness is the trigger, not volume. Two hundred repeats of one message from one host is
already a single incident by fingerprint, and says nothing about the host — it is one broken
thing being loud. Three _different_ failures on the same host in the same window is a different
claim.

### It does not fire on the sample data

No host in `sample_alerts.json` produces more than one distinct problem message: `web-03` only
reports 502s, `db-01` only query latency, `fraud-01` only OutOfMemoryError, `cache-02` only
memory pressure. The highest distinct-failure count on any host is **1**, against a threshold
of 3.

This is asserted, not just documented. `entity-burst.rule.spec.ts` reads the real sample file,
computes distinct fingerprints per host, and asserts the maximum is 1. The rule's behaviour is
proven separately on synthetic data, and an integration test verifies it actually creates a
host-level incident when it does fire.

Reporting it as a contributor to the 50 → 19 reduction would be a fabrication. The number comes
entirely from rules 1 and 2.

---

## Concurrency

The partial unique index means two workers racing on the same fingerprint cannot both create an
incident. The loser takes a `P2002` unique violation — which aborts the transaction in Postgres,
so it cannot be caught and patched up in place. The fix is to run again: `CorrelationService`
retries up to three times, and on the retry the winner's incident is visible and the alert
attaches to it.

That is what makes the collector horizontally scalable without a distributed lock. An
integration test fires three concurrent ingests of the same fingerprint and asserts one incident
with three alerts.

---

## The audit trail

Every decision is a `CorrelationDecision` row: which rule, which action (`CREATED` / `ATTACHED`
/ `MERGED`), a human-readable reason, and machine-readable `details` — fingerprint, normalised
message, gap in seconds, matched tag, detection direction.

`GET /incidents/:id/evidence` returns the chain for an incident **and for everything merged into
it**, because a merged child's decisions explain why it exists at all. The console renders it in
the Correlation Evidence tab.

This is not a summary written after the fact. Each row was written by the engine at the moment
it decided, so what is displayed is what actually happened rather than a plausible
reconstruction.

---

## Rules I chose not to write

**Group by `env:prod`.** Every alert in the sample carries it. This would merge the entire
dataset into one incident.

**Group by time window alone.** Milder version of the same failure: it would fuse the postgres
latency issue with the unrelated kong rate-limit warning that lands at 09:23. A grouping that
puts unrelated failures together destroys trust in every other grouping the system produces.

**Fuzzy or embedding-based message similarity.** An on-call engineer must be able to answer "why
are these two alerts together?" with a rule, not a similarity score. Explainability is the
requirement.

**Multi-level merge chains.** Depth is capped at one. A chain A→B→C makes every read walk an
unbounded number of hops and the semantics get murky. One level covers symptom → cause and
stays comprehensible.
