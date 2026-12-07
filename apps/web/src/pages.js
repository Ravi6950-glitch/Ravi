'use strict';
// Server-rendered pages. No build step, no framework: this deploys to any Node
// host in one command, which is the point for a fast launch.

const brand = require('../../../brand.config');
const script = require('../../../packages/core/src/voice/script');
const sample = require('../../../packages/core/src/voice/sample-call');
const { sampleCall } = sample;

// Plan prices are whole rupees and read better without decimals; a balance or
// a charge is an amount of money on a bill, so it keeps its paise. Formatting
// 48650 paise as "486.5" is the one thing a billing column must not do.
const rupees = (paise) => (paise / 100).toLocaleString('en-IN', {
  minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
  maximumFractionDigits: 2,
});

// Everything rendered below is our own copy, but the transcript is text that
// gets edited often and the dashboard renders names a customer typed. One
// escaper, used everywhere text goes into markup, costs nothing and removes
// the whole class of mistake.
const esc = (value) => String(value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const money = (paise) => (paise / 100).toLocaleString('en-IN', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});

// This renders on the server, so without an explicit zone it formats in the
// container's clock — which is UTC in most hosting. The stat tiles above the
// table already cut "today" on the customer's zone, so a UTC table would put
// yesterday's date next to calls the tiles just counted as today.
const callTime = (ts) => new Date(ts).toLocaleString('en-IN', {
  timeZone: brand.timezone,
  dateStyle: 'medium',
  timeStyle: 'short',
});

// Two ornaments, drawn rather than photographed. A kolam begins as a grid of
// dots (pulli) before a line is ever drawn through them, so a dot grid is the
// quietest possible way to say where this product is from. A jaali is the
// pierced stone lattice in every old Indian building: it divides a space
// without closing it, which is exactly what a section divider does.
//
// Both are inline SVG or gradients rather than images, so they take the theme's
// colours, stay crisp at any size, cost no network request, and cannot fail to
// load on a slow connection in a clinic.
const jaali = (id = 'j') => `<svg class="jaali" aria-hidden="true" focusable="false">
  <defs>
    <pattern id="${id}" width="40" height="40" patternUnits="userSpaceOnUse">
      <g fill="none" stroke="var(--warm)" stroke-width="1" opacity=".55">
        <circle cx="0" cy="0" r="20"/><circle cx="40" cy="0" r="20"/>
        <circle cx="0" cy="40" r="20"/><circle cx="40" cy="40" r="20"/>
        <circle cx="20" cy="20" r="20"/>
      </g>
    </pattern>
    <linearGradient id="${id}f" x1="0" x2="1">
      <stop offset="0" stop-color="#fff" stop-opacity="0"/>
      <stop offset=".3" stop-color="#fff" stop-opacity="1"/>
      <stop offset=".7" stop-color="#fff" stop-opacity="1"/>
      <stop offset="1" stop-color="#fff" stop-opacity="0"/>
    </linearGradient>
    <mask id="${id}m"><rect width="100%" height="100%" fill="url(#${id}f)"/></mask>
  </defs>
  <rect width="100%" height="100%" fill="url(#${id})" mask="url(#${id}m)"/>
</svg>`;

const layout = ({ title, body, description = brand.tagline }) => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Inter:wght@400;500;600&family=Noto+Sans+Devanagari:wght@400;500;600&family=Noto+Sans+Telugu:wght@400;500;600&display=swap">
<style>
/* Three colours, each with one job. Ink is every action and every link. Haldi
   is warmth and ornament and is never a control — nothing clickable is yellow.
   Clay appears once, on the figure that says what a missed call costs, because
   that is the one number meant to sting. Everything else is paper and type. */
:root{
  --bg:#fbf7f0;--surface:#fff;--sunken:#f3ece1;--fg:#1c1714;--muted:#6e6158;
  --line:#e6dccc;--line-soft:#f0e8db;
  --ink:${brand.colors.accent};--ink-on:#fff;--ink-wash:#edf1f8;
  --warm:${brand.colors.warm};--warm-wash:#fbf1de;
  --clay:${brand.colors.clay};
  --good:#2f6b45;--warn:#8a5a10;--bad:#a8302a;
  --dot:rgba(201,130,31,.34);
  --r:10px;--r-sm:6px;
  --fd:'Fraunces','Noto Sans Devanagari','Noto Sans Telugu',Georgia,serif;
  --fb:'Inter','Noto Sans Devanagari','Noto Sans Telugu',system-ui,-apple-system,sans-serif;
  --gap:clamp(3.5rem,7vw,6.5rem);
}
@media(prefers-color-scheme:dark){:root{
  --bg:#15110d;--surface:#1d1813;--sunken:#241e18;--fg:#f3ebe0;--muted:#a6978a;
  --line:#332a22;--line-soft:#251f19;
  --ink:${brand.colors.accentDark};--ink-on:#0c1526;--ink-wash:#17202e;
  --warm:${brand.colors.warmDark};--warm-wash:#241b10;
  --clay:${brand.colors.clayDark};
  --good:#63c08c;--warn:#ddb253;--bad:#ef8e8e;
  --dot:rgba(232,163,61,.24);
  color-scheme:dark;
}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);
  font:400 17px/1.68 var(--fb);-webkit-font-smoothing:antialiased}
.wrap{max-width:1080px;margin:0 auto;padding-left:max(22px,env(safe-area-inset-left,0px));
  padding-right:max(22px,env(safe-area-inset-right,0px))}
.narrow{max-width:760px}
a{color:var(--ink);text-underline-offset:.18em}

/* A warm serif for anything said out loud, a plain sans for everything the
   reader is meant to scan. The serif is what carries the feeling; the sans
   keeps the prices and the policy pages sober. */
h1,h2,h3{font-family:var(--fd);margin:0 0 .6rem;text-wrap:balance;font-weight:600;
  letter-spacing:-.012em;font-variation-settings:"SOFT" 0,"WONK" 0}
h1{font-size:clamp(2.2rem,5vw,3.6rem);line-height:1.06;letter-spacing:-.018em}
h2{font-size:clamp(1.55rem,3.2vw,2.3rem);line-height:1.15}
h3{font-size:1.1rem;line-height:1.35;letter-spacing:-.004em}
p{margin:0 0 1.05rem;max-width:66ch}
.lede{font-size:clamp(1.1rem,1.8vw,1.28rem);line-height:1.58;color:var(--muted);max-width:54ch}
.eyebrow{font-family:var(--fb);font-size:.74rem;font-weight:600;letter-spacing:.13em;
  text-transform:uppercase;color:var(--warm);margin:0 0 .9rem;display:flex;
  align-items:center;gap:.55rem}
