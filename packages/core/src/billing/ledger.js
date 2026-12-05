'use strict';
// Money. Every amount in this file is an integer number of PAISE.
// 1 coin = 1 rupee = 100 paise. Rates are fractional per minute (3.5 coins/min),
// so holding balances as floats would drift; paise keeps every figure exact.

const PAISE_PER_COIN = 100;
const BLOCK_SECONDS = 30;          // answered time bills in 30-second blocks
const BLOCKS_PER_MINUTE = 60 / BLOCK_SECONDS;

/** Voice tiers. ratePaisePerMinute is what the customer pays. */
const VOICE_TIERS = Object.freeze({
  spark: { id: 'spark', label: 'Spark', ratePaisePerMinute: 350, costPaisePerMinute: 159 },
  boost: { id: 'boost', label: 'Boost', ratePaisePerMinute: 500, costPaisePerMinute: 159 },
  elite: { id: 'elite', label: 'Elite', ratePaisePerMinute: 680, costPaisePerMinute: 290 },
});

const NUMBER_RENTAL_PAISE_PER_MONTH = 79900;  // 799 coins

class BillingError extends Error {
  constructor(message, code) { super(message); this.name = 'BillingError'; this.code = code; }
}

/** Billable 30-second blocks for a call, rounded up. Zero stays zero. */
function billableBlocks(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.ceil(seconds / BLOCK_SECONDS);
}

/**
 * Cost of one call in paise.
 * Unanswered, busy and failed calls are free, which is the central pricing promise:
 * the customer is only charged for time a human was actually on the line.
 */
function callCostPaise({ answeredSeconds, answered, tierId }) {
  if (!answered) return 0;
  const tier = VOICE_TIERS[tierId];
  if (!tier) throw new BillingError(`Unknown voice tier: ${tierId}`, 'UNKNOWN_TIER');
  const blocks = billableBlocks(answeredSeconds);
  const perBlock = tier.ratePaisePerMinute / BLOCKS_PER_MINUTE;
  // Rates are chosen so per-block is a whole number of paise (350/2=175). Guard anyway.
  return Math.round(blocks * perBlock);
}

/** Gross margin in paise for a call, for the internal dashboard. */
function callMarginPaise({ answeredSeconds, answered, tierId, telephonyPaisePerMinute = 38 }) {
  if (!answered) return 0;
  const tier = VOICE_TIERS[tierId];
  const minutes = billableBlocks(answeredSeconds) / BLOCKS_PER_MINUTE;
  const revenue = callCostPaise({ answeredSeconds, answered, tierId });
  const cost = Math.round(minutes * (tier.costPaisePerMinute + telephonyPaisePerMinute));
  return revenue - cost;
}

/**
 * Balance from an append-only entry list.
 * Credits are positive, debits negative. Entries are never mutated or deleted,
 * so a balance is always reproducible from history.
 */
function balanceFrom(entries) {
  let total = 0;
  for (const e of entries) total += e.amountPaise;
  return total;
}

/**
 * Can a call start? A call of unknown length must not be allowed to drive the
 * balance negative, so we require enough for `reserveMinutes` up front.
 */
function canStartCall({ balancePaise, tierId, reserveMinutes = 1 }) {
  const tier = VOICE_TIERS[tierId];
  if (!tier) throw new BillingError(`Unknown voice tier: ${tierId}`, 'UNKNOWN_TIER');
  const needed = Math.round(tier.ratePaisePerMinute * reserveMinutes);
  return { allowed: balancePaise >= needed, requiredPaise: needed, balancePaise };
}

/**
 * Build a debit entry for a finished call.
 * `idempotencyKey` is derived from the call id so a webhook retry or a reconnect
 * cannot charge the same call twice.
 */
function buildCallDebit({ callId, workspaceId, answeredSeconds, answered, tierId }) {
  const amount = callCostPaise({ answeredSeconds, answered, tierId });
  return {
    idempotencyKey: `call:${callId}`,
    workspaceId,
    kind: 'call_debit',
    // Negating 0 gives -0, which survives into JSON and numeric columns as a
    // signed zero and breaks Object.is comparisons. Normalise it here.
    amountPaise: amount === 0 ? 0 : -amount,
    meta: { callId, answeredSeconds, answered, tierId, blocks: billableBlocks(answeredSeconds) },
  };
}

function buildRecharge({ paymentId, workspaceId, amountPaise }) {
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw new BillingError('Recharge must be a positive integer of paise', 'BAD_AMOUNT');
  }
  return {
    idempotencyKey: `payment:${paymentId}`,
    workspaceId,
    kind: 'recharge',
    amountPaise,
    meta: { paymentId },
  };
}

/**
 * Apply entries, dropping any whose idempotency key was already recorded.
 * Returns the accepted entries and the resulting balance.
 */
function applyEntries(existingEntries, incoming) {
  const seen = new Set(existingEntries.map((e) => e.idempotencyKey));
  const accepted = [];
  for (const entry of incoming) {
    if (seen.has(entry.idempotencyKey)) continue;
    seen.add(entry.idempotencyKey);
    accepted.push(entry);
  }
  return { accepted, balancePaise: balanceFrom(existingEntries) + balanceFrom(accepted) };
}

const toCoins = (paise) => paise / PAISE_PER_COIN;
const formatCoins = (paise) =>
  `${(paise / PAISE_PER_COIN).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

module.exports = {
  PAISE_PER_COIN, BLOCK_SECONDS, BLOCKS_PER_MINUTE, VOICE_TIERS,
  NUMBER_RENTAL_PAISE_PER_MONTH, BillingError,
  billableBlocks, callCostPaise, callMarginPaise, balanceFrom, canStartCall,
  buildCallDebit, buildRecharge, applyEntries, toCoins, formatCoins,
};
