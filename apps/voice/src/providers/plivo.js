'use strict';
// Plivo REST client: placing outbound calls and sending OTP SMS.
//
// Only the two endpoints this product needs, so there is nothing to audit
// beyond what is here. Auth is HTTP Basic with the auth id and token.
// Docs: https://www.plivo.com/docs/voice/api/call

// Overridable so the whole path up to the carrier can be exercised against a
// stand-in, the same way the speech endpoints are.
const BASE = process.env.PLIVO_API_BASE || 'https://api.plivo.com/v1/Account';

class PlivoError extends Error {
  constructor(message, status, body) {
    super(message); this.name = 'PlivoError'; this.status = status; this.body = body;
  }
}

class PlivoClient {
  constructor({ authId, authToken, fetchImpl = globalThis.fetch }) {
    if (!authId || !authToken) throw new Error('PLIVO_AUTH_ID and PLIVO_AUTH_TOKEN are required');
    this.authId = authId;
    this.authToken = authToken;
    this.fetch = fetchImpl;
  }

  get authHeader() {
    return `Basic ${Buffer.from(`${this.authId}:${this.authToken}`).toString('base64')}`;
  }

  async request(path, { method = 'POST', body, signal } = {}) {
    const res = await this.fetch(`${BASE}/${this.authId}/${path}`, {
      method,
      headers: { Authorization: this.authHeader, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
    const text = await res.text().catch(() => '');
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* keep raw */ }
    if (!res.ok) {
      throw new PlivoError(`Plivo ${path} ${res.status}`, res.status, parsed || text.slice(0, 300));
    }
    return parsed;
  }

  /**
   * Place an outbound call. `answerUrl` is fetched by Plivo when the callee
   * picks up and must return the <Stream> XML that opens the audio socket.
   */
  async placeCall({ from, to, answerUrl, answerMethod = 'GET', ringTimeout = 30, signal }) {
    const out = await this.request('Call/', {
      body: {
        from: from.replace(/^\+/, ''),   // Plivo expects bare digits
        to: to.replace(/^\+/, ''),
        answer_url: answerUrl,
        answer_method: answerMethod,
        ring_timeout: ringTimeout,
      },
      signal,
    });
    return { callUuid: (out && (out.request_uuid || out.call_uuid)) || null, raw: out };
  }

  /** Send an SMS. Used only for login codes. */
  async sendSms({ from, to, text, signal }) {
    const out = await this.request('Message/', {
      body: { src: from.replace(/^\+/, ''), dst: to.replace(/^\+/, ''), text },
      signal,
    });
    return { messageUuid: (out && out.message_uuid && out.message_uuid[0]) || null, raw: out };
  }
}

module.exports = { PlivoClient, PlivoError, BASE };
