'use strict';
// The conversation model. Latency matters more than cleverness here: a smarter
// answer that arrives 1.5s late loses the call. Keep replies to one or two
// sentences and let the prompt, not the model size, do the work.

const DEFAULT_ENDPOINT = process.env.LLM_ENDPOINT || 'https://api.openai.com/v1/chat/completions';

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
   * @returns {Promise<{text:string, toolCalls:Array, ms:number}>}
   */
  async reply({ messages, signal, maxTokens = 120 }) {
    const started = Date.now();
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
      }),
      signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`LLM ${res.status}: ${body.slice(0, 300)}`);
    }
    const json = await res.json();
    const choice = json.choices && json.choices[0];
    const msg = (choice && choice.message) || {};
    return {
      text: (msg.content || '').trim(),
      toolCalls: msg.tool_calls || [],
      ms: Date.now() - started,
    };
  }
}

module.exports = { ConversationModel, buildSystemPrompt, TOOLS };
