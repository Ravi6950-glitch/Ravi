'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/billing/ledger');

test('30-second blocks round up, and zero stays zero', () => {
  assert.strictEqual(L.billableBlocks(0), 0);
  assert.strictEqual(L.billableBlocks(-5), 0);
  assert.strictEqual(L.billableBlocks(1), 1);
  assert.strictEqual(L.billableBlocks(30), 1);
  assert.strictEqual(L.billableBlocks(31), 2);
  assert.strictEqual(L.billableBlocks(134), 5);   // 2m14s
});

test('unanswered calls are always free', () => {
  for (const tierId of ['spark', 'boost', 'elite']) {
    assert.strictEqual(L.callCostPaise({ answeredSeconds: 90, answered: false, tierId }), 0);
    assert.strictEqual(L.callCostPaise({ answeredSeconds: 0, answered: true, tierId }), 0);
  }
});

test('a two-minute Boost call costs exactly 10 coins', () => {
  const paise = L.callCostPaise({ answeredSeconds: 120, answered: true, tierId: 'boost' });
  assert.strictEqual(paise, 1000);
  assert.strictEqual(L.toCoins(paise), 10);
});

test('tier rates match the published price card', () => {
  const oneMinute = (tierId) => L.callCostPaise({ answeredSeconds: 60, answered: true, tierId });
  assert.strictEqual(oneMinute('spark'), 350);
  assert.strictEqual(oneMinute('boost'), 500);
  assert.strictEqual(oneMinute('elite'), 680);
});

test('a 31-second call bills two blocks, not one minute', () => {
  // The honesty of the pricing promise lives here.
  assert.strictEqual(L.callCostPaise({ answeredSeconds: 31, answered: true, tierId: 'spark' }), 350);
  assert.strictEqual(L.callCostPaise({ answeredSeconds: 30, answered: true, tierId: 'spark' }), 175);
});

test('every tier bills a whole number of paise per block', () => {
  for (const t of Object.values(L.VOICE_TIERS)) {
    assert.strictEqual(t.ratePaisePerMinute % L.BLOCKS_PER_MINUTE, 0,
      `${t.id} rate ${t.ratePaisePerMinute} does not divide into whole blocks`);
  }
});

test('unknown tier is rejected loudly', () => {
  assert.throws(
    () => L.callCostPaise({ answeredSeconds: 60, answered: true, tierId: 'platinum' }),
    (e) => e.code === 'UNKNOWN_TIER'
  );
});

test('balance is the sum of an append-only ledger', () => {
  const entries = [
    { idempotencyKey: 'payment:p1', amountPaise: 50000 },
    { idempotencyKey: 'call:c1', amountPaise: -1000 },
    { idempotencyKey: 'call:c2', amountPaise: -350 },
  ];
  assert.strictEqual(L.balanceFrom(entries), 48650);
  assert.strictEqual(L.balanceFrom([]), 0);
});

test('a call cannot start without a reserve for the first minute', () => {
  assert.strictEqual(L.canStartCall({ balancePaise: 500, tierId: 'boost' }).allowed, true);
  assert.strictEqual(L.canStartCall({ balancePaise: 499, tierId: 'boost' }).allowed, false);
  const r = L.canStartCall({ balancePaise: 100, tierId: 'elite', reserveMinutes: 2 });
  assert.strictEqual(r.allowed, false);
  assert.strictEqual(r.requiredPaise, 1360);
});

test('replaying the same call debit does not charge twice', () => {
  const existing = [{ idempotencyKey: 'payment:p1', amountPaise: 10000 }];
  const debit = L.buildCallDebit({
    callId: 'c-42', workspaceId: 'w1', answeredSeconds: 120, answered: true, tierId: 'boost',
  });
  const first = L.applyEntries(existing, [debit]);
  assert.strictEqual(first.accepted.length, 1);
  assert.strictEqual(first.balancePaise, 9000);

  // Webhook retry: same key arrives again.
  const after = existing.concat(first.accepted);
  const second = L.applyEntries(after, [debit]);
  assert.strictEqual(second.accepted.length, 0, 'retry must be dropped');
  assert.strictEqual(second.balancePaise, 9000, 'balance must not move');
});

test('duplicate keys inside one batch are collapsed', () => {
  const d = L.buildCallDebit({ callId: 'x', workspaceId: 'w', answeredSeconds: 60, answered: true, tierId: 'spark' });
  const res = L.applyEntries([], [d, d, d]);
  assert.strictEqual(res.accepted.length, 1);
  assert.strictEqual(res.balancePaise, -350);
});

test('call debits are negative and recharges positive', () => {
  const d = L.buildCallDebit({ callId: 'c', workspaceId: 'w', answeredSeconds: 60, answered: true, tierId: 'spark' });
  assert.ok(d.amountPaise < 0);
  assert.strictEqual(d.idempotencyKey, 'call:c');
  const r = L.buildRecharge({ paymentId: 'pay_1', workspaceId: 'w', amountPaise: 50000 });
  assert.ok(r.amountPaise > 0);
  assert.strictEqual(r.idempotencyKey, 'payment:pay_1');
});

test('a free call writes a zero-value debit, not a missing one', () => {
  // Still recorded, so the call appears in history and cannot be re-billed later.
  const d = L.buildCallDebit({ callId: 'c9', workspaceId: 'w', answeredSeconds: 0, answered: false, tierId: 'boost' });
  assert.strictEqual(d.amountPaise, 0);
  assert.strictEqual(d.meta.answered, false);
});

test('rejects a non-integer or negative recharge', () => {
  assert.throws(() => L.buildRecharge({ paymentId: 'p', workspaceId: 'w', amountPaise: 10.5 }),
    (e) => e.code === 'BAD_AMOUNT');
  assert.throws(() => L.buildRecharge({ paymentId: 'p', workspaceId: 'w', amountPaise: -100 }),
    (e) => e.code === 'BAD_AMOUNT');
});

test('margin is positive on Boost and reflects the cost model', () => {
  const m = L.callMarginPaise({ answeredSeconds: 120, answered: true, tierId: 'boost' });
  // 2 min revenue 1000 paise, cost 2*(159+38)=394 -> 606
  assert.strictEqual(m, 606);
  assert.ok(m > 0);
});

test('margin on Spark stays positive at the lowest tier', () => {
  const m = L.callMarginPaise({ answeredSeconds: 60, answered: true, tierId: 'spark' });
  assert.strictEqual(m, 350 - 197);
  assert.ok(m > 0, 'Spark must not sell below cost');
});

test('coins format for an Indian locale', () => {
  assert.strictEqual(L.formatCoins(123456), '1,234.56');
  assert.strictEqual(L.formatCoins(0), '0.00');
});
