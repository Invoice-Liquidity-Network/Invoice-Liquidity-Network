import { Keypair } from '@stellar/stellar-sdk';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import {
  BLOCK_DURATION_MS,
  MAX_DISTINCT_PAYERS_PER_WINDOW,
  PAYER_DIVERSITY_WINDOW_MS,
  createAbuseState,
  createOracleApp,
  pruneExpiredAbuseState,
  trackAbuse,
  type CreateOracleAppResult,
} from './index';
import { healthyHistory, makeReputation } from './testFixtures';

const DISTINCT_PAYERS = Array.from({ length: MAX_DISTINCT_PAYERS_PER_WINDOW + 5 }, () =>
  Keypair.random().publicKey()
);

describe('payer-diversity abuse window lifecycle (#1685)', () => {
  it('allows distinct payers up to threshold and resets cleanly when the fixed window expires', () => {
    const state = createAbuseState();
    let now = 1_700_000_000_000;

    for (let i = 0; i < MAX_DISTINCT_PAYERS_PER_WINDOW; i += 1) {
      now += 500;
      expect(trackAbuse(state, '198.51.100.10', DISTINCT_PAYERS[i], { now })).toEqual({
        blocked: false,
      });
    }

    expect(state.trackers.get('198.51.100.10')?.distinctPayers.size).toBe(
      MAX_DISTINCT_PAYERS_PER_WINDOW
    );

    // Advance past the 1-minute diversity window without sleeping.
    now = 1_700_000_000_000 + 500 + PAYER_DIVERSITY_WINDOW_MS;
    const nextWindowResult = trackAbuse(
      state,
      '198.51.100.10',
      DISTINCT_PAYERS[MAX_DISTINCT_PAYERS_PER_WINDOW],
      { now }
    );

    expect(nextWindowResult).toEqual({ blocked: false });
    expect(state.trackers.get('198.51.100.10')?.distinctPayers.size).toBe(1);
  });

  it('blocks on crossing threshold, enforces active block until expiry, then recovers into a clean window', () => {
    const state = createAbuseState();
    let now = 1_700_000_000_000;

    for (let i = 0; i < MAX_DISTINCT_PAYERS_PER_WINDOW; i += 1) {
      now += 500;
      expect(trackAbuse(state, '198.51.100.20', DISTINCT_PAYERS[i], { now }).blocked).toBe(false);
    }

    // 51st distinct payer in the same window triggers the temporary 5-minute block.
    now += 500;
    const blockTriggeredAt = now;
    const crossed = trackAbuse(
      state,
      '198.51.100.20',
      DISTINCT_PAYERS[MAX_DISTINCT_PAYERS_PER_WINDOW],
      { now }
    );
    expect(crossed).toEqual({
      blocked: true,
      reason: 'Excessive distinct payer addresses probed',
    });

    // Even after the 1-minute diversity window elapses, the 5-minute block remains enforced.
    now = blockTriggeredAt + PAYER_DIVERSITY_WINDOW_MS + 1_000;
    expect(trackAbuse(state, '198.51.100.20', DISTINCT_PAYERS[0], { now })).toEqual({
      blocked: true,
      reason: 'IP temporarily blocked due to abuse pattern',
    });

    // 1 ms before block expiry is still blocked.
    now = blockTriggeredAt + BLOCK_DURATION_MS - 1;
    expect(trackAbuse(state, '198.51.100.20', DISTINCT_PAYERS[0], { now })).toEqual({
      blocked: true,
      reason: 'IP temporarily blocked due to abuse pattern',
    });

    // At block expiry, the retained distinctPayers set is cleared and normal traffic succeeds.
    now = blockTriggeredAt + BLOCK_DURATION_MS;
    const recovered = trackAbuse(
      state,
      '198.51.100.20',
      DISTINCT_PAYERS[MAX_DISTINCT_PAYERS_PER_WINDOW + 1],
      { now }
    );
    expect(recovered).toEqual({ blocked: false });
    expect(state.blockedUntil.has('198.51.100.20')).toBe(false);
    expect(state.trackers.get('198.51.100.20')?.distinctPayers.size).toBe(1);
  });

  it('keeps payer tracking isolated per IP and prunes expired idle tracker state safely', () => {
    const state = createAbuseState();
    let now = 1_700_000_000_000;

    // Seed an ephemeral IP that goes idle.
    expect(trackAbuse(state, '198.51.100.1', DISTINCT_PAYERS[0], { now }).blocked).toBe(false);

    // Drive IP A over the payer-diversity threshold.
    for (let i = 0; i <= MAX_DISTINCT_PAYERS_PER_WINDOW; i += 1) {
      now += 500;
      trackAbuse(state, '198.51.100.2', DISTINCT_PAYERS[i], { now });
    }
    expect(state.blockedUntil.has('198.51.100.2')).toBe(true);

    // IP B remains completely unaffected while IP A is blocked.
    now += 500;
    expect(trackAbuse(state, '198.51.100.3', DISTINCT_PAYERS[0], { now })).toEqual({
      blocked: false,
    });
    expect(trackAbuse(state, '198.51.100.2', DISTINCT_PAYERS[0], { now }).blocked).toBe(true);

    // Before BLOCK_DURATION_MS elapses, pruning retains active blocks and recent trackers.
    pruneExpiredAbuseState(state, now);
    expect(state.blockedUntil.has('198.51.100.2')).toBe(true);
    expect(state.trackers.has('198.51.100.3')).toBe(true);

    // After the idle TTL and block duration expire, pruning removes stale entries safely.
    pruneExpiredAbuseState(state, now + BLOCK_DURATION_MS + PAYER_DIVERSITY_WINDOW_MS);
    expect(state.blockedUntil.size).toBe(0);
    expect(state.trackers.size).toBe(0);
  });
});

