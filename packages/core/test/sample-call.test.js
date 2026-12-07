'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { sampleCall, LANGS, TOOL_RESULTS } = require('../src/voice/sample-call');
const { DISCLOSURES, GREETINGS } = require('../src/voice/script');

test('every call opens with the disclosure the agent really speaks', () => {
  // Written out on the site, these two lines are a promise. Pulling them from
  // the agent's own module is what keeps the promise true.
  for (const lang of LANGS) {
    const call = sampleCall(lang);
    assert.strictEqual(call.turns[0].text, DISCLOSURES[lang]);
    assert.strictEqual(call.turns[0].note, 'disclosure');
    assert.strictEqual(call.turns[1].text, GREETINGS[lang]);
  }
});

test('the disclosure comes before anything else is said', () => {
  for (const lang of LANGS) {
    const first = sampleCall(lang).turns[0];
    assert.strictEqual(first.who, 'agent', 'the agent speaks first');
    assert.strictEqual(first.note, 'disclosure');
  }
});

test('every language tells the same story', () => {
  // A visitor switching language must not get a different product. The shapes
  // have to match turn for turn, or the Telugu demo is selling something the
  // English one is not.
  const shape = (lang) => sampleCall(lang).turns.map((t) => `${t.who}:${t.tool || ''}`);
  const first = shape(LANGS[0]);
  for (const lang of LANGS.slice(1)) {
    assert.deepStrictEqual(shape(lang), first, `${lang} diverges from ${LANGS[0]}`);
  }
});

test('the call books an appointment and then refuses to give medical advice', () => {
  // These two moments are the whole argument: it is useful, and it knows where
  // it must stop. If either disappears, the demo stops making the case.
  for (const lang of LANGS) {
    const tools = sampleCall(lang).turns.map((t) => t.tool).filter(Boolean);
    assert.deepStrictEqual(tools, ['book_appointment', 'transfer_to_human']);
  }
});

test('each tool call says what the clinic sees happen', () => {
  for (const lang of LANGS) {
    for (const turn of sampleCall(lang).turns.filter((t) => t.tool)) {
      assert.strictEqual(turn.toolResult, TOOL_RESULTS[turn.tool]);
    }
  }
});

test('non-English lines carry an English gloss, English lines do not', () => {
  for (const lang of LANGS) {
    for (const turn of sampleCall(lang).turns) {
      if (lang === 'en-IN') {
        assert.strictEqual(turn.en, undefined, 'an English line needs no translation');
      } else if (turn.note !== 'disclosure' && turn.who === 'caller') {
        assert.ok(turn.en, `${lang}: a caller line should be readable by someone who does not read the script`);
      }
    }
  }
});

test('timings are per script, not per character', () => {
  // A Telugu sentence is a third the characters of its English twin because an
  // abugida writes a syllable per character. Timing them the same way makes
  // the Telugu replay race.
  const te = sampleCall('te-IN');
  const en = sampleCall('en-IN');
  const total = (c) => c.turns.reduce((a, t) => a + t.ms, 0);
  assert.ok(total(te) > total(en) * 0.8,
    'the Telugu call should not replay in half the time of the English one');
  for (const lang of LANGS) {
    for (const t of sampleCall(lang).turns) assert.ok(t.ms >= 900, 'no line flashes past');
  }
});

test('an unknown language falls back the way the agent does', () => {
  assert.strictEqual(sampleCall('fr-FR').lang, 'te-IN');
  assert.strictEqual(sampleCall(undefined).lang, 'te-IN');
});
