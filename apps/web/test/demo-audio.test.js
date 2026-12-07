'use strict';
// The spoken demo must agree with the written one.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const sample = require('../../../packages/core/src/voice/sample-call');
const pages = require('../src/pages');

const DIR = path.join(__dirname, '..', 'public', 'demo-audio');
const manifestPath = path.join(DIR, 'manifest.json');
const has = fs.existsSync(manifestPath);
const manifest = has ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null;

test('the audio covers every turn of every language', { skip: !has && 'no audio generated' }, () => {
  for (const lang of sample.LANGS) {
    const clips = manifest[lang];
    const turns = sample.sampleCall(lang).turns;
    assert.ok(clips, `${lang} is missing from the manifest`);
    assert.strictEqual(clips.length, turns.length,
      `${lang} has ${clips.length} clips for ${turns.length} turns — rerun tools/make-demo-audio.js`);
    for (const clip of clips) {
      assert.ok(fs.existsSync(path.join(DIR, clip.file)), `${clip.file} is in the manifest but not on disk`);
      assert.ok(clip.ms > 500, `${clip.file} is suspiciously short at ${clip.ms}ms`);
    }
  }
});

test('the recordings say what the script says', { skip: !has && 'no audio generated' }, () => {
  // Without this, editing a line and forgetting to regenerate would leave the
  // page showing the new words while playing the old ones — the site telling
  // a visitor something different from what it plays them.
  for (const lang of sample.LANGS) {
    sample.sampleCall(lang).turns.forEach((turn, i) => {
      const sha = crypto.createHash('sha256').update(turn.text).digest('hex').slice(0, 16);
      assert.strictEqual(manifest[lang][i].sha, sha,
        `${lang} turn ${i} was re-worded since it was recorded — rerun tools/make-demo-audio.js`);
    });
  }
});

test('the agent speaks in the voice the product is configured to use', { skip: !has && 'no audio generated' }, () => {
  // A demo in a voice the product does not use is a misrepresentation.
  const configured = process.env.DEMO_VOICE_ID || 'priya';
  for (const lang of sample.LANGS) {
    sample.sampleCall(lang).turns.forEach((turn, i) => {
      if (turn.who !== 'agent') return;
      assert.strictEqual(manifest[lang][i].speaker, configured,
        `${lang} turn ${i} is the agent but was recorded as "${manifest[lang][i].speaker}"`);
    });
  }
  // and the caller must NOT be that voice, or both halves sound like one person
  const callers = new Set();
  for (const lang of sample.LANGS) {
    sample.sampleCall(lang).turns.forEach((turn, i) => {
      if (turn.who === 'caller') callers.add(manifest[lang][i].speaker);
    });
  }
  assert.ok(callers.size >= 1 && !callers.has(configured),
    `the caller is voiced by ${[...callers]}, which must differ from the agent`);
});

test('the page uses recorded durations, not the estimate', { skip: !has && 'no audio generated' }, () => {
  const html = pages.demo();
  const first = manifest['te-IN'][0];
  assert.ok(html.includes(`"ms":${first.ms}`), 'the embedded data should carry the recorded duration');
  assert.ok(html.includes(first.file), 'the embedded data should point at the recording');
  assert.ok(html.includes('Sound on'), 'there should be a sound control');
  assert.match(html, /no patient was recorded/,
    'the page must say the caller is not a real patient');
});
