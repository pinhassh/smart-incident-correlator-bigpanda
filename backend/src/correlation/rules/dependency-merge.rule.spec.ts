import {
  anAlert,
  anIncident,
  FakeCorrelationStore,
  TEN_MINUTES_MS,
} from '../../../test/fake-correlation.store';
import { computeFingerprint } from '../fingerprint';
import { DependencyMergeRule } from './dependency-merge.rule';
import { RuleContext } from './rule.interface';

const PAYMENT_MESSAGE = 'Timeout calling downstream fraud-check service';
const FRAUD_MESSAGE = 'OutOfMemoryError in request handler';
const DEPENDENCY_TAG = 'dependency:fraud-check';

describe('DependencyMergeRule', () => {
  const rule = new DependencyMergeRule();
  let store: FakeCorrelationStore;
  let ctx: RuleContext;

  beforeEach(() => {
    store = new FakeCorrelationStore();
    ctx = { store, windowMs: TEN_MINUTES_MS, entityBurstThreshold: 3 };
  });

  /** Adds the payment-api symptom incident, whose alerts carry the dependency tag. */
  function addPaymentIncident(overrides = {}) {
    return store.add(
      anIncident({
        id: 'inc-payments',
        service: 'payment-api',
        fingerprint: computeFingerprint('payment-api', PAYMENT_MESSAGE),
        firstSeen: new Date('2026-07-09T09:40:00Z'),
        lastSeen: new Date('2026-07-09T09:40:50Z'),
        hosts: ['pay-01', 'pay-02', 'pay-03'],
        ...overrides,
      }),
      [DEPENDENCY_TAG],
    );
  }

  /** Adds the fraud-check root-cause incident. */
  function addFraudIncident(overrides = {}) {
    return store.add(
      anIncident({
        id: 'inc-fraud',
        service: 'fraud-check',
        fingerprint: computeFingerprint('fraud-check', FRAUD_MESSAGE),
        firstSeen: new Date('2026-07-09T09:41:00Z'),
        lastSeen: new Date('2026-07-09T09:41:00Z'),
        hosts: ['fraud-01'],
        ...overrides,
      }),
    );
  }

  describe('direction 2 - the cause arrives after its symptoms', () => {
    it('absorbs the waiting symptom incident', async () => {
      // This is the ordering in the sample data: payment-api starts timing out
      // at 09:40:00, a minute before fraud-check reports the OOM that caused it.
      // A one-directional rule would never fire here.
      addPaymentIncident();
      addFraudIncident();
      ctx.placement = { incidentId: 'inc-fraud', created: true };

      const decision = await rule.evaluate(
        anAlert({ service: 'fraud-check', message: FRAUD_MESSAGE, host: 'fraud-01' }),
        ctx,
      );

      expect(decision).toMatchObject({
        action: 'MERGE',
        sourceIncidentIds: ['inc-payments'],
        targetIncidentId: 'inc-fraud',
      });
      expect(decision?.details).toMatchObject({
        direction: 'cause-found-symptoms',
        matchedTag: DEPENDENCY_TAG,
        impactedServices: ['payment-api'],
      });
    });

    it('absorbs several waiting symptom incidents at once', async () => {
      addPaymentIncident();
      store.add(
        anIncident({
          id: 'inc-checkout',
          service: 'checkout-api',
          fingerprint: computeFingerprint('checkout-api', 'Downstream call failed'),
          firstSeen: new Date('2026-07-09T09:40:30Z'),
          lastSeen: new Date('2026-07-09T09:40:45Z'),
        }),
        [DEPENDENCY_TAG],
      );
      addFraudIncident();
      ctx.placement = { incidentId: 'inc-fraud', created: true };

      const decision = await rule.evaluate(
        anAlert({ service: 'fraud-check', message: FRAUD_MESSAGE }),
        ctx,
      );

      expect(decision?.action).toBe('MERGE');
      expect((decision as { sourceIncidentIds: string[] }).sourceIncidentIds.sort()).toEqual([
        'inc-checkout',
        'inc-payments',
      ]);
    });

    it('leaves a symptom alone when it is outside the window', async () => {
      addPaymentIncident({
        firstSeen: new Date('2026-07-09T09:00:00Z'),
        lastSeen: new Date('2026-07-09T09:05:00Z'),
      });
      addFraudIncident();
      ctx.placement = { incidentId: 'inc-fraud', created: true };

      const decision = await rule.evaluate(
        anAlert({ service: 'fraud-check', message: FRAUD_MESSAGE }),
        ctx,
      );

      // Without the time check, any incident on a popular downstream service
      // would swallow unrelated callers hours later.
      expect(decision).toBeNull();
    });

    it('does not re-merge a symptom that already points at this incident', async () => {
      addPaymentIncident({ mergedIntoId: 'inc-fraud' });
      addFraudIncident();
      ctx.placement = { incidentId: 'inc-fraud', created: false };

      const decision = await rule.evaluate(
        anAlert({ service: 'fraud-check', message: FRAUD_MESSAGE }),
        ctx,
      );

      expect(decision).toBeNull();
    });
  });

  describe('direction 1 - the symptom arrives after its cause', () => {
    it('merges this incident into the incident it depends on', async () => {
      addFraudIncident({
        firstSeen: new Date('2026-07-09T09:41:00Z'),
        lastSeen: new Date('2026-07-09T09:43:40Z'),
      });
      addPaymentIncident({
        firstSeen: new Date('2026-07-09T09:44:00Z'),
        lastSeen: new Date('2026-07-09T09:44:00Z'),
      });
      ctx.placement = { incidentId: 'inc-payments', created: true };

      const decision = await rule.evaluate(
        anAlert({
          service: 'payment-api',
          message: PAYMENT_MESSAGE,
          tags: ['env:prod', DEPENDENCY_TAG],
          timestamp: new Date('2026-07-09T09:44:00Z'),
        }),
        ctx,
      );

      expect(decision).toMatchObject({
        action: 'MERGE',
        sourceIncidentIds: ['inc-payments'],
        targetIncidentId: 'inc-fraud',
      });
      expect(decision?.details).toMatchObject({
        direction: 'symptom-found-cause',
        matchedTag: DEPENDENCY_TAG,
        dependencyService: 'fraud-check',
      });
    });

    it('does nothing when the depended-on service has no open incident', async () => {
      addPaymentIncident();
      ctx.placement = { incidentId: 'inc-payments', created: true };

      const decision = await rule.evaluate(
        anAlert({ service: 'payment-api', message: PAYMENT_MESSAGE, tags: [DEPENDENCY_TAG] }),
        ctx,
      );

      expect(decision).toBeNull();
    });

    it('is a no-op once this incident is already merged into that cause', async () => {
      // Every later payment alert re-enters the rule. Resolving to the root
      // first is what stops it from merging the same pair over and over.
      addFraudIncident();
      addPaymentIncident({ mergedIntoId: 'inc-fraud' });
      ctx.placement = { incidentId: 'inc-payments', created: false };

      const decision = await rule.evaluate(
        anAlert({ service: 'payment-api', message: PAYMENT_MESSAGE, tags: [DEPENDENCY_TAG] }),
        ctx,
      );

      expect(decision).toBeNull();
    });

    it("ignores a tag pointing at the alert's own service", async () => {
      addPaymentIncident();
      ctx.placement = { incidentId: 'inc-payments', created: true };

      const decision = await rule.evaluate(
        anAlert({
          service: 'payment-api',
          message: PAYMENT_MESSAGE,
          tags: ['dependency:payment-api'],
        }),
        ctx,
      );

      expect(decision).toBeNull();
    });
  });

  it('ignores tags that are not dependencies', async () => {
    addFraudIncident();
    addPaymentIncident();
    ctx.placement = { incidentId: 'inc-payments', created: true };

    const decision = await rule.evaluate(
      anAlert({
        service: 'payment-api',
        message: PAYMENT_MESSAGE,
        tags: ['env:prod', 'region:us-east-1'],
      }),
      ctx,
    );

    expect(decision).toBeNull();
  });

  it('declines when no placement has been made', async () => {
    const decision = await rule.evaluate(anAlert({ tags: [DEPENDENCY_TAG] }), ctx);
    expect(decision).toBeNull();
  });
});
