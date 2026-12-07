#!/usr/bin/env node
'use strict';
// Applies every pending .sql file in this directory, once, in filename order.
//
// The schema is written with plain CREATE TABLE rather than CREATE TABLE IF NOT
// EXISTS, which is right — a table that already exists with the wrong shape
// should be an error, not a shrug. But it means re-running the schema on deploy
// fails, so something has to remember what has already been applied. That is
// this file.
//
// Two things it does that a for-loop over psql does not:
//
//   * takes a session advisory lock, so two instances booting at the same time
//     (which is what a rolling deploy IS) cannot both apply migration 003;
//   * records the sha256 of each file, so editing a migration that has already
//     run is caught here rather than discovered months later as two databases
//     that disagree.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Client } = require('pg');

const DIR = __dirname;
// Chosen once and never changed: every deploy of this app must queue on the
// same number for the lock to mean anything.
const LOCK_KEY = 8_123_440_021;

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

function migrations() {
  return fs.readdirSync(DIR)
    .filter((f) => /^\d{3}_.*\.sql$/.test(f))
    .sort()
    .map((filename) => {
      const sql = fs.readFileSync(path.join(DIR, filename), 'utf8');
      return { filename, sql, sha: sha256(sql) };
    });
}

async function run({ connectionString, baseline = false, log = console.info } = {}) {
  const client = new Client({ connectionString });
  await client.connect();
  const applied = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migration (
        filename   text PRIMARY KEY,
        sha256     text        NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);

    const { rows } = await client.query('SELECT filename, sha256 FROM schema_migration');
    const seen = new Map(rows.map((r) => [r.filename, r.sha256]));

    for (const m of migrations()) {
      const was = seen.get(m.filename);
      if (was !== undefined) {
        if (was !== m.sha) {
          // Silently tolerating this is how two environments end up with
          // different columns under the same migration number.
          throw new Error(
            `${m.filename} has changed since it was applied. A migration that has ` +
            'run is history: add a new file instead of editing this one.'
          );
        }
        continue;
      }

      // Each migration is its own transaction: one that fails leaves the ones
      // before it applied and recorded, so a re-run picks up where it stopped.
      await client.query('BEGIN');
      try {
        if (!baseline) await client.query(m.sql);
        await client.query(
          'INSERT INTO schema_migration (filename, sha256) VALUES ($1,$2)', [m.filename, m.sha]
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`${m.filename}: ${err.message}`);
      }
      applied.push(m.filename);
      log(baseline ? `  recorded ${m.filename}` : `  applied  ${m.filename}`);
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    await client.end();
  }
  return applied;
}

module.exports = { run, migrations, LOCK_KEY };

if (require.main === module) {
  // --baseline records the files as applied WITHOUT running them. It is for one
  // case only: a database that already has the schema from before this runner
  // existed. On an empty database it would record a schema that is not there.
  const baseline = process.argv.includes('--baseline');
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error('DATABASE_URL is not set.');
    process.exit(2);
  }
  console.info(baseline ? 'Baselining schema…' : 'Applying migrations…');
  run({ connectionString, baseline })
    .then((applied) => {
      console.info(applied.length === 0 ? '  nothing to do' : `  ${applied.length} applied`);
    })
    .catch((err) => { console.error('migration failed:', err.message); process.exit(1); });
}
