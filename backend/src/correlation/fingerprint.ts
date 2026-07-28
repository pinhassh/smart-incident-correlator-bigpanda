import { createHash } from 'node:crypto';

/** Matches a UUID in any casing. Replaced before the generic hex rule. */
const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;

/**
 * Matches long hex runs: request ids, trace ids, object hashes, memory
 * addresses. The 8-character floor is deliberate -- shorter runs are almost
 * always ordinary words ("faced", "decade"), and collapsing those would merge
 * genuinely different messages.
 */
const HEX_PATTERN = /\b(?:0x)?[0-9a-f]{8,}\b/g;

/** Any run of digits: ports, counts, percentages, latencies, error codes. */
const DIGIT_PATTERN = /\d+/g;

/** The token every variable part collapses to. */
const PLACEHOLDER = '#';

/**
 * Reduces an alert message to its stable shape by stripping the parts that
 * change between otherwise identical events.
 *
 * This is the whole basis of deduplication. `502 Bad Gateway on /api/checkout`
 * fired eight times by the same flapping upstream must produce one fingerprint,
 * and `Query latency p95 > 2s` must not stop matching when the number moves to
 * `p99 > 3s` -- those are the same problem being re-reported, not new problems.
 *
 * Order matters: UUIDs are collapsed before the generic hex rule (a UUID's
 * dashes would otherwise split it into fragments too short to match), and hex
 * before digits (digits would eat a hex run's numeric characters and leave
 * letters stranded).
 *
 * @param message Raw message exactly as the source system sent it.
 * @returns Lowercased message with variable parts replaced by `#`.
 */
export function normalizeMessage(message: string): string {
  return message
    .toLowerCase()
    .replace(UUID_PATTERN, PLACEHOLDER)
    .replace(HEX_PATTERN, PLACEHOLDER)
    .replace(DIGIT_PATTERN, PLACEHOLDER)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Derives the grouping key for an alert.
 *
 * The key is `service` plus the normalized message -- and deliberately **not**
 * `host`. That single omission is what lets a storm hitting `payment-api`
 * across `pay-01` through `pay-04` collapse into one incident instead of four:
 * an engineer paged at 3am cares that the payment service is failing, not which
 * of its four machines reported it first. Including `host` would reinstate
 * exactly the noise this system exists to remove.
 *
 * `service` stays in the key because two services failing with a similar
 * message are two different problems, owned by two different teams.
 *
 * SHA-1 is used as a fast non-cryptographic digest; it is never a security
 * boundary here. Truncating to 16 hex characters (64 bits) keeps the value
 * readable in logs and the UI while leaving collision probability negligible at
 * any realistic incident volume.
 *
 * @param service Service the alert belongs to.
 * @param message Raw message; normalized internally.
 * @returns 16-character hex fingerprint.
 */
export function computeFingerprint(service: string, message: string): string {
  const normalized = normalizeMessage(message);
  return createHash('sha1').update(`${service}|${normalized}`).digest('hex').slice(0, 16);
}
