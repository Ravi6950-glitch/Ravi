'use strict';
// A real call, written out, so a clinic owner can read what the agent does
// before a single rupee or a single patient is involved.
//
// The phone demo needs a carrier account, a public host and KYC that takes
// days. This needs none of that, which is the point: it works the moment the
// site is up. It is not a transcript of one particular call — it is the script
// the agent follows, with the lines it really speaks.
//
// The first two turns are not written here. They are pulled from the same
// module the voice service reads at call time, so the demo cannot show an
// opening the agent has stopped saying.

const { DISCLOSURES, GREETINGS, LANG_NAMES, resolveLang } = require('./script');

const BUSINESS = {
  'te-IN': 'సన్‌రైజ్ డెంటల్',
  'hi-IN': 'सनराइज़ डेंटल',
  'en-IN': 'Sunrise Dental',
};

// The caller's half and the agent's replies. `en` is a plain-English gloss, so
// that someone who does not read the script can still follow what was agreed —
// a clinic owner in Hyderabad showing this to an investor in Bangalore.
const BODY = {
  'te-IN': [
    { who: 'caller', text: 'నాకు రేపు డాక్టర్ గారిని కలవాలి. సమయం ఉందా?',
      en: 'I need to see the doctor tomorrow. Is there a slot?' },
    { who: 'agent', text: 'ఖచ్చితంగా. రేపు ఉదయం పదకొండున్నరకి, లేదా సాయంత్రం ఆరు గంటలకి ఖాళీ ఉంది. ఏది మీకు అనుకూలం?',
      en: 'Certainly. Tomorrow at half past eleven in the morning, or six in the evening. Which suits you?' },
    { who: 'caller', text: 'సాయంత్రం ఆరు బాగుంటుంది.', en: 'Six in the evening is better.' },
    { who: 'agent', text: 'సరే. మీ పేరు చెప్పగలరా?', en: 'Of course. May I have your name?' },
    { who: 'caller', text: 'రమేష్ కుమార్.', en: 'Ramesh Kumar.' },
    { who: 'agent', text: 'ధన్యవాదాలు రమేష్ గారు. రేపు సాయంత్రం ఆరు గంటలకి బుక్ చేశాను. ఒక గంట ముందు మీకు మెసేజ్ వస్తుంది.',
      en: 'Thank you, Ramesh. I have booked six o’clock tomorrow evening. You will get a message an hour before.',
      tool: 'book_appointment' },
    { who: 'caller', text: 'దంతాల నొప్పి ఎక్కువగా ఉంది. ఏదైనా మందు వేసుకోవచ్చా?',
      en: 'The tooth is hurting a lot. Should I take something for it?' },
    { who: 'agent', text: 'నొప్పి గురించి నేను సలహా ఇవ్వలేను. మిమ్మల్ని మా సిబ్బందికి కలుపుతున్నాను.',
      en: 'I am not able to advise you about pain. I am putting you through to the clinic’s team.',
      tool: 'transfer_to_human' },
  ],
  'hi-IN': [
    { who: 'caller', text: 'मुझे कल डॉक्टर से मिलना है। कोई समय है?',
      en: 'I need to see the doctor tomorrow. Is there a slot?' },
    { who: 'agent', text: 'ज़रूर। कल सुबह साढ़े ग्यारह बजे या शाम छह बजे खाली है। आपको क्या ठीक रहेगा?',
      en: 'Certainly. Tomorrow at half past eleven in the morning, or six in the evening. Which suits you?' },
    { who: 'caller', text: 'शाम छह बजे ठीक है।', en: 'Six in the evening is fine.' },
    { who: 'agent', text: 'ठीक है। आपका नाम बता दीजिए?', en: 'Of course. May I have your name?' },
    { who: 'caller', text: 'रमेश कुमार।', en: 'Ramesh Kumar.' },
    { who: 'agent', text: 'धन्यवाद रमेश जी। कल शाम छह बजे का समय रख दिया है। एक घंटा पहले आपको संदेश आ जाएगा।',
      en: 'Thank you, Ramesh. I have kept six o’clock tomorrow evening for you. You will get a message an hour before.',
      tool: 'book_appointment' },
    { who: 'caller', text: 'दाँत में बहुत दर्द है। कोई दवा ले लूँ?',
      en: 'The tooth is hurting a lot. Should I take something for it?' },
    { who: 'agent', text: 'दर्द के बारे में मैं सलाह नहीं दे सकती। मैं आपको हमारी टीम से जोड़ रही हूँ।',
      en: 'I am not able to advise you about pain. I am putting you through to the clinic’s team.',
      tool: 'transfer_to_human' },
  ],
  'en-IN': [
    { who: 'caller', text: 'I need to see the doctor tomorrow. Is there a slot?' },
    { who: 'agent', text: 'Certainly. Tomorrow at half past eleven in the morning, or six in the evening. Which suits you?' },
    { who: 'caller', text: 'Six in the evening.' },
    { who: 'agent', text: 'Of course. May I have your name?' },
    { who: 'caller', text: 'Ramesh Kumar.' },
    { who: 'agent', text: 'Thank you, Ramesh. I have kept six o’clock tomorrow evening for you. You will get a message an hour before.',
      tool: 'book_appointment' },
    { who: 'caller', text: 'My tooth is hurting a lot. Should I take something for it?' },
    { who: 'agent', text: 'I am not able to advise you about pain. Let me put you through to the clinic’s team.',
      tool: 'transfer_to_human' },
  ],
};

// What the dashboard shows after each tool call. The agent does not narrate
// these; they are what the clinic sees happen.
const TOOL_RESULTS = {
  book_appointment: 'Appointment booked — Ramesh Kumar, tomorrow 6:00 pm',
  transfer_to_human: 'Call passed to your team, with everything said so far',
};

// Roughly how long each line takes to say, so a replay runs at the pace of a
// real conversation rather than a slideshow. Latin and the Indic scripts are
// not comparable by character count — an abugida packs a whole syllable into
// one character — so speech is estimated per script.
function speakingMs(text, lang) {
  const perChar = lang === 'en-IN' ? 62 : 118;
  return Math.max(900, Math.round(text.length * perChar));
}

/**
 * The whole call for one language, opening lines included.
 * Unknown tags fall back to Telugu, the same way the agent does.
 */
function sampleCall(tag) {
  const lang = resolveLang(tag);
  const turns = [
    { who: 'agent', text: DISCLOSURES[lang], note: 'disclosure' },
    { who: 'agent', text: GREETINGS[lang] },
    ...BODY[lang],
  ];
  return {
    lang,
    langName: LANG_NAMES[lang],
    business: BUSINESS[lang],
    turns: turns.map((t) => ({
      ...t,
      ms: speakingMs(t.text, lang),
      ...(t.tool ? { toolResult: TOOL_RESULTS[t.tool] } : {}),
    })),
  };
}

const LANGS = Object.keys(BODY);

module.exports = { sampleCall, LANGS, TOOL_RESULTS, BUSINESS, speakingMs };
