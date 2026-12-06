'use strict';
// The conversation model. Latency matters more than cleverness here: a smarter
// answer that arrives 1.5s late loses the call. Keep replies to one or two
// sentences and let the prompt, not the model size, do the work.

const DEFAULT_ENDPOINT = process.env.LLM_ENDPOINT || 'https://api.openai.com/v1/chat/completions';

const { takeCompleteSentences } = require('../../../../packages/core/src/voice/speech');

// Tools the agent can call. Booking is the whole point of a clinic agent, so it
// is a real function call rather than something parsed out of free text.
const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'book_appointment',
      description: 'Book an appointment once the caller has agreed to a specific date and time.',
      parameters: {
        type: 'object',
        properties: {
          person_name: { type: 'string' },
          starts_at_iso: { type: 'string', description: 'ISO 8601 local time of the appointment' },
          notes: { type: 'string' },
        },
        required: ['person_name', 'starts_at_iso'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'transfer_to_human',
      description: 'Transfer the call to a person for anything medical, urgent, or a complaint.',
      parameters: {
        type: 'object',
        properties: { reason: { type: 'string' } },
        required: ['reason'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'end_call',
      description: 'End the call once the caller has what they need and has said goodbye.',
      parameters: { type: 'object', properties: { outcome: { type: 'string' } }, required: ['outcome'] },
    },
  },
];

/**
 * Build the system prompt. The disclosure and the language rule are injected
 * here rather than left to the workspace prompt, so a customer editing their
 * prompt cannot remove either.
 */
function buildSystemPrompt({ agent, businessName, nowIso }) {
  return [
    `You answer the phone for ${businessName}. Your name is ${agent.name}.`,
    '',
    'Rules you must always follow:',
    `- You already said: "${agent.disclosure}". Never deny being an AI if asked.`,
    `- Reply in the language the caller is speaking. They may mix ${agent.primary_lang} and English in one sentence; mirror how they speak rather than correcting them.`,
    '- Keep every reply to one or two short sentences. This is a phone call, not chat.',
    '- Never invent prices, availability, medical advice or a diagnosis.',
    '- If you do not know something, say so and offer to have a person call back.',
    '- For anything medical, urgent or a complaint, call transfer_to_human immediately.',
    '- Confirm the date and time out loud before calling book_appointment.',
    '',
    `Current time: ${nowIso}`,
    '',
    'About the business:',
    agent.system_prompt,
  ].join('\n');
}

class ConversationModel {
  constructor({ apiKey, model = 'gpt-4o-mini', endpoint = DEFAULT_ENDPOINT, fetchImpl = globalThis.fetch }) {
    this.apiKey = apiKey;
    this.model = model;
    this.endpoint = endpoint;
    this.fetch = fetchImpl;
  }

  /**
   * Ask for a reply.
   *
   * With `onSentence` the response is streamed and each complete sentence is
   * handed over the moment the model finishes it, so speech synthesis can
   * start before the model has written the rest. The model is the longest step
   * in a turn, so this is the difference between the caller waiting for the
   * whole reply and waiting for its first sentence.
   *
   * @param {{messages:Array, signal?:AbortSignal, maxTokens?:number,
   *          onSentence?:(s:string)=>void}} opts
   * @returns {Promise<{text:string, toolCalls:Array, ms:number, tail:string}>}
   *          `tail` is the part of `text` that was never handed to
   *          `onSentence` — everything, when not streaming.
   */
  async reply({ messages, signal, maxTokens = 120, onSentence = null }) {
    const started = Date.now();
    const stream = typeof onSentence === 'function';
    const res = await this.fetch(this.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: this.model,
        messages,
        tools: TOOLS,
        max_tokens: maxTokens,
        temperature: 0.3,
        ...(stream ? { stream: true } : {}),
      }),
      signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`LLM ${res.status}: ${body.slice(0, 300)}`);
    }

    if (!stream) {
      const json = await res.json();
      const msg = (json.choices && json.choices[0] && json.choices[0].message) || {};
      const text = (msg.content || '').trim();
      return { text, toolCalls: msg.tool_calls || [], ms: Date.now() - started, tail: text };
    }
    return { ...(await this.#consume(res, onSentence)), ms: Date.now() - started };
  }

  /**
   * Read a server-sent-event stream, emitting each finished sentence as it
   * lands. Tool calls arrive in fragments keyed by index and are only usable
   * once whole, so they are assembled and returned rather than streamed.
   */
  async #consume(res, onSentence) {
    let buffered = '';          // text received but not yet a whole sentence
    let full = '';              // everything the model wrote
    let frame = '';             // partial SSE frame across chunk boundaries
    const tools = [];

    const decoder = new TextDecoder();
    for await (const chunk of res.body) {
      frame += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
      const parts = frame.split('\n\n');
      frame = parts.pop();                        // keep the incomplete tail

      for (const part of parts) {
        for (const line of part.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;

          let delta;
          try {
            delta = JSON.parse(payload).choices[0].delta;
          } catch {
            continue;                             // a keep-alive or a frame we do not need
          }
          if (!delta) continue;

          if (delta.content) {
            full += delta.content;
            buffered += delta.content;
            const { sentences, rest } = takeCompleteSentences(buffered);
            buffered = rest;
            for (const sentence of sentences) onSentence(sentence);
          }
          for (const tc of delta.tool_calls || []) {
            const slot = (tools[tc.index] ||= { id: '', type: 'function', function: { name: '', arguments: '' } });
            if (tc.id) slot.id = tc.id;
            if (tc.function && tc.function.name) slot.function.name = tc.function.name;
            if (tc.function && tc.function.arguments) slot.function.arguments += tc.function.arguments;
          }
        }
      }
    }

    return { text: full.trim(), toolCalls: tools.filter(Boolean), tail: buffered.trim() };
  }
}

module.exports = { ConversationModel, buildSystemPrompt, TOOLS };
