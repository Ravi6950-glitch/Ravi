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

// Signals that end or interrupt a turn. 'preflush' is neither: it commits
// audio to the transcriber without the agent saying anything, so tests about
// turn boundaries should not see it.
const turns = (td, frame) => feed(td, frame).filter((r) => r !== 'preflush');

test('silence alone never triggers a turn', () => {
  const td = new TurnDetector();
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 5000 }), []);
});

test('speech then silence produces exactly one end_of_turn', () => {
  const td = new TurnDetector();
  assert.deepStrictEqual(turns(td, { energy: 0.2, ms: 1000 }), []);
  const out = turns(td, { energy: 0.001, ms: 1000 });
  assert.deepStrictEqual(out, ['end_of_turn']);
});

test('end_of_turn waits for the hangover and not longer', () => {
  const td = new TurnDetector({ silenceHangoverMs: 700 });
  feed(td, { energy: 0.2, ms: 600 });
  assert.deepStrictEqual(turns(td, { energy: 0.001, ms: 660 }), [], 'must not fire early');
  assert.deepStrictEqual(turns(td, { energy: 0.001, ms: 60 }), ['end_of_turn']);
});

test('a short click is not treated as a turn', () => {
  const td = new TurnDetector({ minSpeechMs: 180 });
  feed(td, { energy: 0.3, ms: 60 });       // 60ms blip
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 1200 }), []);
});

test('a pause inside a sentence does not end the turn', () => {
  const td = new TurnDetector({ silenceHangoverMs: 700 });
  feed(td, { energy: 0.2, ms: 500 });
  assert.deepStrictEqual(turns(td, { energy: 0.001, ms: 400 }), [], 'mid-sentence pause');
  assert.deepStrictEqual(turns(td, { energy: 0.2, ms: 500 }), [], 'resumed speaking');
  assert.deepStrictEqual(turns(td, { energy: 0.001, ms: 720 }), ['end_of_turn']);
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
    assert.deepStrictEqual(turns(td, { energy: 0.001, ms: 760 }), ['end_of_turn'], `turn ${i}`);
  }
});

test('audio is committed to the transcriber during the hangover, not after it', () => {
  const td = new TurnDetector({ silenceHangoverMs: 700, preflushMs: 300 });
  feed(td, { energy: 0.2, ms: 500 });

  // Nothing at 280ms of silence.
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 280 }), []);
  // Committed once the pause looks real, with 400ms of hangover left for the
  // transcriber to answer in.
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 40 }), ['preflush']);
  // And not again while the same silence runs on.
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 340 }), []);
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 60 }), ['end_of_turn']);
});

test('a caller who carries on has the rest of their words committed too', () => {
  const td = new TurnDetector({ silenceHangoverMs: 700, preflushMs: 300 });
  feed(td, { energy: 0.2, ms: 400 });
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 320 }), ['preflush']);

  feed(td, { energy: 0.2, ms: 400 });                 // they were only thinking
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 320 }), ['preflush'],
    'the words after the pause would never reach the transcriber');
});

test('a click never commits audio, because it never started a turn', () => {
  const td = new TurnDetector({ minSpeechMs: 180, preflushMs: 300 });
  feed(td, { energy: 0.2, ms: 60 });                  // too short to be speech
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 1000 }), []);
});

test('the agent speaking is never interrupted by a commit', () => {
  const td = new TurnDetector({ preflushMs: 300 });
  td.setAgentSpeaking(true);
  assert.deepStrictEqual(feed(td, { energy: 0.001, ms: 2000 }), [],
    'silence while the agent speaks is not a caller pause');
});
