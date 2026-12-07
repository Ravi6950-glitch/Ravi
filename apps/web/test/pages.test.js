'use strict';
// Page rendering. These run without a database: every page function is pure.

const test = require('node:test');
const assert = require('node:assert');

const pages = require('../src/pages');
const brand = require('../../../brand.config');
const script = require('../../../packages/core/src/voice/script');

// ------------------------------------------------------------------ money

test('a billed amount keeps both paise digits', () => {
  // 48650 paise is ₹486.50. Intl drops the trailing zero by default, which on a
  // bill reads as ₹486.5 — a figure no invoice anywhere prints.
  assert.strictEqual(pages.money(48650), '486.50');
  assert.strictEqual(pages.money(500), '5.00');
  assert.strictEqual(pages.money(0), '0.00');
});

test('a whole-rupee price is written without decimals', () => {
  assert.strictEqual(pages.rupees(49900), '499');
  assert.strictEqual(pages.rupees(48650), '486.50');
});

test('the dashboard prints balance and charges to the paise', () => {
  const html = pages.dashboard({
    balancePaise: 48650,
    stats: { total: 1, booked: 0, handoff: 0 },
    calls: [{ created_at: new Date('2026-01-02T04:30:00Z'), from_e164: '+919000000000',
              detected_lang: 'te-IN', outcome: 'booked', status: 'completed',
              answered_seconds: 71, billed_paise: 500 }],
  });
  assert.match(html, /&#8377;486\.50/, 'the coin balance should carry its paise');
  assert.match(html, /&#8377;5\.00/, 'a charge should carry its paise');
  assert.doesNotMatch(html, /&#8377;486\.5</, 'a balance must not end on a single decimal');
});

// ------------------------------------------------------------------ disclosure

test('the landing page quotes the disclosure the agent actually speaks', () => {
  const html = pages.landing();
  for (const [tag, line] of Object.entries(script.DISCLOSURES)) {
    assert.ok(html.includes(line),
      `the page should quote the ${tag} disclosure verbatim, not a paraphrase`);
    assert.ok(html.includes(`lang="${tag}"`),
      `the ${tag} quote should be tagged so a screen reader switches voice`);
  }
});

test('the quoted disclosures are the ones the voice service hands the agent', () => {
  // The quote is marketing; the agent is the product. If these ever disagree,
  // the site is promising something the caller does not hear.
  const { buildDemoAgent } = require('../../voice/src/server');
  for (const tag of Object.keys(script.DISCLOSURES)) {
    const agent = buildDemoAgent({ language: tag, businessName: 'Test Clinic' });
    assert.strictEqual(agent.disclosure, script.DISCLOSURES[tag]);
    assert.ok(pages.landing().includes(agent.disclosure));
  }
});

// ------------------------------------------------------------------ pages

test('every page renders and declares its theme colours', () => {
  const rendered = {
    landing: pages.landing(),
    pricing: pages.pricing(),
    demo: pages.demo(),
    signup: pages.signup(),
    dashboard: pages.dashboard({ balancePaise: 0, calls: [], stats: {} }),
    terms: pages.policy('terms'),
    privacy: pages.policy('privacy'),
    refunds: pages.policy('refunds'),
    trust: pages.policy('trust'),
  };
  for (const [name, html] of Object.entries(rendered)) {
    assert.ok(html && html.startsWith('<!doctype html>'), `${name} should render a document`);
    assert.ok(html.includes('prefers-color-scheme:dark'), `${name} should carry dark values`);
    assert.ok(html.includes(brand.name), `${name} should carry the brand name`);
    assert.doesNotMatch(html, / style="/, `${name} should style through the sheet, not inline`);
  }
});

test('an unknown policy page is a miss, not an empty page', () => {
  assert.strictEqual(pages.policy('nonsense'), null);
});

test('Indic scripts are given a font that can draw them', () => {
  // Inter carries no Telugu or Devanagari glyphs. Without these faces the
  // browser falls back to whatever the device has, which on a desktop is often
  // a bitmap font that mangles Telugu conjuncts — and the disclosure is the one
  // line on the page that has to be readable.
  const html = pages.landing();
  assert.match(html, /Noto\+Sans\+Telugu/);
  assert.match(html, /Noto\+Sans\+Devanagari/);
  assert.match(html, /--fb:'Inter',var\(--indic\)/);
});
