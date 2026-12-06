'use strict';
// Turn-taking. This is what decides whether a call feels human.
//
// Two jobs:
//  1. End-of-turn: how long a caller must be silent before the agent replies.
//     Under ~500ms the agent talks over people mid-sentence; past ~1.2s callers
//     say "hello?" and the call collapses. The default sits in between.
//  2. Barge-in: if the caller starts talking while the agent is speaking, stop
//     sending audio immediately and clear what the carrier has buffered.
//
// It also marks the point where the caller has probably stopped but the
// hangover has not run out. Committing the audio to the transcriber there puts
// its round trip inside the hangover instead of after it, which is time the
// caller would otherwise spend waiting in silence. It is only a guess, so
// nothing is said on it; if the caller carries on, the next pause marks it
// again and the words are transcribed as a further segment.

const DEFAULTS = Object.freeze({
  speechThreshold: 0.02,       // RMS above this counts as speech
  silenceHangoverMs: 700,      // silence before end-of-turn
  preflushMs: 300,             // silence before committing audio to the transcriber
  minSpeechMs: 180,            // ignore clicks and line noise
  bargeInSpeechMs: 240,        // sustained speech needed to interrupt the agent
  maxTurnMs: 30000,            // force a turn if someone never stops
});

class TurnDetector {
  constructor(options = {}) {
    this.opts = { ...DEFAULTS, ...options };
    this.reset();
  }

  reset() {
    this.speechMs = 0;
    this.silenceMs = 0;
    this.turnMs = 0;
    this.inSpeech = false;
    this.agentSpeaking = false;
    this.preflushed = false;
  }

  /**
   * Safe to call on every frame: a repeat of the current state is a no-op.
   * Resetting the counters unconditionally would zero the barge-in timer each
   * frame, so the caller could never accumulate enough speech to interrupt.
   */
  setAgentSpeaking(v) {
    const next = !!v;
    if (next === this.agentSpeaking) return;
    this.agentSpeaking = next;
    this.speechMs = 0;
    this.silenceMs = 0;
    if (!next) { this.inSpeech = false; this.turnMs = 0; }
  }

  /**
   * Feed one frame. Returns one of:
   *   null           nothing to do
   *   'barge_in'     caller interrupted the agent; stop playback now
   *   'preflush'     caller has probably stopped; commit the audio so far
   *   'end_of_turn'  caller finished; run the model
   */
  push({ energy, durationMs }) {
    const o = this.opts;
    const isSpeech = energy >= o.speechThreshold;

    if (this.agentSpeaking) {
      // Only looking for an interruption here.
      if (isSpeech) {
        this.speechMs += durationMs;
        if (this.speechMs >= o.bargeInSpeechMs) { this.speechMs = 0; return 'barge_in'; }
      } else {
        this.speechMs = 0;
      }
      return null;
    }

    this.turnMs += durationMs;

    if (isSpeech) {
      this.speechMs += durationMs;
      this.silenceMs = 0;
      // Speech after a commit means more words are coming, so the next pause
      // has to commit again.
      this.preflushed = false;
      if (this.speechMs >= o.minSpeechMs) this.inSpeech = true;
    } else if (this.inSpeech) {
      this.silenceMs += durationMs;
      if (this.silenceMs >= o.silenceHangoverMs) {
        const had = this.speechMs >= o.minSpeechMs;
        this.reset();
        return had ? 'end_of_turn' : null;
      }
      if (!this.preflushed && this.silenceMs >= o.preflushMs
          && this.speechMs >= o.minSpeechMs) {
        this.preflushed = true;
        return 'preflush';
      }
    }

    if (this.inSpeech && this.turnMs >= o.maxTurnMs) { this.reset(); return 'end_of_turn'; }
    return null;
  }
}

module.exports = { TurnDetector, DEFAULTS };
