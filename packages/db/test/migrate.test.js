'use strict';
// Proven against a real Postgres. Skipped when TEST_DATABASE_URL is unset.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

const { run } = require('../migrate');

const ADMIN = process.env.TEST_DATABASE_URL;
if (!ADMIN) {
  test('migration tests (set TEST_DATABASE_URL to run)', { skip: true }, () => {});
} else {
  const quiet = () => {};
  let n = 0;
  // Each test gets its own database: a migration runner cannot be tested
  // honestly against a database something else has already migrated.
  const fresh = async (t) => {
    const name = `migtest_${process.pid}_${n++}`;
    const admin = new Client({ connectionString: ADMIN });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    const url = ADMIN.replace(/\/[^/?]+(\?|$)/, `/${name}$1`);
    t.after(async () => {
      const a = new Client({ connectionString: ADMIN });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.end();
    });
    return url;
  };
  const query = async (url, sql, params) => {
    const c = new Client({ connectionString: url });
    await c.connect();
    try { return await c.query(sql, params); } finally { await c.end(); }
  };

  test('an empty database gets the whole schema', async (t) => {
    const url = await fresh(t);
    const applied = await run({ connectionString: url, log: quiet });
    assert.deepStrictEqual(applied, ['001_schema.sql', '002_auth_demo.sql']);
    const { rows } = await query(url,
      `SELECT to_regclass('public.workspace') AS ws, to_regclass('public.otp_challenge') AS otp`);
    assert.ok(rows[0].ws, 'the schema should be there');
    assert.ok(rows[0].otp, 'the later migration should be there too');
  });

  test('running it twice does nothing the second time', async (t) => {
    const url = await fresh(t);
    await run({ connectionString: url, log: quiet });
    // Without the ledger this throws: CREATE TABLE workspace already exists.
    const second = await run({ connectionString: url, log: quiet });
    assert.deepStrictEqual(second, [], 'a redeploy must be a no-op');
  });

  test('two instances booting at once do not both apply it', async (t) => {
    const url = await fresh(t);
    // This is what a rolling deploy actually looks like. Without the advisory
    // lock, both connections run CREATE TABLE workspace and one of them dies.
    const [a, b] = await Promise.all([
      run({ connectionString: url, log: quiet }),
      run({ connectionString: url, log: quiet }),
    ]);
    assert.strictEqual(a.length + b.length, 2,
      'between them they should apply each migration exactly once');
    assert.ok(a.length === 0 || b.length === 0,
      'one of them should have found the work already done');
  });

  test('editing a migration that already ran is refused', async (t) => {
    const url = await fresh(t);
    await run({ connectionString: url, log: quiet });
    const file = path.join(__dirname, '..', '003_edited_by_test.sql');
    fs.writeFileSync(file, 'CREATE TABLE migrate_probe (id int);\n');
    t.after(() => fs.rmSync(file, { force: true }));

    await run({ connectionString: url, log: quiet });
    fs.writeFileSync(file, 'CREATE TABLE migrate_probe (id int, extra text);\n');
    await assert.rejects(
      () => run({ connectionString: url, log: quiet }),
      /has changed since it was applied/,
      'a migration that has run is history, not a draft');
  });

  test('a migration that fails leaves the earlier ones applied', async (t) => {
    const url = await fresh(t);
    const file = path.join(__dirname, '..', '003_broken_by_test.sql');
    fs.writeFileSync(file, 'THIS IS NOT SQL;\n');
    t.after(() => fs.rmSync(file, { force: true }));

    await assert.rejects(() => run({ connectionString: url, log: quiet }), /003_broken_by_test/);
    const { rows } = await query(url, 'SELECT filename FROM schema_migration ORDER BY filename');
    assert.deepStrictEqual(rows.map((r) => r.filename), ['001_schema.sql', '002_auth_demo.sql'],
      'the good migrations before it should stay applied and recorded');

    fs.writeFileSync(file, 'CREATE TABLE migrate_probe (id int);\n');
    const applied = await run({ connectionString: url, log: quiet });
    assert.deepStrictEqual(applied, ['003_broken_by_test.sql'],
      'a re-run should pick up exactly where it stopped');
  });

  test('--baseline records an existing schema without running it', async (t) => {
    const url = await fresh(t);
    // A database that already carries the schema from before this runner
    // existed: replaying 001 over it would fail.
    for (const f of ['001_schema.sql', '002_auth_demo.sql']) {
      await query(url, fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
    }
    const recorded = await run({ connectionString: url, baseline: true, log: quiet });
    assert.deepStrictEqual(recorded, ['001_schema.sql', '002_auth_demo.sql']);
    assert.deepStrictEqual(await run({ connectionString: url, log: quiet }), [],
      'after baselining, a normal run has nothing to do');
  });
}