/* A single kolam loop, as a mark before a section's name. */
.eyebrow:before{content:"";width:.95rem;height:.95rem;flex:none;
  background:radial-gradient(circle at 50% 50%,var(--warm) 1.7px,transparent 2px),
             radial-gradient(circle at 15% 15%,var(--warm) 1.1px,transparent 1.5px),
             radial-gradient(circle at 85% 15%,var(--warm) 1.1px,transparent 1.5px),
             radial-gradient(circle at 15% 85%,var(--warm) 1.1px,transparent 1.5px),
             radial-gradient(circle at 85% 85%,var(--warm) 1.1px,transparent 1.5px)}
.num{font-variant-numeric:tabular-nums;font-feature-settings:"tnum" 1}

/* Chrome */
nav{border-bottom:1px solid var(--line);background:color-mix(in srgb,var(--bg) 86%,transparent);
  position:sticky;top:0;z-index:20;backdrop-filter:saturate(1.3) blur(10px)}
nav .wrap{display:flex;align-items:center;gap:1.5rem;padding-block:.9rem;flex-wrap:wrap}
.logo{font-family:var(--fd);font-weight:600;font-size:1.22rem;letter-spacing:-.015em;
  text-decoration:none;color:var(--fg);display:flex;align-items:baseline;gap:.5rem}
.logo i{font-style:normal;font-size:.78rem;font-family:var(--fb);color:var(--warm);
  font-weight:500;letter-spacing:0}
nav a.nl{color:var(--muted);text-decoration:none;font-size:.92rem;font-weight:500}
nav a.nl:hover{color:var(--fg)}
.spacer{flex:1}
.btn{display:inline-block;background:var(--ink);color:var(--ink-on);
  padding:.74rem 1.35rem;border-radius:var(--r-sm);text-decoration:none;font-weight:600;
  font-size:.95rem;border:1px solid transparent;cursor:pointer;font-family:var(--fb);
  line-height:1.3;transition:opacity .15s}
.btn:hover{opacity:.9}
.btn.ghost{background:transparent;color:var(--fg);border-color:var(--line)}
.btn.ghost:hover{border-color:var(--warm);opacity:1}
.btn:disabled{opacity:.5;cursor:default}

/* Rhythm */
section{padding-block:var(--gap);position:relative}
section+section{border-top:1px solid var(--line-soft)}
.hero{padding-block:clamp(3rem,7vw,5.5rem) var(--gap);
  background-image:radial-gradient(circle,var(--dot) 1.3px,transparent 1.4px);
  background-size:24px 24px;background-position:12px 12px;border-top:0}
section.top{padding-block:clamp(2.2rem,4.5vw,3.4rem) var(--gap)}
.row{display:flex;gap:.75rem;flex-wrap:wrap;margin-top:1.9rem;align-items:center}

/* The jaali band. A lattice divides a space without closing it. */
.jaali{display:block;width:100%;height:54px;color:var(--warm)}
.band{padding:0;border:0;margin:0;line-height:0}

/* The first word a caller hears, in the scripts they hear it in. */
.namaste{font-family:var(--fd);font-size:clamp(1.05rem,2vw,1.3rem);color:var(--warm);
  margin:0 0 1.1rem;display:flex;flex-wrap:wrap;gap:.3rem .85rem;align-items:baseline}
.namaste span:not(:last-child):after{content:"\\00b7";margin-left:.85rem;color:var(--line);
  font-family:var(--fb)}

/* Figures read as evidence: large, quiet, aligned. */
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));
  gap:1px;margin-top:3rem;background:var(--line);border:1px solid var(--line);
  border-radius:var(--r);overflow:hidden}
.stat{background:var(--surface);padding:1.45rem 1.3rem;min-width:0}
.stat b{display:block;font-family:var(--fd);font-size:1.95rem;line-height:1.05;
  font-weight:600;letter-spacing:-.015em;font-variant-numeric:tabular-nums;margin-bottom:.3rem}
.stat span{font-size:.85rem;color:var(--muted);line-height:1.4;display:block}
.langs{display:flex;flex-wrap:wrap;gap:.45rem;margin-top:1.7rem}
.langs span{background:var(--surface);border:1px solid var(--line);border-radius:99px;
  padding:.28rem .82rem;font-size:.82rem;color:var(--muted)}

.grid3{display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:1.15rem}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);
  padding:1.65rem;min-width:0}
.card h3{margin-bottom:.45rem}
.card p{font-size:.95rem;color:var(--muted);margin:0;max-width:none}
.card .ico{display:block;width:30px;height:30px;color:var(--warm);margin-bottom:.9rem}
.tier{border-top:2px solid var(--warm)}
.price{font-family:var(--fd);font-size:2.15rem;line-height:1;margin:.35rem 0;
  font-weight:600;font-variant-numeric:tabular-nums}
.price small{font-size:.8rem;color:var(--muted);font-family:var(--fb);font-weight:400}
ul.ticks{list-style:none;padding:0;margin:1rem 0 0;font-size:.92rem}
ul.ticks li{padding-left:1.4rem;position:relative;margin-bottom:.4rem;color:var(--muted)}
ul.ticks li:before{content:"";position:absolute;left:0;top:.6em;width:.42rem;height:.42rem;
  border-radius:50%;background:var(--warm)}

/* Forms */
.calc{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);
  padding:1.7rem}
.calc label{display:block;font-size:.86rem;color:var(--muted);margin:1.1rem 0 .3rem;font-weight:500}
.calc label:first-of-type{margin-top:0}
.calc input,.calc select{width:100%;padding:.7rem .82rem;border:1px solid var(--line);
  border-radius:var(--r-sm);background:var(--bg);color:var(--fg);font:inherit;
  font-variant-numeric:tabular-nums;accent-color:var(--ink)}
.calc input:focus,.calc select:focus{outline:2px solid var(--ink);outline-offset:1px;border-color:transparent}
.out{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:1.2rem;
  margin-top:1.7rem;padding-top:1.4rem;border-top:1px solid var(--line)}
.out div b{display:block;font-family:var(--fd);font-size:1.7rem;line-height:1.1;
  font-weight:600;font-variant-numeric:tabular-nums}
.out div span{font-size:.82rem;color:var(--muted)}
.out div:first-child b{color:var(--clay)}

/* Tables read as records. */
table{width:100%;border-collapse:collapse;font-size:.93rem}
th,td{text-align:left;padding:.7rem .7rem;border-bottom:1px solid var(--line-soft)}
th{font-size:.72rem;text-transform:uppercase;letter-spacing:.09em;color:var(--muted);
  font-weight:600;border-bottom-color:var(--line)}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
.scroll{overflow-x:auto}.scroll table{min-width:580px}
.pill{display:inline-block;font-size:.73rem;font-weight:600;padding:.16rem .55rem;
  border-radius:3px;background:var(--sunken);color:var(--muted)}
.pill.good{color:var(--good)}.pill.warn{color:var(--warn)}

