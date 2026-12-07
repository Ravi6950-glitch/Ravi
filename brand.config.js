'use strict';
// EVERY piece of branding lives here. Change this one file and the whole
// product, storefront and policy pages re-label. Nothing else hardcodes a name.
//
// "Vaani Setu" is वाणी सेतु — vaani, the word Saraswati's own name gives to
// speech, and setu, a bridge. The bridge a patient's voice crosses to reach
// the clinic. Two words everywhere it is written out, one word in the domain.

module.exports = {
  name: process.env.BRAND_NAME || 'Vaani Setu',
  tagline: process.env.BRAND_TAGLINE || "Every call answered, in your patient's own language",
  domain: process.env.BRAND_DOMAIN || 'vaanisetu.in',
  supportEmail: process.env.BRAND_EMAIL || 'hello@vaanisetu.in',
  supportPhone: process.env.BRAND_PHONE || '+91 00000 00000',

  // Registered entity details. Razorpay activation and Indian consumer law both
  // require a real name and address on the site, so these must be filled in.
  legalEntity: process.env.BRAND_LEGAL_ENTITY || 'YOUR REGISTERED ENTITY NAME',
  address: process.env.BRAND_ADDRESS || 'YOUR REGISTERED ADDRESS, Hyderabad, Telangana, India',
  gstin: process.env.BRAND_GSTIN || '',

  // Written in the scripts the agent speaks, for the places the page shows the
  // brand to someone who is about to be spoken to in their own language.
  nameInScript: {
    'te-IN': 'వాణీ సేతు',
    'hi-IN': 'वाणी सेतु',
    'en-IN': 'Vaani Setu',
  },

  // The clock the customer lives in. Every "today" in the product is cut on
  // this zone, not on the server's. India is UTC+5:30, so a server running in
  // UTC rolls its date at 05:30 IST: a clinic opening its dashboard at 7am
  // would be shown a count that silently dropped the calls it took before
  // dawn. An IANA zone name, resolved by Postgres, so DST is not our problem.
  timezone: process.env.BRAND_TIMEZONE || 'Asia/Kolkata',

  // Three colours, each doing one job, drawn from things an Indian clinic
  // already has on its walls. Ink is every action and link; haldi is warmth and
  // ornament and never a control; clay marks what a missed call costs.
  // Each has a dark-mode counterpart, because the same hue at the same
  // lightness that reads as considered on paper reads as muddy on black.
  colors: {
    accent:     process.env.BRAND_ACCENT      || '#1b3a6b',   // indigo ink
    accentDark: process.env.BRAND_ACCENT_DARK || '#8fb4ef',
    warm:       process.env.BRAND_WARM        || '#c9821f',   // haldi
    warmDark:   process.env.BRAND_WARM_DARK   || '#e8a33d',
    clay:       process.env.BRAND_CLAY        || '#a8452c',   // terracotta
    clayDark:   process.env.BRAND_CLAY_DARK   || '#e0775c',
  },

  // Retail price card, in paise. Must stay above cost; see packages/core/src/billing.
  pricing: {
    tiers: [
      { id: 'spark', label: 'Spark', paisePerMinute: 350, best: 'Reminders and high call volumes' },
      { id: 'boost', label: 'Boost', paisePerMinute: 500, best: 'Telugu, Tamil and Kannada callers' },
      { id: 'elite', label: 'Elite', paisePerMinute: 680, best: 'Sales calls and premium brands' },
    ],
    numberPaisePerMonth: 79900,
    welcomeCoins: 20,
    plans: [
      { id: 'lite',    label: 'Lite',    pricePaise: 49900,   coins: 499,   numbers: 0 },
      { id: 'starter', label: 'Starter', pricePaise: 299900,  coins: 2300,  numbers: 1 },
      { id: 'growth',  label: 'Growth',  pricePaise: 699900,  coins: 5800,  numbers: 2 },
      { id: 'business',label: 'Business',pricePaise: 1499900, coins: 12500, numbers: 4 },
    ],
  },

  languages: ['Telugu', 'Hindi', 'English', 'Tamil', 'Kannada', 'Malayalam',
              'Marathi', 'Bengali', 'Gujarati', 'Punjabi', 'Odia'],
};
