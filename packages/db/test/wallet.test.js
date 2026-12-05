'use strict';
// The wallet is enforced in SQL, so it has to be tested against a real
// Postgres. Skipped automatically when TEST_DATABASE_URL is not set.
//
// The concurrency test here is a regression test for a race that shipped in the
// first draft of post_wallet_entry: it checked for a duplicate idempotency key
// BEFORE taking the wallet row lock, so two overlapping postings could both
// pass the check and the loser came back as a raw unique-violation. On the
// Razorpay webhook that is a 500, and a 500 to Razorpay means it retries the
// same payment indefinitely.
//
// It has to fire on connections that are already open. Separate psql processes
// do not reproduce it: connection startup staggers them enough that each one
// sees the previous commit, and the test then passes against the broken
// ordering, which is worse than having no test at all.

const test = require('node:test');
const assert = require('node:assert');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) {
  test('wallet invariants (set TEST_DATABASE_URL to run)', { skip: true }, () => {});
  return;
}

const { Pool } = require('pg');
const pool = new Pool({ connectionString: DB, max: 24 });

let ws;
let seq = 0;

test.before(async () => {
  await pool.query('SELECT 1');
});
test.after(async () => { await pool.end(); });

test.beforeEach(async () => {
  await pool.query(
    'TRUNCATE otp_challenge, demo_call, session, suppression, app_user, workspace RESTART IDENTITY CASCADE');
  const phone = '+9198000000' + String(seq++ % 10);
  const { rows } = await pool.query(
    'SELECT workspace_id FROM provision_workspace($1, $2, $3)', [phone, 'Wallet Co', 100000]);
  ws = rows[0].workspace_id;
});

const post = (key, kind, amount) =>
  pool.query('SELECT post_wallet_entry($1,$2,$3,$4) AS balance', [ws, key, kind, amount]);

const balance = async () =>
  Number((await pool.query('SELECT balance_paise FROM wallet WHERE workspace_id=$1', [ws]))
    .rows[0].balance_paise);

const ledgerSum = async () =>
  Number((await pool.query(
    'SELECT COALESCE(sum(amount_paise),0) AS s FROM wallet_entry WHERE workspace_id=$1', [ws]))
    .rows[0].s);

test('a credit raises the balance and the ledger agrees', async () => {
  await post('t1', 'recharge', 5000);
  assert.strictEqual(await balance(), 105000);
  assert.strictEqual(await ledgerSum(), await balance());
});

test('a debit lowers it', async () => {
  await post('d1', 'call_debit', -500);
  assert.strictEqual(await balance(), 99500);
});

test('an overdraft is refused by name, leaving the balance untouched', async () => {
  await assert.rejects(() => post('d2', 'call_debit', -999999), /INSUFFICIENT_BALANCE/);
  assert.strictEqual(await balance(), 100000);
});

test('replaying an idempotency key is a no-op that returns the balance', async () => {
  const first = await post('t2', 'recharge', 5000);
  const again = await post('t2', 'recharge', 5000);
  assert.strictEqual(Number(first.rows[0].balance), Number(again.rows[0].balance));
  const { rows } = await pool.query(
    'SELECT count(*)::int n FROM wallet_entry WHERE idempotency_key=$1', ['t2']);
  assert.strictEqual(rows[0].n, 1);
});

test('the ledger is append-only', async () => {
  await post('t3', 'recharge', 1000);
  await assert.rejects(
    () => pool.query('UPDATE wallet_entry SET amount_paise=1 WHERE idempotency_key=$1', ['t3']),
    /append-only/);
  await assert.rejects(
    () => pool.query('DELETE FROM wallet_entry WHERE idempotency_key=$1', ['t3']),
    /append-only/);
});

test('the welcome bonus is granted once, however many times you sign in', async () => {
  const phone = '+919811111111';
  const a = await pool.query('SELECT * FROM provision_workspace($1,$2,$3)', [phone, 'Once Co', 2000]);
  const b = await pool.query('SELECT * FROM provision_workspace($1,$2,$3)', [phone, 'Once Co', 2000]);
  assert.strictEqual(a.rows[0].created, true);
  assert.strictEqual(b.rows[0].created, false);
  assert.strictEqual(a.rows[0].workspace_id, b.rows[0].workspace_id);

  const { rows } = await pool.query(
    `SELECT count(*)::int n FROM wallet_entry
       WHERE workspace_id=$1 AND kind='welcome_bonus'`, [b.rows[0].workspace_id]);
  assert.strictEqual(rows[0].n, 1);
});

test('20 overlapping postings of one key write one entry and never error', async () => {
  const N = 20;
  // Open and warm every connection before firing, so the queries truly overlap.
  const clients = await Promise.all(Array.from({ length: N }, () => pool.connect()));
  try {
    await Promise.all(clients.map((c) => c.query('SELECT 1')));

    const results = await Promise.allSettled(clients.map((c) =>
      c.query('SELECT post_wallet_entry($1,$2,$3,$4)', [ws, 'race-key', 'recharge', 1000])));

    const failed = results.filter((r) => r.status === 'rejected');
    assert.strictEqual(failed.length, 0,
      `${failed.length}/${N} postings errored; first: ${failed[0] && failed[0].reason.message}`);
  } finally {
    clients.forEach((c) => c.release());
  }

  const { rows } = await pool.query(
    'SELECT count(*)::int n FROM wallet_entry WHERE idempotency_key=$1', ['race-key']);
  assert.strictEqual(rows[0].n, 1, 'the key must have produced exactly one entry');
  assert.strictEqual(await balance(), 101000, 'the balance must move once, not twenty times');
  assert.strictEqual(await ledgerSum(), await balance());
});

test('20 overlapping debits never take the balance below zero', async () => {
  // Fund exactly five debits, then fire twenty at once.
  await post('fund', 'adjustment', -95000);          // down to 5000
  assert.strictEqual(await balance(), 5000);

  const N = 20;
  const clients = await Promise.all(Array.from({ length: N }, () => pool.connect()));
  try {
    await Promise.all(clients.map((c) => c.query('SELECT 1')));
    const results = await Promise.allSettled(clients.map((c, i) =>
      c.query('SELECT post_wallet_entry($1,$2,$3,$4)', [ws, `spend-${i}`, 'call_debit', -1000])));
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.strictEqual(ok, 5, `exactly five debits should fit in 5000 paise, ${ok} got through`);
    assert.ok(rejected.every((r) => /INSUFFICIENT_BALANCE/.test(r.reason.message)),
      'the rest must fail as insufficient balance, not as something unexpected');
  } finally {
    clients.forEach((c) => c.release());
  }

  assert.strictEqual(await balance(), 0);
  assert.strictEqual(await ledgerSum(), 0);
});
