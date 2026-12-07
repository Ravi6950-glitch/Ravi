'use strict';
// The lockfile has to agree with the workspace manifests.
//
// This exists because a rebrand renamed a workspace package and left the
// lockfile naming the old one. Every test still passed, because node_modules
// on this machine had been linked before the rename — so nothing local ever
// read the lockfile. The Docker build runs `npm ci`, which reads nothing else,
// and it failed on Render with "Missing: @app/db from lock file" after the
// image had already started building. This check is offline and takes
// milliseconds, so that mismatch can never again be found by a deploy.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

test('every workspace package is in the lockfile under its current name', () => {
  const lock = read('package-lock.json');
  const root = read('package.json');
  const dirs = [];
  for (const pattern of root.workspaces || []) {
    // The manifests use plain directory globs like "packages/*".
    if (pattern.endsWith('/*')) {
      const base = pattern.slice(0, -2);
      for (const entry of fs.readdirSync(path.join(ROOT, base))) {
        if (fs.existsSync(path.join(ROOT, base, entry, 'package.json'))) {
          dirs.push(`${base}/${entry}`);
        }
      }
    } else {
      dirs.push(pattern);
    }
  }
  assert.ok(dirs.length >= 4, `expected the workspaces to be found, got ${dirs.length}`);

  for (const dir of dirs) {
    const name = read(`${dir}/package.json`).name;
    const entry = lock.packages[dir];
    assert.ok(entry, `${dir} is missing from the lockfile — run npm install`);
    assert.strictEqual(
      entry.name, name,
      `${dir} is "${name}" but the lockfile says "${entry.name}" — run npm install`,
    );
    assert.ok(
      lock.packages[`node_modules/${name}`],
      `${name} has no node_modules link in the lockfile — run npm install`,
    );
  }
});

test('no workspace package name carries the brand', () => {
  // The brand lives in brand.config.js. A brand name inside an internal
  // package name means the next rebrand silently invalidates the lockfile,
  // which is exactly how this broke the first time.
  const root = read('package.json');
  const brand = require('../../brand.config');
  const word = brand.name.split(/\s+/)[0].toLowerCase();
  for (const dir of ['packages/core', 'packages/db', 'apps/web', 'apps/voice']) {
    const name = read(`${dir}/package.json`).name.toLowerCase();
    assert.ok(
      !name.includes(word),
      `${dir} is named "${name}", which carries the brand — use a neutral scope`,
    );
  }
  assert.ok(!(root.name || '').toLowerCase().includes(word));
});
