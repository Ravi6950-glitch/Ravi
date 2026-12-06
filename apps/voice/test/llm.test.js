'use strict';
// The model provider against a fake transport. What matters here is the
// streaming path: a sentence has to leave the parser the moment the model
// finishes it, because everything downstream waits on it.

const test = require('node:test');
const assert = require('node:assert');
const { ConversationModel } = require('../src/providers/llm');

/** Build a fetch that replays SSE frames, pausing between them. */
function sseFetch(frames, { gapMs = 0 } = {}) {
  return async () => ({
    ok: true,
    body: (async function* () {
      for (const f of frames) {
        if (gapMs) await new Promise((r) => setTimeout(r, gapMs));
        yield Buffer.from(f, 'utf8');
      }
    })(),
  });
}
const contentFrame = (s) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content: s } }] })}\n\n`;

const model = (fetchImpl) =>
  new ConversationModel({ apiKey: 'k', endpoint: 'http://x', fetchImpl });

test('a finished sentence is handed over before the rest of the reply arrives', async () => {
  const seen = [];
  const got = await model(sseFetch([
    contentFrame('Tuesday at eleven is free. '),
    contentFrame('I can book '),
    contentFrame('that now. '),
    contentFrame('Shall I?'),
    'data: [DONE]\n\n',
  ], { gapMs: 20 })).reply({
    messages: [],
    onSentence: (s) => seen.push({ s, at: Date.now() }),
  });

  assert.deepStrictEqual(seen.map((x) => x.s),
    ['Tuesday at eleven is free.', 'I can book that now.']);
  assert.ok(seen[0].at < seen[1].at, 'the first sentence waited for the second');
  // The closing sentence has no trailing space, so it cannot be recognised as
  // finished until the stream ends; it comes back as the tail.
  assert.strictEqual(got.tail, 'Shall I?');
  assert.strictEqual(got.text, 'Tuesday at eleven is free. I can book that now. Shall I?');
});

test('a sentence split across stream chunks is not emitted twice or truncated', async () => {
  const seen = [];
  const got = await model(sseFetch([
    contentFrame('Booked for Tues'),
    contentFrame('day. You will get an SMS. '),
    'data: [DONE]\n\n',
  ])).reply({ messages: [], onSentence: (s) => seen.push(s) });

  assert.deepStrictEqual(seen, ['Booked for Tuesday.', 'You will get an SMS.']);
  assert.strictEqual(got.tail, '');
});

test('an SSE frame split mid-JSON is buffered, not dropped', async () => {
  const whole = contentFrame('All set for Tuesday. ');
  const seen = [];
  await model(sseFetch([
    whole.slice(0, 22),                 // cuts inside the JSON payload
    whole.slice(22),
    'data: [DONE]\n\n',
  ])).reply({ messages: [], onSentence: (s) => seen.push(s) });

  assert.deepStrictEqual(seen, ['All set for Tuesday.'],
    'a reply arriving in small TCP segments was lost');
});

test('tool calls are assembled from their fragments and never streamed half-built', async () => {
  const frag = (index, part) =>
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index, ...part }] } }] })}\n\n`;

  const got = await model(sseFetch([
    frag(0, { id: 'call_1', function: { name: 'book_appointment', arguments: '{"person_na' } }),
    frag(0, { function: { arguments: 'me":"Lakshmi","starts_at_iso":"2026-12-08T11:00"}' } }),
    'data: [DONE]\n\n',
  ])).reply({ messages: [], onSentence: () => {} });

  assert.strictEqual(got.toolCalls.length, 1);
  assert.strictEqual(got.toolCalls[0].function.name, 'book_appointment');
  assert.deepStrictEqual(JSON.parse(got.toolCalls[0].function.arguments), {
    person_name: 'Lakshmi', starts_at_iso: '2026-12-08T11:00',
  });
});

test('keep-alives and unparseable frames do not abort the reply', async () => {
  const seen = [];
  const got = await model(sseFetch([
    ': ping\n\n',
    'data: {"not":"a choice"}\n\n',
    'data: \n\n',
    contentFrame('Yes, we are open till eight. '),
    'data: [DONE]\n\n',
  ])).reply({ messages: [], onSentence: (s) => seen.push(s) });

  assert.deepStrictEqual(seen, ['Yes, we are open till eight.']);
  assert.strictEqual(got.text, 'Yes, we are open till eight.');
});

test('without onSentence the provider does not ask for a stream', async () => {
  let body = null;
  const got = await model(async (_url, opts) => {
    body = JSON.parse(opts.body);
    return {
      ok: true,
      async json() {
        return { choices: [{ message: { content: 'We are open till eight.' } }] };
      },
    };
  }).reply({ messages: [] });

  assert.strictEqual(body.stream, undefined, 'asked for a stream with nowhere to send it');
  assert.strictEqual(got.text, 'We are open till eight.');
  assert.strictEqual(got.tail, 'We are open till eight.',
    'a non-streaming reply is entirely unsaid, so the whole of it is the tail');
});

test('an error status is reported with its body, not swallowed into silence', async () => {
  await assert.rejects(
    () => model(async () => ({ ok: false, status: 429, async text() { return 'slow down'; } }))
      .reply({ messages: [], onSentence: () => {} }),
    /LLM 429: slow down/,
  );
});
