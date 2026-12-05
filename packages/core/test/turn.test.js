'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { TurnDetector } = require('../src/voice/turn');

const FRAME = 20; // ms, matching a Plivo frame
function feed(td, { energy, ms }) {
  const results = [];
  for (let t = 0; t < ms; t += FRAME) {
    const r = td.push({ energy, durationMs: FRAME });
    if (r) results.push(r);
  }
  return results;
}

test('silence alone never triggers a turn', () => {
  const td = new TurnDetector();
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 5000 }), []);
});

test('speech then silence produces exactly one end_of_turn', () => {
  const td = new TurnDetector();
  assert.deepStrictEqual(feed(td, { energy: 0.2, ms: 1000 }), []);
  const out = feed(td, { energy: 0.001, ms: 1000 });
  assert.deepStrictEqual(out, ['end_of_turn']);
});

test('end_of_turn waits for the hangover and not longer', () => {
  const td = new TurnDetector({ silenceHangoverMs: 700 });
  feed(td, { energy: 0.2, ms: 600 });
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 660 }), [], 'must not fire early');
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 60 }), ['end_of_turn']);
});

test('a short click is not treated as a turn', () => {
  const td = new TurnDetector({ minSpeechMs: 180 });
  feed(td, { energy: 0.3, ms: 60 });       // 60ms blip
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 1200 }), []);
});

test('a pause inside a sentence does not end the turn', () => {
  const td = new TurnDetector({ silenceHangoverMs: 700 });
  feed(td, { energy: 0.2, ms: 500 });
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 400 }), [], 'mid-sentence pause');
  assert.deepStrictEqual(feed(td, { energy: 0.2, ms: 500 }), [], 'resumed speaking');
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 720 }), ['end_of_turn']);
});

test('caller talking over the agent raises barge_in', () => {
  const td = new TurnDetector({ bargeInSpeechMs: 240 });
  td.setAgentSpeaking(true);
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 1000 }), [], 'quiet line is not an interruption');
  const out = feed(td, { energy: 0.3, ms: 300 });
  assert.deepStrictEqual(out, ['barge_in']);
});

test('a brief cough does not barge in', () => {
  const td = new TurnDetector({ bargeInSpeechMs: 240 });
  td.setAgentSpeaking(true);
  assert.deepStrictEqual(feed(td, { energy: 0.3, ms: 100 }), []);
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 200 }), []);
});

test('no end_of_turn is emitted while the agent holds the floor', () => {
  const td = new TurnDetector();
  td.setAgentSpeaking(true);
  const out = feed(td, { energy: 0.001, ms: 3000 });
  assert.ok(!out.includes('end_of_turn'));
});

test('a caller who never stops is cut off at maxTurnMs', () => {
  const td = new TurnDetector({ maxTurnMs: 1000 });
  assert.deepStrictEqual(feed(td, { energy: 0.2, ms: 1000 }), ['end_of_turn']);
});

test('unbroken speech keeps flushing instead of stalling forever', () => {
  // A caller who monologues must still get periodic responses, so the
  // detector re-arms and fires once per maxTurnMs window.
  const td = new TurnDetector({ maxTurnMs: 1000 });
  const out = feed(td, { energy: 0.2, ms: 3000 });
  assert.strictEqual(out.length, 3, `expected 3 flushes, got ${out.length}`);
  assert.ok(out.every((r) => r === 'end_of_turn'));
});

test('detector is reusable across turns', () => {
  const td = new TurnDetector();
  for (let i = 0; i < 3; i++) {
    feed(td, { energy: 0.2, ms: 400 });
    assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 760 }), ['end_of_turn'], `turn ${i}`);
  }
});