.note{background:var(--warm-wash);border:1px solid var(--line);border-left:2px solid var(--warm);
  padding:1rem 1.2rem;border-radius:0 var(--r-sm) var(--r-sm) 0;font-size:.93rem;margin:1.4rem 0}
.note p:last-child{margin-bottom:0}

/* The line the caller actually hears, quoted verbatim. */
.says{display:grid;gap:1px;background:var(--line);border:1px solid var(--line);
  border-radius:var(--r);overflow:hidden;margin-top:1.8rem}
.says div{background:var(--surface);padding:1.25rem 1.4rem}
.says dfn{display:block;font-style:normal;font-size:.74rem;font-weight:600;
  letter-spacing:.1em;text-transform:uppercase;color:var(--warm);margin-bottom:.5rem}
.says q{font-size:1.04rem;line-height:1.6;quotes:"\\201C" "\\201D"}

/* The text demo: a call written out, played at the pace it is spoken. */
.conv{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);
  overflow:hidden;margin-top:1.6rem}
.conv-top{display:flex;align-items:center;gap:.7rem;flex-wrap:wrap;
  padding:.85rem 1.1rem;border-bottom:1px solid var(--line);background:var(--sunken)}
.conv-top b{font-family:var(--fd);font-weight:600;font-size:.98rem}
.conv-top .who{font-size:.8rem;color:var(--muted)}
.tabs{display:flex;gap:.3rem;margin-left:auto;flex-wrap:wrap}
.tabs button{font:600 .82rem/1 var(--fb);padding:.42rem .72rem;border-radius:99px;
  border:1px solid var(--line);background:transparent;color:var(--muted);cursor:pointer}
.tabs button[aria-pressed="true"]{background:var(--ink);border-color:var(--ink);color:var(--ink-on)}
.log{padding:1.2rem 1.1rem;display:flex;flex-direction:column;gap:.85rem;
  min-height:300px;max-height:460px;overflow-y:auto;scroll-behavior:smooth}
.turn{max-width:min(80%,34rem);padding:.72rem .95rem;border-radius:var(--r);
  border:1px solid var(--line);font-size:.97rem;line-height:1.55}
.turn.agent{align-self:flex-start;background:var(--ink-wash);border-color:transparent}
.turn.caller{align-self:flex-end;background:var(--sunken);border-color:transparent}
.turn .en{display:block;margin-top:.4rem;font-size:.84rem;color:var(--muted);font-style:italic}
.turn .tag{display:block;font-size:.66rem;font-weight:700;letter-spacing:.12em;
  text-transform:uppercase;color:var(--warm);margin-bottom:.35rem}
.ev{align-self:center;text-align:center;font-size:.8rem;color:var(--good);font-weight:600;
  background:var(--surface);border:1px dashed var(--line);border-radius:99px;padding:.3rem .95rem}
.typing{align-self:flex-start;display:flex;gap:.28rem;padding:.8rem .95rem}
.typing i{width:.4rem;height:.4rem;border-radius:50%;background:var(--muted);
  animation:bob 1.1s infinite ease-in-out}
.typing i:nth-child(2){animation-delay:.16s}.typing i:nth-child(3){animation-delay:.32s}
@keyframes bob{0%,60%,100%{opacity:.25;transform:translateY(0)}30%{opacity:.9;transform:translateY(-3px)}}
@media(prefers-reduced-motion:reduce){.typing i{animation:none;opacity:.5}.log{scroll-behavior:auto}}
.conv-foot{display:flex;gap:.7rem;align-items:center;flex-wrap:wrap;
  padding:.85rem 1.1rem;border-top:1px solid var(--line);background:var(--sunken)}
.conv-foot .fine{margin:0}
/* The sound toggle reads as a state, not an action, so it carries the haldi
   dot when it is on and goes quiet when it is off. */
.conv-foot .snd[aria-pressed="true"]:before{content:"";width:.5rem;height:.5rem;
  border-radius:50%;background:var(--warm);display:inline-block;margin-right:.45rem;
  vertical-align:middle}
.conv-foot .snd[aria-pressed="false"]{color:var(--muted)}

.prose{max-width:68ch}.prose h2{margin-top:2.4rem}
.mt{margin-top:2.7rem}
.fine{font-size:.88rem;color:var(--muted)}
.form{max-width:520px}
.msg{margin:.95rem 0 0;font-size:.9rem;color:var(--muted);min-height:1.3em}
.msg.err{color:var(--bad)}
.msg.ok{color:var(--good)}
.check{display:flex;gap:.65rem;align-items:flex-start;margin-top:1.2rem;cursor:pointer;
  font-size:.89rem;line-height:1.45;color:var(--fg)}
.check input{width:auto;margin-top:.3rem;flex:none}

footer{padding-block:3rem;color:var(--muted);font-size:.88rem;border-top:1px solid var(--line);
  background:var(--sunken)}
footer a{color:var(--muted)}
footer p{max-width:none}
@media(max-width:560px){
  body{font-size:16px}
  .stats{grid-template-columns:1fr 1fr}
  .turn{max-width:92%}
}
</style></head><body>
<nav><div class="wrap">
  <a class="logo" href="/">${brand.name}<i>${brand.nameInScript['te-IN']}</i></a>
  <a class="nl" href="/#how">How it works</a>
  <a class="nl" href="/demo">Demo</a>
  <a class="nl" href="/pricing">Pricing</a>
  <a class="nl" href="/trust">Trust</a>
  <a class="nl" href="/dashboard">Dashboard</a>
  <span class="spacer"></span>
  <a class="btn" href="/signup">Start free</a>
</div></nav>
${body}
<footer><div class="wrap">
  <p><strong>${brand.name}</strong> &mdash; ${brand.tagline}.</p>
  <p>
    <a href="/terms">Terms</a> &middot;
    <a href="/privacy">Privacy</a> &middot;
    <a href="/refunds">Refunds and cancellation</a> &middot;
    <a href="/trust">Trust and security</a>
  </p>
  <p>${brand.legalEntity}${brand.gstin ? ` &middot; GSTIN ${brand.gstin}` : ''}<br>${brand.address}</p>
  <p>Contact: ${brand.supportEmail} &middot; Prices in coins. 1 coin = &#8377;1.</p>
