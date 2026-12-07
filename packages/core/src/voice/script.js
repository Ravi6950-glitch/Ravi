'use strict';
// The fixed lines a call opens with, in each language the agent speaks.
//
// These live here rather than in the voice service because two things need the
// same words: the service, which speaks them, and the marketing site, which
// quotes them as a promise. Copying the text into the site is how the promise
// and the product drift apart — the page would go on claiming a disclosure the
// agent had stopped saying. One source, so the quote cannot go stale.

// The disclosure is the first thing a caller hears and the one line that has to
// land, so it is spoken in the language the rest of the call will be in. An
// English sentence in front of a Telugu greeting is the wrong way round: the
// person least likely to follow it is exactly the person it is there for.
const DISCLOSURES = {
  'te-IN': 'ఈ కాల్‌కి AI అసిస్టెంట్ సమాధానం ఇస్తుంది, రికార్డ్ కావచ్చు.',
  'hi-IN': 'इस कॉल का जवाब एक AI असिस्टेंट दे रहा है, और यह रिकॉर्ड हो सकती है।',
  'en-IN': 'This call is handled by an AI assistant and may be recorded.',
};

const GREETINGS = {
  'te-IN': 'నమస్కారం! నేను మీ AI రిసెప్షనిస్ట్‌ని. ఎలా సహాయపడగలను?',
  'hi-IN': 'नमस्ते! मैं आपकी AI रिसेप्शनिस्ट हूँ। मैं कैसे मदद कर सकती हूँ?',
  'en-IN': 'Hello! I am your AI receptionist. How can I help you today?',
};

// What a language tag is called in its own script, for showing a caller which
// line they would hear. A name in the language's own letters is recognisable to
// the person who speaks it; "Telugu" set in Latin is not.
const LANG_NAMES = {
  'te-IN': 'తెలుగు',
  'hi-IN': 'हिन्दी',
  'en-IN': 'English',
};

const DEFAULT_LANG = 'te-IN';

/** The tag if the agent speaks it, else the default. Never undefined. */
function resolveLang(tag) {
  return DISCLOSURES[tag] ? tag : DEFAULT_LANG;
}

function disclosure(tag) {
  return DISCLOSURES[resolveLang(tag)];
}

function greeting(tag) {
  return GREETINGS[resolveLang(tag)];
}

module.exports = {
  DISCLOSURES, GREETINGS, LANG_NAMES, DEFAULT_LANG,
  resolveLang, disclosure, greeting,
};
