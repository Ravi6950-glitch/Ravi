'use strict';
const test = require('node:test');
const assert = require('node:assert');
const s = require('../src/auth/session');

test('tokens are 256-bit and unique', () => {
  const seen = new Set();
  for (let i = 0; i < 500; i++) {
    const t = s.generateToken();
    assert.ok(Buffer.from(t, 'base64url').length === 32);
    assert.ok(!seen.has(t), 'token repeated');
    seen.add(t);
  }
});

test('tokens are url-safe so they survive a cookie round trip', () => {
  for (let i = 0; i < 100; i++) {
    assert.match(s.generateToken(), /^[A-Za-z0-9_-]+$/);
  }
});

test('the raw token is never stored', () => {
  const { token, row } = s.createSession({ userId: 'u1', workspaceId: 'w1' });
  assert.ok(!JSON.stringify(row).includes(token));
  assert.strictEqual(row.tokenHash, s.hashToken(token));
  assert.match(row.tokenHash, /^[0-9a-f]{64}$/);
});

test('a live session is valid, an expired one is not', () => {
  const now = Date.now();
  const { row } = s.createSession({ userId: 'u', workspaceId: 'w', now });
  assert.strictEqual(s.isSessionValid(row, now + 1000), true);
  assert.strictEqual(s.isSessionValid(row, now + s.TTL_MS + 1), false);
});

test('a revoked session is invalid immediately', () => {
  const now = Date.now();
  const { row } = s.createSession({ userId: 'u', workspaceId: 'w', now });
  assert.strictEqual(s.isSessionValid({ ...row, revokedAt: new Date() }, now + 1000), false);
});

test('a missing session row is invalid, not a crash', () => {
  assert.strictEqual(s.isSessionValid(null), false);
  assert.strictEqual(s.isSessionValid(undefined), false);
});

test('the cookie carries the attributes that stop theft and CSRF', () => {
  const c = s.buildCookie('tok123');
  assert.ok(c.includes('HttpOnly'), 'scripts must not read it');
  assert.ok(c.includes('SameSite=Lax'), 'blocks cross-site form posts');
  assert.ok(c.includes('Secure'), 'https only');
  assert.ok(c.includes('Path=/'));
  assert.ok(/Max-Age=\d+/.test(c));
});

test('Secure can be dropped for local http development only', () => {
  assert.ok(!s.buildCookie('t', { secure: false }).includes('Secure'));
});

test('clearing the cookie expires it immediately', () => {
  const c = s.clearCookie();
  assert.ok(c.includes('Max-Age=0'));
  assert.ok(c.startsWith('sid='));
});

test('cookie parsing handles real headers', () => {
  assert.deepStrictEqual(s.parseCookies('sid=abc; other=1'), { sid: 'abc', other: '1' });
  assert.deepStrictEqual(s.parseCookies('  sid=abc  '), { sid: 'abc' });
  assert.deepStrictEqual(s.parseCookies(''), {});
  assert.deepStrictEqual(s.parseCookies(null), {});
  assert.deepStrictEqual(s.parseCookies('malformed'), {});
  assert.deepStrictEqual(s.parseCookies('sid=a=b'), { sid: 'a=b' }, 'value may contain =');
});