describe('oracle HTTP payer-diversity admission control (#1685)', () => {
  let created: CreateOracleAppResult | null = null;

  afterEach(async () => {
    await created?.close();
    created = null;
  });

  it('enforces and recovers payer-diversity abuse blocks across HTTP requests via an injected clock', async () => {
    let now = Date.now();
    created = await createOracleApp({
      indexerBaseUrl: 'http://indexer.local',
      historyProvider: async (payer) => healthyHistory(now).map((entry) => ({ ...entry, payer })),
      reputationProvider: async (payer) => makeReputation(now, { address: payer, score: 90 }),
      enableRateLimit: true,
      rateLimitWindowMs: 60_000,
      rateLimitMaxRequests: 500,
      payerDiversityWindowMs: 60_000,
      now: () => now,
    });

    for (let i = 0; i < MAX_DISTINCT_PAYERS_PER_WINDOW; i += 1) {
      now += 200;
      const res = await request(created.app)
        .post('/v1/verify')
        .set('X-Forwarded-For', '203.0.113.42')
        .send({ payer: DISTINCT_PAYERS[i], amount: '10000000', invoiceId: 1000 + i });
      expect(res.status).toBe(200);
    }

    now += 200;
    const blockAt = now;
    const blocked = await request(created.app)
      .post('/v1/verify')
      .set('X-Forwarded-For', '203.0.113.42')
      .send({
        payer: DISTINCT_PAYERS[MAX_DISTINCT_PAYERS_PER_WINDOW],
        amount: '10000000',
        invoiceId: 2000,
      });
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('PAYER_ABUSE_BLOCKED');

    // Another client IP remains isolated and succeeds while 203.0.113.42 is blocked.
    now += 200;
    const otherIp = await request(created.app)
      .post('/v1/verify')
      .set('X-Forwarded-For', '203.0.113.99')
      .send({ payer: DISTINCT_PAYERS[0], amount: '10000000', invoiceId: 3000 });
    expect(otherIp.status).toBe(200);

    // Still blocked 1 ms before BLOCK_DURATION_MS expires.
    now = blockAt + BLOCK_DURATION_MS - 1;
    const stillBlocked = await request(created.app)
      .post('/v1/verify')
      .set('X-Forwarded-For', '203.0.113.42')
      .send({ payer: DISTINCT_PAYERS[0], amount: '10000000', invoiceId: 3001 });
    expect(stillBlocked.status).toBe(429);

    // Recovers cleanly at BLOCK_DURATION_MS without re-blocking on retained set.
    now = blockAt + BLOCK_DURATION_MS;
    const recovered = await request(created.app)
      .post('/v1/verify')
      .set('X-Forwarded-For', '203.0.113.42')
      .send({
        payer: DISTINCT_PAYERS[MAX_DISTINCT_PAYERS_PER_WINDOW + 2],
        amount: '10000000',
        invoiceId: 3002,
      });
    expect(recovered.status).toBe(200);
  });
});
