'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { httpsBase, streamUrl } = require('../src/voice/endpoints');

test('a bare host gets https', () => {
  assert.strictEqual(httpsBase('vaanisetu-voice.onrender.com'), 'https://vaanisetu-voice.onrender.com');
  assert.strictEqual(httpsBase('vaanisetu-voice.onrender.com:443'), 'https://vaanisetu-voice.onrender.com:443');
});

test('a full https url is left alone', () => {
  assert.strictEqual(httpsBase('https://voice.vaanisetu.in'), 'https://voice.vaanisetu.in');
  assert.strictEqual(httpsBase('https://voice.vaanisetu.in/'), 'https://voice.vaanisetu.in');
});

test('the wss form of the same host is accepted', () => {
  // Both values sit on one settings page and are easy to swap. Pasting the
  // wrong one must not produce "https://wss://host".
  assert.strictEqual(httpsBase('wss://voice.vaanisetu.in'), 'https://voice.vaanisetu.in');
  assert.strictEqual(httpsBase('ws://localhost:8080', { insecure: true }), 'http://localhost:8080');
});

test('nothing in gives nothing out, so the caller can refuse to start', () => {
  assert.strictEqual(httpsBase(''), '');
  assert.strictEqual(httpsBase(undefined), '');
});

test('a bare host becomes a wss stream address', () => {
  assert.strictEqual(streamUrl('vaanisetu-voice.onrender.com'),
    'wss://vaanisetu-voice.onrender.com/stream');
});

test('the https form of the same host is accepted', () => {
  // This is the URL the hosting dashboard shows, so it is what gets pasted.
  assert.strictEqual(streamUrl('https://vaanisetu-voice.onrender.com'),
    'wss://vaanisetu-voice.onrender.com/stream');
  assert.strictEqual(streamUrl('http://localhost:8080'), 'ws://localhost:8080/stream');
});

test('the stream path is added once and only once', () => {
  assert.strictEqual(streamUrl('wss://voice.vaanisetu.in/stream'), 'wss://voice.vaanisetu.in/stream');
  assert.strictEqual(streamUrl('wss://voice.vaanisetu.in'), 'wss://voice.vaanisetu.in/stream');
  assert.strictEqual(streamUrl('wss://voice.vaanisetu.in/'), 'wss://voice.vaanisetu.in/stream');
});

test('with nothing set it falls back to the local port', () => {
  assert.strictEqual(streamUrl('', { port: 9090 }), 'wss://localhost:9090/stream');
});
