'use strict';
// Splitting a reply into the pieces that get spoken.
//
// Speech synthesis is requested one sentence at a time so the first one can
// reach the caller while the rest of the reply is still being produced. This
// lives in core, not in the bridge, because the model provider needs the same
// rule to decide when a streamed reply has produced a complete sentence.

// Sentence enders across the scripts this product speaks: the Latin stops and
// the Indic danda. A fragment shorter than this is not worth a round trip of
// its own, so it is carried into the next chunk. The floor is counted in
// characters and has to stay low: an abugida writes a whole syllable as one
// character, so a complete Telugu or Hindi sentence is often 10-15 characters,
// and a Latin-calibrated floor would merge every reply back into one chunk.
const MIN_CHUNK_CHARS = 8;
const SENTENCE_END = /([.!?।॥]+["’”)\]]*\s+)/;

/**
 * Split a finished reply into pieces to speak in order. Punctuation stays with
 * the sentence it ends, so the voice keeps its intonation.
 *
 * @param {string} text
 * @returns {string[]}
 */
function splitForSpeech(text) {
  const pieces = String(text).split(SENTENCE_END).filter((p) => p !== undefined && p !== '');
  const out = [];
  let buf = '';
  for (const piece of pieces) {
    buf += piece;
    if (SENTENCE_END.test(piece) && buf.trim().length >= MIN_CHUNK_CHARS) {
      out.push(buf.trim());
      buf = '';
    }
  }
  if (buf.trim()) {
    // A short tail would be a round trip for a word or two; say it with the
    // sentence before it instead.
    if (out.length && buf.trim().length < MIN_CHUNK_CHARS) out[out.length - 1] += ' ' + buf.trim();
    else out.push(buf.trim());
  }
  return out.length ? out : [String(text).trim()];
}

/**
 * Pull complete sentences off the front of text that is still being written.
 * Unlike splitForSpeech this never emits an unterminated fragment: the model
 * may not have finished the sentence yet.
 *
 * @param {string} buffered  everything received so far and not yet emitted
 * @returns {{sentences: string[], rest: string}}
 */
function takeCompleteSentences(buffered) {
  const sentences = [];
  let rest = buffered;
  for (;;) {
    const m = SENTENCE_END.exec(rest);
    if (!m) break;
    const cut = m.index + m[0].length;
    const candidate = rest.slice(0, cut);
    if (candidate.trim().length < MIN_CHUNK_CHARS) break;   // wait for more
    sentences.push(candidate.trim());
    rest = rest.slice(cut);
  }
  return { sentences, rest };
}

module.exports = { splitForSpeech, takeCompleteSentences, MIN_CHUNK_CHARS };
