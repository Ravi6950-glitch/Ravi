'use strict';
// Renders the sample call to audio with the same engine the product speaks
// with, so the demo on the site is not an impression of the agent — it is the
// agent's actual voice saying the actual script.
//
// Run by hand, not at deploy time:
//   node tools/make-demo-audio.js
// The MP3s and the manifest are committed, so the site needs no TTS key and
// costs nothing per visitor, and the demo keeps working if Sarvam is down.
//
// Two voices. The agent is DEMO_VOICE_ID, the voice a patient would really
// hear. The caller is a different speaker, because one voice playing both
// halves of a conversation is unreadable — and the site says plainly that the
// caller is a stand-in, since no real patient was recorded.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const sample = require('../packages/core/src/voice/sample-call');

const OUT = path.join(__dirname, '..', 'apps', 'web', 'public', 'demo-audio');
const API = 'https://api.sarvam.ai/text-to-speech';
const MODEL = process.env.SARVAM_TTS_MODEL || 'bulbul:v3';
const AGENT_VOICE = process.env.DEMO_VOICE_ID || 'priya';
const CALLER_VOICE = process.env.DEMO_CALLER_VOICE_ID || 'aditya';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function speak(text, lang, speaker) {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, target_language_code: lang, speaker, model: MODEL }),
    });
    if (res.ok) {
      const body = await res.json();
      const b64 = (body.audios || [])[0];
      if (!b64) throw new Error('no audio in response');
      return Buffer.from(b64, 'base64');
    }
    // 429 and 5xx are worth waiting out; anything else is our mistake.
    if (res.status !== 429 && res.status < 500) {
      throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
    }
    await sleep(attempt * 1500);
  }
  throw new Error('gave up after 4 attempts');
}

function toMp3(wav, dest) {
  // 24 kHz mono at 48 kbps: speech, not music. Roughly seven times smaller
  // than the WAV with no audible loss on a phone speaker.
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', 'pipe:0',
    '-ac', '1', '-ar', '24000', '-b:a', '48k', dest], { input: wav });
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=nw=1:nk=1', dest]).toString().trim();
  return Math.round(parseFloat(out) * 1000);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const manifest = {};
  let made = 0, skipped = 0;

  for (const lang of sample.LANGS) {
    const call = sample.sampleCall(lang);
    manifest[lang] = [];
    for (const [i, turn] of call.turns.entries()) {
      const file = `${lang}-${String(i).padStart(2, '0')}.mp3`;
      const dest = path.join(OUT, file);
      const speaker = turn.who === 'agent' ? AGENT_VOICE : CALLER_VOICE;
      let ms;
      if (fs.existsSync(dest)) {
        ms = Math.round(parseFloat(execFileSync('ffprobe', ['-v', 'error',
          '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', dest]).toString()) * 1000);
        skipped += 1;
      } else {
        process.stdout.write(`  ${file}  ${turn.who.padEnd(6)} ${speaker.padEnd(7)} `);
        ms = toMp3(await speak(turn.text, lang, speaker), dest);
        console.log(`${(ms / 1000).toFixed(1)}s  ${fs.statSync(dest).size} bytes`);
        made += 1;
        await sleep(300);           // be gentle with the API
      }
      // The real duration replaces the character-count estimate: the written
      // demo now runs at exactly the pace of the spoken one.
      // The hash of the line that was actually spoken. If someone edits the
      // script and does not regenerate, the test suite catches it — otherwise
      // the page would show the new words while playing the old ones, which
      // is the site lying about what a caller hears.
      const sha = crypto.createHash('sha256').update(turn.text).digest('hex').slice(0, 16);
      manifest[lang].push({ file, ms, speaker, sha });
    }
  }

  fs.writeFileSync(path.join(OUT, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`\n${made} generated, ${skipped} already present. Manifest written.`);
})().catch((e) => { console.error('audio generation failed:', e.message); process.exitCode = 1; });