</div></footer></body></html>`;

// ---------------------------------------------------------------- text demo

/**
 * A whole call, written out and replayed at the pace it is spoken.
 *
 * The phone demo needs a carrier account and KYC that takes days. This needs
 * nothing, so it works the moment the site is up — and it is the only part of
 * the site where a visitor sees the agent refuse to give medical advice, which
 * is the thing a doctor most wants to know.
 *
 * One function, used by both the landing page and /demo, so the two can never
 * show different conversations.
 */
// The server-side twin of turnNode() in the player below. The two have to
// agree, so the no-script transcript looks like the played one; the test suite
// checks that both carry the same turns.
function turnsMarkup(call) {
  return call.turns.map((t) => {
    const tag = t.note === 'disclosure'
      ? '<span class="tag">Said before anything else</span>' : '';
    const gloss = t.en ? `<span class="en" lang="en">${esc(t.en)}</span>` : '';
    const ev = t.toolResult ? `<div class="ev">${esc(t.toolResult)}</div>` : '';
    return `<div class="turn ${esc(t.who)}" lang="${esc(call.lang)}">`
      + `${tag}${esc(t.text)}${gloss}</div>${ev}`;
  }).join('\n');
}

// Real durations and filenames for the spoken demo, written by
// tools/make-demo-audio.js. Absent in a checkout that has not generated them:
// the demo then plays silently on the estimated timings, which is how it
// behaved before there was any audio at all.
let AUDIO = null;
try {
  // eslint-disable-next-line global-require
  AUDIO = require('../public/demo-audio/manifest.json');
} catch { AUDIO = null; }

function conversationDemo({ id = 'conv' } = {}) {
  const calls = {};
  for (const lang of sample.LANGS) {
    const call = sampleCall(lang);
    const clips = AUDIO && AUDIO[lang];
    if (clips && clips.length === call.turns.length) {
      // The recording is the truth about how long a line takes to say, so it
      // replaces the character-count estimate for both the written and the
      // spoken demo. They now run at exactly the same pace.
      call.turns = call.turns.map((t, i) => ({
        ...t, ms: clips[i].ms, audio: `/demo-audio/${clips[i].file}`,
      }));
    }
    calls[lang] = call;
  }

  // Embedded as data rather than markup: the player writes each turn out one
  // at a time, so the page cannot show the ending before the beginning.
  // "<" is escaped so that nothing inside the script data can close this tag.
  const data = JSON.stringify(calls).replace(/</g, '\\u003c');

  const tabs = sample.LANGS.map((lang, i) =>
    `<button type="button" data-lang="${lang}" aria-pressed="${i === 0 ? 'true' : 'false'}"
       lang="${lang}">${calls[lang].langName}</button>`).join('');

  // The call is written into the markup, not only into the data above. A
  // visitor with scripting off, a slow phone that has not run the script yet,
  // a search engine and a link preview all get the whole transcript. The
  // player clears this before it animates, so nobody sees it twice.
  const served = turnsMarkup(calls[script.DEFAULT_LANG]);

  return `
<div class="conv" id="${id}">
  <div class="conv-top">
    <b>${calls['te-IN'].business}</b>
    <span class="who">incoming call &middot; 7:42 pm</span>
    <div class="tabs" role="group" aria-label="Language">${tabs}</div>
  </div>
  <div class="log" id="${id}-log" role="log" aria-live="polite" aria-busy="false">${served}</div>
  <div class="conv-foot">
    <button class="btn" type="button" id="${id}-play">Play the call</button>
    <button class="btn ghost" type="button" id="${id}-all">Show it all at once</button>
    ${AUDIO ? `<button class="btn ghost snd" type="button" id="${id}-snd"
      aria-pressed="true">Sound on</button>` : ''}
    <span class="fine" id="${id}-state">The whole call. Nothing is hidden.</span>
  </div>
</div>
${AUDIO ? `<p class="fine voices">You are hearing the receptionist's real
  voice — the same one your patients would. The caller is a second synthetic
  voice reading the script: no patient was recorded.</p>` : ''}
