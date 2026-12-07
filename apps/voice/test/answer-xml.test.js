'use strict';
// The XML Plivo fetches when a call lands. If this document is malformed the
// carrier does not report an error — the call simply never connects, which
// looks identical to a phone that did not ring.

const test = require('node:test');
const assert = require('node:assert');

process.env.VOICE_PUBLIC_WSS = 'wss://voice.example.com/stream';
const { server, xmlText } = require('../src/server');

// XML allows "&" only as the start of an entity reference. A bare one — which
// is what URLSearchParams puts between parameters — makes the whole document
// invalid.
const ENTITY = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9A-Fa-f]+);)/;
function assertWellFormed(xml, what) {
  assert.ok(!ENTITY.test(xml), `${what}: an unescaped "&" makes the document invalid\n${xml}`);
  const tags = [...xml.matchAll(/<\/?([A-Za-z][\w.-]*)/g)].map((m) => m[0]);
  assert.ok(tags.length > 0, `${what}: no elements at all`);
}

let base;
test.before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { await new Promise((r) => server.close(r)); });

test('the demo answer document is well formed', async () => {
  const res = await fetch(`${base}/plivo/demo-answer?lang=te-IN&business=Sunrise%20Clinic&demo=abc`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /xml/);
  const xml = await res.text();
  assertWellFormed(xml, 'demo-answer');
  assert.match(xml, /wss:\/\/voice\.example\.com\/stream/);
  // Three query parameters means two separators, and both must be entities.
  assert.strictEqual((xml.match(/&amp;/g) || []).length, 2);
});

test('a business name full of XML metacharacters cannot break the document', async () => {
  // This field comes from a public form on the landing page.
  const nasty = '</Stream><Hangup/><!--';
  const res = await fetch(
    `${base}/plivo/demo-answer?lang=te-IN&business=${encodeURIComponent(nasty)}&demo=1`);
  const xml = await res.text();
  assertWellFormed(xml, 'demo-answer with a hostile name');
  assert.ok(!xml.includes('<Hangup/>'), 'a form field must not inject an element');
  assert.strictEqual((xml.match(/<Stream/g) || []).length, 1);
  assert.strictEqual((xml.match(/<\/Stream>/g) || []).length, 1);
});

test('the escaper covers every character XML reserves', () => {
  assert.strictEqual(xmlText('a&b'), 'a&amp;b');
  assert.strictEqual(xmlText('<x>'), '&lt;x&gt;');
  assert.strictEqual(xmlText(`"'`), '&quot;&apos;');
  assert.strictEqual(xmlText('plain'), 'plain');
  // Escaping must not double-escape something already escaped by the caller,
  // which is why the caller passes raw text and never pre-escaped text.
  assert.strictEqual(xmlText('&amp;'), '&amp;amp;');
});
