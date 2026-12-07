'use strict';
// No container command may chain with "&&".
//
// Render and Railway run the container command without a shell, so
// "node a.js && node b.js" is handed to node as argv: the first program runs,
// the rest become arguments it ignores, and the container exits 0 having done
// only part of its job. On Render that looked like a healthy preflight
// followed by "Application exited early" — the migration never ran and
// nothing said so. The chaining belongs in tools/start.sh, which is a real
// shell script.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('no platform config chains commands with &&', () => {
  const checks = [
    ['render.yaml', /^\s*(?:dockerCommand|startCommand|preDeployCommand):\s*(.+)$/gm],
    ['railway.json', /"(?:startCommand|buildCommand)"\s*:\s*"([^"]*)"/g],
    ['railway.voice.json', /"(?:startCommand|buildCommand)"\s*:\s*"([^"]*)"/g],
  ];
  let found = 0;
  for (const [file, re] of checks) {
    if (!fs.existsSync(path.join(ROOT, file))) continue;
    const text = read(file);
    for (const m of text.matchAll(re)) {
      found += 1;
      assert.ok(
        !m[1].includes('&&'),
        `${file} runs "${m[1].trim()}" — the platform runs this without a shell, ` +
        `so "&&" is passed as arguments. Put the chain in tools/start.sh instead.`,
      );
    }
  }
  assert.ok(found >= 3, `expected to find the container commands, found ${found}`);
});

test('the start script covers every role the configs ask for', () => {
  const script = read('tools/start.sh');
  const roles = new Set();
  for (const file of ['render.yaml', 'railway.json', 'railway.voice.json']) {
    if (!fs.existsSync(path.join(ROOT, file))) continue;
    for (const m of read(file).matchAll(/start\.sh\s+(\w+)/g)) roles.add(m[1]);
  }
  assert.ok(roles.size >= 2, `expected web and voice, got ${[...roles]}`);
  for (const role of roles) {
    assert.match(script, new RegExp(`^\\s*${role}\\)`, 'm'), `start.sh has no "${role}" case`);
  }
});

test('the start script execs the server so it receives SIGTERM', () => {
  // Without exec, the shell stays PID 1 and the platform's shutdown signal
  // never reaches the server, so every deploy kills in-flight requests.
  const script = read('tools/start.sh');
  for (const server of ['apps/web/src/server.js', 'apps/voice/src/server.js']) {
    assert.match(script, new RegExp(`exec node ${server.replace(/[/.]/g, '\\$&')}`),
      `${server} should be started with exec`);
  }
});