<script>
(function(){
  var CALLS = ${data};
  var root  = document.getElementById(${JSON.stringify(id)});
  var log   = document.getElementById(${JSON.stringify(id + '-log')});
  var play  = document.getElementById(${JSON.stringify(id + '-play')});
  var all   = document.getElementById(${JSON.stringify(id + '-all')});
  var state = document.getElementById(${JSON.stringify(id + '-state')});
  var lang = 'te-IN', run = 0, timer = null;
  var snd   = document.getElementById(${JSON.stringify(id + '-snd')});

  // One element reused for every line. Created once, from a click, so the
  // browser counts it as user-initiated and will let it play.
  var audio = snd ? new Audio() : null;
  if (audio) { audio.preload = 'auto'; }
  var sound = !!audio;
  // While a line is being spoken this holds the one function that moves the
  // call on. Muting has to call it, because muting tears down the 'ended'
  // handler that would otherwise have done so — without this the demo sits
  // silent until the watchdog fires, which reads as a hang.
  var advance = null;

  // Someone who has asked their system for less motion wants the content, not
  // the performance: they get the whole call at once and no typing dots.
  var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function el(tag, cls, text){
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function turnNode(t){
    var n = el('div', 'turn ' + t.who);
    n.lang = lang;
    if (t.note === 'disclosure') n.appendChild(el('span','tag','Said before anything else'));
    n.appendChild(document.createTextNode(t.text));
    if (t.en) { var g = el('span','en',t.en); g.lang = 'en'; n.appendChild(g); }
    return n;
  }
  function clear(){ while (log.firstChild) log.removeChild(log.firstChild); }
  function hush(){
    // Abandoning a run must silence it too, or the old line keeps talking
    // over the new one after a language switch or "Show it all at once".
    advance = null;
    if (!audio) return;
    audio.onended = null; audio.onerror = null;
    try { audio.pause(); } catch (e) {}
    audio.removeAttribute('src');
  }
  function toBottom(){ log.scrollTop = log.scrollHeight; }

  function showAll(){
    run++; clearTimeout(timer); hush(); clear();
    CALLS[lang].turns.forEach(function(t){
      log.appendChild(turnNode(t));
      if (t.toolResult) log.appendChild(el('div','ev',t.toolResult));
    });
    log.setAttribute('aria-busy','false');
    state.textContent = 'The whole call. Nothing is hidden.';
    play.disabled = false;
    // To the top, not the bottom. The panel is taller than it is deep, so
    // scrolling to the end would open the call on the transfer to a human —
    // showing the visitor how it finishes before they know how it starts.
    log.scrollTop = 0;
  }

  function playCall(){
    // Reduced motion means no animated typing dots — it does not mean no
    // call. Short-circuiting to showAll() here would have made "Play the
    // call" produce silence for these visitors, which reads as broken. They
    // get the same sequence, just without the dots; "Show it all at once" is
    // still there for anyone who wants the transcript immediately.
    if (still && !sound) return showAll();
    var mine = ++run, turns = CALLS[lang].turns, i = 0;
    clearTimeout(timer); hush(); clear();
    play.disabled = true;
    log.setAttribute('aria-busy','true');
    state.textContent = 'Playing at the speed it is spoken\\u2026';

    function next(){
      if (mine !== run) return;
      if (i >= turns.length){
        log.setAttribute('aria-busy','false');
        state.textContent = 'That is the whole call \\u2014 about a minute.';
        play.disabled = false;
        return;
      }
      var t = turns[i++];
      // The agent pauses to think before it speaks; the caller does not.
      var think = (t.who === 'agent' && !still) ? el('div','typing') : null;
      if (think){
        think.appendChild(el('i')); think.appendChild(el('i')); think.appendChild(el('i'));
        log.appendChild(think); toBottom();
      }
      timer = setTimeout(function(){
        if (mine !== run) return;
        if (think) log.removeChild(think);
        log.appendChild(turnNode(t));
        if (t.toolResult) log.appendChild(el('div','ev',t.toolResult));
        toBottom();
        // With sound on, the next line waits for this one to finish being
        // spoken, so the transcript can never run ahead of the voice. With
        // sound off, or if the clip will not play, the recorded duration is
        // used instead and the pacing is identical.
        if (sound && audio && t.audio){
          var done = false;
          var go = function(){
            if (done || mine !== run) return;
            done = true;
            advance = null;
            audio.onended = null; audio.onerror = null;
            timer = setTimeout(next, 260);
          };
          advance = go;
          audio.onended = go;
          audio.onerror = go;
          audio.src = t.audio;
          var p = audio.play();
          if (p && p.catch) p.catch(function(){
            // Autoplay refused, or the file is missing: carry on silently
            // rather than stopping the demo in the middle of a call.
            sound = false;
            if (snd){ snd.setAttribute('aria-pressed','false'); snd.textContent = 'Sound off'; }
            go();
          });
          // A clip that never fires either event must not strand the player.
          timer = setTimeout(go, t.ms + 2500);
        } else {
          timer = setTimeout(next, Math.min(2600, t.ms));
        }
      }, think ? 650 : 220);
    }
    next();
  }

  root.querySelector('.tabs').addEventListener('click', function(e){
    var b = e.target.closest('button[data-lang]');
    if (!b) return;
    lang = b.getAttribute('data-lang');
    root.querySelectorAll('.tabs button').forEach(function(x){
      x.setAttribute('aria-pressed', String(x === b));
    });
    root.querySelector('.conv-top b').textContent = CALLS[lang].business;
    showAll();
  });
  play.addEventListener('click', playCall);
  if (snd) snd.addEventListener('click', function(){
    sound = !sound;
    snd.setAttribute('aria-pressed', String(sound));
    snd.textContent = sound ? 'Sound on' : 'Sound off';
    // Turning it off mid-call stops the current line at once; the written
    // demo keeps going on the recorded timings.
    // Grab it before hush(), which clears it.
    if (!sound){ var go = advance; hush(); if (go) go(); }
  });
  all.addEventListener('click', showAll);

  // Start on the whole thing, so the page is useful before anyone clicks and
  // so a reader who never presses play still sees what the agent says.
  showAll();
})();
</script>`;
}

// ---------------------------------------------------------------- landing

function landing() {
  const t = brand.pricing.tiers;
  // Quoted from the module the voice service reads at call time, so the page
  // cannot promise a line the agent has stopped saying.
  const says = Object.keys(script.DISCLOSURES).map((tag) => `<div>
      <dfn>${script.LANG_NAMES[tag]}</dfn>
      <q lang="${tag}">${script.DISCLOSURES[tag]}</q>
    </div>`).join('');
  const body = `
<section class="hero"><div class="wrap">
  <p class="namaste">${Object.keys(script.GREETINGS).map((tag) =>
    `<span lang="${tag}">${script.GREETINGS[tag].split('!')[0].split('।')[0].trim()}</span>`).join('')}</p>
  <h1>Answer every call.<br>In the language your patients speak.</h1>
  <p class="lede">${brand.name} gives your clinic an AI receptionist that picks up day and night,
  books appointments, and hands anything urgent straight to your team.</p>
  <div class="row">
    <a class="btn" href="/signup">Start free with ${brand.pricing.welcomeCoins} coins</a>
    <a class="btn ghost" href="/demo">Hear it call you</a>
  </div>
  <div class="langs">${brand.languages.map((l) => `<span>${l}</span>`).join('')}</div>
  <div class="stats">
    <div class="stat"><b class="num">${brand.languages.length}</b><span>Indian languages, one number</span></div>
    <div class="stat"><b>24/7</b><span>Picks up day and night</span></div>
    <div class="stat"><b class="num">&#8377;0</b><span>For a call nobody answers</span></div>
    <div class="stat"><b class="num">&#8377;${(t[0].paisePerMinute / 100).toFixed(2)}</b><span>Per answered minute, from</span></div>
  </div>
</div></section>

<section><div class="wrap">
  <p class="eyebrow">What your patient hears first</p>
  <h2>It says it is an AI before it says anything else</h2>
  <p>Word for word, in the language the rest of the call will be held in. This line is part of
  the call itself, not a prompt you can edit, so nobody can remove it by accident.</p>
  <div class="says">${says}</div>
</div></section>

${jaali('a')}

<section><div class="wrap">
  <p class="eyebrow">Try it now</p>
  <h2>A whole call, before you give us a phone number</h2>
  <p>This is the script the agent follows, in the language you pick. It books the
  appointment, and then it refuses to answer a question about pain &mdash; which is the
  part most doctors want to see.</p>
  ${conversationDemo({ id: 'home-conv' })}
  <div class="row"><a class="btn ghost" href="/demo">Have it ring your phone instead</a></div>
</div></section>

<section><div class="wrap">
  <p class="eyebrow">The arithmetic</p>
  <h2>What a missed call costs you</h2>
  <p>Put in your own numbers. Every figure below is worked out from what you enter, not from an
  average of somebody else's clinic.</p>
  <div class="calc">
    <label for="missed">Calls you miss or return late, each week</label>
    <input id="missed" type="number" min="0" value="25">
    <label for="convert">Share that would have become patients (%)</label>
    <input id="convert" type="number" min="0" max="100" value="10">
    <label for="value">What one patient is worth to you (&#8377;)</label>
    <input id="value" type="number" min="0" value="5000">
    <div class="out">
      <div><b id="lost" class="num">&#8377;0</b><span>Walking away each month</span></div>
      <div><b id="cost" class="num">&#8377;0</b><span>Cost to answer them all</span></div>
      <div><b id="ratio" class="num">0&times;</b><span>Return on that spend</span></div>
    </div>
  </div>
  <div class="note">An estimate, not a promise. It assumes about two minutes of talk per call
  at &#8377;${(t[1].paisePerMinute / 100).toFixed(2)} a minute on ${t[1].label}, and that you would
  have reached everyone who called.</div>
</div></section>

<section id="how"><div class="wrap">
  <p class="eyebrow">Setup</p>
  <h2>Live in three steps</h2>
  <div class="grid3">
    <div class="card"><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a7 7 0 0 1-7 7H8l-5 3 1.4-4.2A7 7 0 0 1 10 5h4a7 7 0 0 1 7 7Z"/><path d="M8.5 10.5h7M8.5 14h4"/></svg><h3>Describe the job</h3>
      <p>Tell it in plain words who it is speaking to and what to ask. Nothing to code,
      no scripts to draw out.</p></div>
    <div class="card"><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.6h2"/><path d="M19.5 8.5a4.5 4.5 0 0 1 0 7M21.8 6a8 8 0 0 1 0 12"/></svg><h3>Test it on yourself</h3>
      <p>Talk to your own receptionist first. Fix anything you do not like before a patient hears it.</p></div>
    <div class="card"><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h13"/><path d="m12 7.5 4.5 4.5L12 16.5"/><circle cx="19.5" cy="12" r="2.2"/></svg><h3>Point your number at it</h3>
      <p>Every call then appears in your dashboard with a recording, a transcript and a summary.</p></div>
  </div>
</div></section>

<section><div class="wrap">
  <p class="eyebrow">Control</p>
  <h2>Nothing happens that you did not allow</h2>
  <div class="grid3">
    <div class="card"><h3>A person can step in</h3>
      <p>Anything medical, urgent or a complaint goes to your team with a summary attached, so the
      caller never has to start again.</p></div>
    <div class="card"><h3>No medical advice</h3>
      <p>The agent books, reschedules, answers hours and directions. It does not diagnose and does
      not advise on treatment.</p></div>
    <div class="card"><h3>Calls at the right time</h3>
      <p>Outbound calls go only to people who agreed, scrubbed against Do Not Disturb, inside the
      hours you set.</p></div>
    <div class="card"><h3>Delete anyone's data</h3>
      <p>Remove a person's details and recordings on request. Their number joins a suppression list
      that survives future uploads.</p></div>
  </div>
  <div class="row"><a class="btn ghost" href="/trust">How this is handled, in detail</a></div>
</div></section>

${jaali('c')}

<section><div class="wrap">
  <p class="eyebrow">Price</p>
  <h2>You pay for answered minutes</h2>
  <p>Plans from &#8377;${rupees(brand.pricing.plans[0].pricePaise)} a month. A call that rings out,
  goes busy or fails costs nothing.</p>
  <div class="grid3">
    ${t.map((x) => `<div class="card tier">
      <h3>${x.label}</h3>
      <div class="price">&#8377;${(x.paisePerMinute / 100).toFixed(2)} <small>/ answered minute</small></div>
      <p>${x.best}</p>
      <ul class="ticks"><li>All ${brand.languages.length} languages</li>
      <li>Recordings, transcripts and summaries</li>
      <li>Unanswered calls are free</li></ul>
    </div>`).join('')}
  </div>
  <div class="row"><a class="btn" href="/pricing">See full pricing</a></div>
</div></section>

<script>
(function(){
  var tierPaise = ${t[1].paisePerMinute};
  var els = ['missed','convert','value'].map(function(id){return document.getElementById(id)});
  function render(){
    var missedWeek = Math.max(0, Number(els[0].value) || 0);
    var pct        = Math.min(100, Math.max(0, Number(els[1].value) || 0));
    var worth      = Math.max(0, Number(els[2].value) || 0);
    var callsMonth = missedWeek * 52 / 12;
    var lost       = callsMonth * (pct/100) * worth;
    var cost       = callsMonth * 2 * (tierPaise/100);   // 2 minutes per call
    var fmt = function(n){ return '₹' + Math.round(n).toLocaleString('en-IN'); };
    document.getElementById('lost').textContent  = fmt(lost);
    document.getElementById('cost').textContent  = fmt(cost);
    document.getElementById('ratio').textContent = (cost > 0 ? (lost/cost).toFixed(1) : '0') + '×';
  }
  els.forEach(function(e){ e.addEventListener('input', render); });
  render();
})();
</script>`;
  return layout({ title: `${brand.name} — ${brand.tagline}`, body });
}

// ---------------------------------------------------------------- pricing

function pricing() {
  const { tiers, plans, numberPaisePerMonth, welcomeCoins } = brand.pricing;
  const body = `
<section class="top"><div class="wrap">
  <h1>Pricing</h1>
  <p class="lede">You pay for answered minutes only. No setup fee, no contract, nothing auto-debited.</p>
  <div class="row">
    <span class="pill good">${welcomeCoins} free coins to try</span>
    <span class="pill good">Unanswered calls cost nothing</span>
    <span class="pill good">Coins do not expire</span>
  </div>

  <h2 class="mt">Monthly plans</h2>
  <div class="scroll"><table>
    <thead><tr><th>Plan</th><th class="n">Price</th><th class="n">Coins</th><th class="n">Numbers</th><th class="n">Approx. minutes on ${tiers[1].label}</th></tr></thead>
    <tbody>${plans.map((p) => `<tr>
      <td><strong>${p.label}</strong></td>
      <td class="n">&#8377;${rupees(p.pricePaise)}</td>
      <td class="n">${p.coins.toLocaleString('en-IN')}</td>
      <td class="n">${p.numbers}</td>
      <td class="n">${Math.floor((p.coins * 100) / tiers[1].paisePerMinute).toLocaleString('en-IN')}</td>
    </tr>`).join('')}</tbody>
  </table></div>
  <p class="fine">A plan's price becomes coins for calls and covers its
  numbers for 30 days. Unused coins stay in your account.</p>

  <h2 class="mt">Price per minute</h2>
  <div class="grid3">
    ${tiers.map((x) => `<div class="card tier"><h3>${x.label}</h3>
      <div class="price">&#8377;${(x.paisePerMinute / 100).toFixed(2)} <small>/ answered minute</small></div>
      <p>Best for: ${x.best}</p></div>`).join('')}
  </div>

  <h2 class="mt">Everything on the bill</h2>
  <div class="scroll"><table>
    <tbody>
      <tr><td>Answered minutes</td><td class="n">&#8377;${(tiers[0].paisePerMinute / 100).toFixed(2)} to &#8377;${(tiers[2].paisePerMinute / 100).toFixed(2)} / min</td></tr>
      <tr><td>Phone number, includes one line</td><td class="n">&#8377;${rupees(numberPaisePerMonth)} / month</td></tr>
      <tr><td>Unanswered, busy and failed calls</td><td class="n">Free</td></tr>
      <tr><td>Welcome coins on signup</td><td class="n">${welcomeCoins} free</td></tr>
    </tbody>
  </table></div>
  <div class="note">Answered time is billed in 30-second blocks, rounded up. Any tax is shown
  before you pay. Pay by UPI, card or net banking.</div>
  <div class="row"><a class="btn" href="/signup">Start free</a></div>
</div></section>`;
  return layout({ title: `Pricing — ${brand.name}`, body });
}

// ---------------------------------------------------------------- dashboard

function dashboard({ balancePaise = 0, calls = [], stats = {} }) {
  const body = `
<section class="top"><div class="wrap">
  <h1>Today</h1>
  <div class="stats">
    <div class="stat" data-stat="total"><b class="num">${stats.total || 0}</b><span>Calls today</span></div>
    <div class="stat" data-stat="booked"><b class="num">${stats.booked || 0}</b><span>Appointments booked</span></div>
    <div class="stat" data-stat="handoff"><b class="num">${stats.handoff || 0}</b><span>Passed to your team</span></div>
    <div class="stat" data-stat="balance"><b class="num">&#8377;${money(balancePaise)}</b><span>Coin balance</span></div>
  </div>
  ${balancePaise < 10000 ? `<div class="note"><strong>Low balance.</strong>
    New calls stop when the balance will not cover a minute. <a href="/recharge">Add coins</a>.</div>` : ''}

  <h2 class="mt">Recent calls</h2>
  ${calls.length === 0 ? `<div class="card"><h3>No calls yet</h3>
    <p>Once your number is pointed at ${brand.name}, every call appears here with a recording,
    a transcript and what was agreed.</p></div>` : `<div class="scroll"><table>
    <thead><tr><th>When</th><th>From</th><th>Language</th><th>Outcome</th>
      <th class="n">Answered</th><th class="n">Charged</th></tr></thead>
    <tbody>${calls.map((c) => `<tr>
      <td>${callTime(c.created_at)}</td>
      <td>${c.from_e164}</td>
      <td>${c.detected_lang || '&mdash;'}</td>
      <td><span class="pill ${c.outcome === 'booked' ? 'good' : c.outcome === 'handoff' ? 'warn' : ''}">${c.outcome || c.status}</span></td>
      <td class="n">${c.answered_seconds}s</td>
      <td class="n">${Number(c.billed_paise) === 0 ? 'Free' : '&#8377;' + money(c.billed_paise)}</td>
    </tr>`).join('')}</tbody></table></div>`}
</div></section>`;
  return layout({ title: `Dashboard — ${brand.name}`, body });
}

// ---------------------------------------------------------------- demo

function demo() {
  const body = `
<section class="top"><div class="wrap">
  <p class="eyebrow">Demo</p>
  <h1>Read the call, or have it ring you</h1>
  <p class="lede">The same agent your patients would reach. Read it here in a few
  seconds, or put in your number and let it call you.</p>
  ${conversationDemo({ id: 'demo-conv' })}
</div></section>

${jaali('b')}

<section><div class="wrap">
  <p class="eyebrow">On the phone</p>
  <h2>Have it ring you</h2>
  <p class="lede">One call, about a minute, in the language you choose.</p>

  <div class="calc form">
    <form id="demoForm" autocomplete="on">
      <label for="dphone">Your mobile number</label>
      <input id="dphone" name="phone" type="tel" inputmode="numeric"
             placeholder="98765 43210" autocomplete="tel" required>

      <label for="dbiz">Your business name</label>
      <input id="dbiz" name="business" type="text" placeholder="Sunrise Clinic" maxlength="60">

      <label for="dlang">Language</label>
      <select id="dlang" name="language">
        <option value="te-IN">Telugu</option>
        <option value="hi-IN">Hindi</option>
        <option value="en-IN">English</option>
      </select>

      <label class="check">
        <input id="down" name="own" type="checkbox" required>
        <span>This is my own number and I am asking to be called.</span>
      </label>

      <div class="row"><button class="btn" type="submit" id="dbtn">Call me now</button></div>
      <p id="dmsg" class="msg" role="status" aria-live="polite"></p>
    </form>
  </div>

  <div class="note">We use your number only to place this call and to stop the same
  number being called repeatedly. It is not added to any marketing list. The call
  opens by saying it is an AI and may be recorded &mdash; the same line you can read above.
  If the form says calling is not switched on, the carrier account is not live yet;
  the written call above is the whole script either way.</div>
</div></section>

<script>
(function(){
  var f=document.getElementById('demoForm'),
      m=document.getElementById('dmsg'),
      b=document.getElementById('dbtn');
  function say(t,c){ m.textContent=t; m.className = 'msg' + (c ? ' ' + c : ''); }
  f.addEventListener('submit', function(e){
    e.preventDefault();
    if(!document.getElementById('down').checked){ say('Please confirm this is your own number.','err'); return; }
    b.disabled=true; say('Placing the call…');
    fetch('/api/demo/call',{
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({
        phone: document.getElementById('dphone').value,
        business: document.getElementById('dbiz').value,
        language: document.getElementById('dlang').value,
        own: true
      })
    }).then(function(r){ return r.json().then(function(j){ return {s:r.status,j:j}; }); })
      .then(function(res){
        if(res.s===200 && res.j.ok){ say('Calling you now. It should ring within a few seconds.','ok'); }
        else { say(res.j.error || 'Could not place the call.','err'); b.disabled=false; }
      })
      .catch(function(){ say('Network problem. Please try again.','err'); b.disabled=false; });
  });
})();
</script>`;
  return layout({ title: `Hear it call you — ${brand.name}`, body,
    description: `Get a live demo call from ${brand.name} in Telugu, Hindi or English.` });
}

// ---------------------------------------------------------------- signup

function signup() {
  const body = `
<section class="top"><div class="wrap">
  <h1>Start free</h1>
  <p class="lede">Sign in with your mobile number. New accounts get
  ${brand.pricing.welcomeCoins} coins to make test calls. No card needed.</p>

  <div class="calc form">
    <form id="step1">
      <label for="sphone">Mobile number</label>
      <input id="sphone" name="phone" type="tel" inputmode="numeric"
             placeholder="98765 43210" autocomplete="tel" required>
      <label for="sbiz">Business name</label>
      <input id="sbiz" name="business" type="text" placeholder="Sunrise Clinic" maxlength="60">
      <div class="row"><button class="btn" type="submit" id="sbtn">Send code</button></div>
    </form>

    <form id="step2" hidden>
      <label for="scode">Six-digit code</label>
      <input id="scode" name="code" type="text" inputmode="numeric" pattern="[0-9]{6}"
             maxlength="6" autocomplete="one-time-code" placeholder="123456" required>
      <div class="row">
        <button class="btn" type="submit" id="vbtn">Sign in</button>
        <button class="btn ghost" type="button" id="backbtn">Change number</button>
      </div>
    </form>

    <p id="smsg" class="msg" role="status" aria-live="polite"></p>
  </div>
</div></section>

<script>
(function(){
  var s1=document.getElementById('step1'), s2=document.getElementById('step2'),
      m=document.getElementById('smsg'), sb=document.getElementById('sbtn'),
      vb=document.getElementById('vbtn');
  function say(t,c){ m.textContent=t; m.className = 'msg' + (c ? ' ' + c : ''); }
  function post(url,data){
    return fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
      .then(function(r){ return r.json().then(function(j){ return {s:r.status,j:j}; }); });
  }
  s1.addEventListener('submit', function(e){
    e.preventDefault(); sb.disabled=true; say('Sending code…');
    post('/api/auth/otp/send',{phone:document.getElementById('sphone').value})
      .then(function(res){
        sb.disabled=false;
        if(res.s===200 && res.j.ok){
          s1.hidden=true; s2.hidden=false;
          say('Code sent to ' + res.j.phone + '. It expires in five minutes.','ok');
          document.getElementById('scode').focus();
        } else { say(res.j.error || 'Could not send the code.','err'); }
      }).catch(function(){ sb.disabled=false; say('Network problem. Please try again.','err'); });
  });
  s2.addEventListener('submit', function(e){
    e.preventDefault(); vb.disabled=true; say('Checking…');
    post('/api/auth/otp/verify',{
      phone:document.getElementById('sphone').value,
      code:document.getElementById('scode').value,
      business:document.getElementById('sbiz').value
    }).then(function(res){
      vb.disabled=false;
      if(res.s===200 && res.j.ok){ say('Signed in. Taking you to your dashboard…','ok');
        window.location.href='/dashboard'; }
      else { say(res.j.error || 'Could not sign you in.','err'); }
    }).catch(function(){ vb.disabled=false; say('Network problem. Please try again.','err'); });
  });
  document.getElementById('backbtn').addEventListener('click', function(){
    s2.hidden=true; s1.hidden=false; say('');
  });
})();
</script>`;
  return layout({ title: `Start free — ${brand.name}`, body });
}

// ---------------------------------------------------------------- policies

// Razorpay will not activate an account without these live, and they are also
// where the DPDP Act obligations are actually discharged.
function policy(kind) {
  const docs = {
    terms: { title: 'Terms and conditions', html: `
      <h1>Terms and conditions</h1>
      <p>These terms govern your use of ${brand.name}, operated by ${brand.legalEntity}, ${brand.address}.</p>
      <h2>The service</h2>
      <p>${brand.name} makes and answers telephone calls on your behalf using an automated voice agent.
      You remain the sender of every call placed on your instruction and remain responsible for having
      a lawful basis to contact each person.</p>
      <h2>Your obligations</h2>
      <p>You must hold valid consent for promotional calls, honour Do Not Disturb registration, keep to
      permitted calling hours, and comply with TRAI regulations including DLT registration where it applies.
      You must not use the service for anything unlawful, deceptive, or to impersonate a person.</p>
      <h2>Coins and billing</h2>
      <p>Coins are prepaid credit. One coin equals one rupee. Answered call time is billed in 30-second
      blocks, rounded up. Unanswered, busy and failed calls are not charged. Phone numbers are billed
      monthly in advance.</p>
      <h2>Availability</h2>
      <p>We depend on telecom carriers and speech providers and do not guarantee uninterrupted service.</p>
      <h2>Liability</h2>
      <p>Our aggregate liability is limited to the amount you paid us in the three months before the claim.</p>
      <h2>Contact</h2><p>${brand.supportEmail}</p>` },

    privacy: { title: 'Privacy policy', html: `
      <h1>Privacy policy</h1>
      <p>${brand.legalEntity} operates ${brand.name}. This explains what we handle and why.</p>
      <h2>What we process</h2>
      <p>Account details you give us. Phone numbers you upload or that call you. Call audio,
      recordings, transcripts and summaries. Payment records from our payment processor.</p>
      <h2>Why</h2>
      <p>To place and answer calls you ask for, to bill you accurately, to show you what happened on
      each call, and to meet legal and regulatory obligations.</p>
      <h2>Roles</h2>
      <p>For calls you instruct, you are the data fiduciary and we process on your behalf as a data
      processor. You are responsible for the lawful basis of contacting each person.</p>
      <h2>Call recording</h2>
      <p>Every call opens by stating that it is handled by an AI assistant and may be recorded.</p>
      <h2>Retention</h2>
      <p>Recordings and transcripts are kept for 90 days by default, then deleted. Billing records are
      kept as long as tax law requires.</p>
      <h2>Your rights</h2>
      <p>Write to ${brand.supportEmail} to access, correct or erase personal data. On an erasure request
      we delete the person's details and recordings and add the number to a permanent suppression list
      so it is never called again.</p>
      <h2>Sharing</h2>
      <p>We share data only with the carriers, speech providers and payment processor needed to run the
      service, and where law requires.</p>` },

    refunds: { title: 'Refund and cancellation', html: `
      <h1>Refund and cancellation</h1>
      <h2>No contract</h2>
      <p>There is no lock-in. Stop whenever you like. Nothing is auto-debited; you add coins when you choose.</p>
      <h2>Coins</h2>
      <p>Coins do not expire while your workspace is open. If you close your workspace, unused paid
      coins are refunded to the original payment method within 7 working days. Free promotional coins
      are not refundable.</p>
      <h2>Phone numbers</h2>
      <p>Number rental is billed monthly in advance and is not refundable for a part month. Your first
      payment covers only the days remaining in the month you buy it.</p>
      <h2>Billing errors</h2>
      <p>If you believe a call was billed incorrectly, write to ${brand.supportEmail} within 30 days with
      the call reference. Where we agree, we credit the coins back.</p>
      <h2>How to ask</h2><p>Email ${brand.supportEmail} from your account address.</p>` },

    trust: { title: 'Trust and security', html: `
      <h1>Trust and security</h1>
      <p>You are handing us your patients' phone calls. Here is exactly how that is handled.</p>
      <h2>Disclosure on every call</h2>
      <p>Each call opens by stating it is handled by an AI assistant and may be recorded. This is a
      fixed part of the call, not an editable prompt, so it cannot be removed by mistake.</p>
      <h2>A person is always reachable</h2>
      <p>Anything medical, urgent or a complaint is transferred to your team with a summary, so the
      caller never repeats themselves. The agent never gives medical advice or a diagnosis.</p>
      <h2>Consent and calling hours</h2>
      <p>Promotional outbound calls go only to numbers with recorded consent, are scrubbed against Do
      Not Disturb registration, and run only inside the hours you set.</p>
      <h2>Data handling</h2>
      <p>Call audio is sent only to the speech providers needed to transcribe and speak. Recordings and
      transcripts are kept for 90 days by default. Fields you mark private are never sent to the model.</p>
      <h2>Erasure</h2>
      <p>On request we delete a person's details and recordings and add their number to a permanent
      suppression list that survives future list uploads.</p>
      <h2>Payments</h2>
      <p>Card and UPI details are handled by our payment processor. We never see or store them.</p>
      <h2>Reporting a problem</h2>
      <p>Email ${brand.supportEmail} and we reply within one business day.</p>` },
  };
  const doc = docs[kind];
  if (!doc) return null;
  return layout({
    title: `${doc.title} — ${brand.name}`,
    body: `<section class="top"><div class="wrap"><div class="prose">${doc.html}</div></div></section>`,
  });
}

module.exports = { layout, landing, pricing, dashboard, demo, signup, policy, rupees, money };
