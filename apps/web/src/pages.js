'use strict';
// Server-rendered pages. No build step, no framework: this deploys to any Node
// host in one command, which is the point for a fast launch.

const brand = require('../../../brand.config');
const script = require('../../../packages/core/src/voice/script');

// Plan prices are whole rupees and read better without decimals; a balance or
// a charge is an amount of money on a bill, so it keeps its paise. Formatting
// 48650 paise as "486.5" is the one thing a billing column must not do.
const rupees = (paise) => (paise / 100).toLocaleString('en-IN', {
  minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
  maximumFractionDigits: 2,
});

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

const layout = ({ title, body, description = brand.tagline }) => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@500;600;700&family=Inter:wght@400;500;600&family=Noto+Sans+Devanagari:wght@400;600&family=Noto+Sans+Telugu:wght@400;600&display=swap">
<style>
/* A clinical palette: one accent, used sparingly, against a near-neutral
   ground. Colour carries meaning here rather than decoration, so anything
   coloured is either an action or a status. */
:root{
  --bg:#f7f8f8;--surface:#fff;--sunken:#eef1f0;--fg:#141b1a;--muted:#5b6866;
  --line:#e2e7e5;--line-soft:#edf0ef;
  --accent:${brand.colors.accent};--accent-ink:#fff;--accent-wash:#eef5f4;
  --good:#1a6b45;--warn:#8a6210;--bad:#a32424;
  --r:8px;--r-sm:5px;
  --indic:'Noto Sans Devanagari','Noto Sans Telugu';
  --fd:'Inter Tight',var(--indic),system-ui,-apple-system,sans-serif;
  --fb:'Inter',var(--indic),system-ui,-apple-system,sans-serif;
  --gap:clamp(3.5rem,7vw,6.5rem);
}
@media(prefers-color-scheme:dark){:root{
  --bg:#0e1413;--surface:#151d1b;--sunken:#1c2523;--fg:#e8eeec;--muted:#95a4a1;
  --line:#28332f;--line-soft:#1f2927;
  --accent:${brand.colors.accentDark};--accent-ink:#06100f;--accent-wash:#13231f;
  --good:#5fc08c;--warn:#ddb253;--bad:#ef8e8e;
  color-scheme:dark;
}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);
  font:400 17px/1.65 var(--fb);-webkit-font-smoothing:antialiased;
  font-feature-settings:"cv05" 1,"ss01" 1}
.wrap{max-width:1080px;margin:0 auto;padding-left:max(22px,env(safe-area-inset-left,0px));
  padding-right:max(22px,env(safe-area-inset-right,0px))}
.narrow{max-width:760px}
a{color:var(--accent);text-underline-offset:.18em}

/* Type. Display is tightened and never shouts: the product is asking a doctor
   to trust it with their patients, so the voice is plain. */
h1,h2,h3{font-family:var(--fd);letter-spacing:-.022em;margin:0 0 .6rem;text-wrap:balance;font-weight:600}
h1{font-size:clamp(2.1rem,4.6vw,3.35rem);line-height:1.08;letter-spacing:-.03em}
h2{font-size:clamp(1.5rem,3vw,2.1rem);line-height:1.18}
h3{font-size:1.06rem;line-height:1.35}
p{margin:0 0 1.05rem;max-width:66ch}
.lede{font-size:clamp(1.08rem,1.8vw,1.26rem);line-height:1.55;color:var(--muted);max-width:54ch}
.eyebrow{font-family:var(--fb);font-size:.74rem;font-weight:600;letter-spacing:.12em;
  text-transform:uppercase;color:var(--muted);margin:0 0 1rem}
.num{font-variant-numeric:tabular-nums;font-feature-settings:"tnum" 1}

/* Chrome */
nav{border-bottom:1px solid var(--line);background:color-mix(in srgb,var(--surface) 88%,transparent);
  position:sticky;top:0;z-index:20;backdrop-filter:saturate(1.4) blur(10px)}
nav .wrap{display:flex;align-items:center;gap:1.6rem;padding-block:.95rem;flex-wrap:wrap}
.logo{font-family:var(--fd);font-weight:700;font-size:1.12rem;letter-spacing:-.02em;
  text-decoration:none;color:var(--fg)}
nav a.nl{color:var(--muted);text-decoration:none;font-size:.92rem;font-weight:500}
nav a.nl:hover{color:var(--fg)}
.spacer{flex:1}
.btn{display:inline-block;background:var(--accent);color:var(--accent-ink);
  padding:.72rem 1.3rem;border-radius:var(--r-sm);text-decoration:none;font-weight:600;
  font-size:.95rem;border:1px solid transparent;cursor:pointer;font-family:var(--fb);
  line-height:1.3;transition:opacity .15s}
.btn:hover{opacity:.9}
.btn.ghost{background:transparent;color:var(--fg);border-color:var(--line)}
.btn.ghost:hover{border-color:var(--muted);opacity:1}

/* Rhythm: space does the separating, not boxes. */
section{padding-block:var(--gap);border-bottom:1px solid var(--line-soft)}
section:last-of-type{border-bottom:0}
.hero{padding-block:clamp(3.5rem,8vw,7rem) var(--gap)}
/* Inner pages start closer to the nav: a title is not a hero. */
section.top{padding-block:clamp(2.2rem,4.5vw,3.4rem) var(--gap)}
.hero h1{margin-bottom:1.1rem}
.row{display:flex;gap:.75rem;flex-wrap:wrap;margin-top:1.8rem;align-items:center}

/* Figures read as evidence, so they are set large, quiet and aligned. */
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));
  gap:1px;margin-top:3rem;background:var(--line);border:1px solid var(--line);
  border-radius:var(--r);overflow:hidden}
.stat{background:var(--surface);padding:1.4rem 1.3rem;min-width:0}
.stat b{display:block;font-family:var(--fd);font-size:1.85rem;line-height:1.05;
  font-weight:600;letter-spacing:-.02em;font-variant-numeric:tabular-nums;margin-bottom:.3rem}
.stat span{font-size:.85rem;color:var(--muted);line-height:1.4;display:block}
.langs{display:flex;flex-wrap:wrap;gap:.45rem;margin-top:1.6rem}
.langs span{background:var(--surface);border:1px solid var(--line);border-radius:99px;
  padding:.26rem .8rem;font-size:.82rem;color:var(--muted)}

.grid3{display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:1.1rem}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);
  padding:1.6rem;min-width:0}
.card h3{margin-bottom:.45rem}
.card p{font-size:.95rem;color:var(--muted);margin:0;max-width:none}
.tier{border-top:2px solid var(--accent)}
.price{font-family:var(--fd);font-size:2.05rem;line-height:1;margin:.35rem 0;
  font-weight:600;font-variant-numeric:tabular-nums}
.price small{font-size:.8rem;color:var(--muted);font-family:var(--fb);font-weight:400}
ul.ticks{list-style:none;padding:0;margin:1rem 0 0;font-size:.92rem}
ul.ticks li{padding-left:1.4rem;position:relative;margin-bottom:.4rem;color:var(--muted)}
ul.ticks li:before{content:"";position:absolute;left:0;top:.6em;width:.42rem;height:.42rem;
  border-radius:50%;background:var(--accent)}

/* Forms */
.calc{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);
  padding:1.7rem}
.calc label{display:block;font-size:.86rem;color:var(--muted);margin:1.1rem 0 .3rem;font-weight:500}
.calc label:first-of-type{margin-top:0}
.calc input,.calc select{width:100%;padding:.68rem .8rem;border:1px solid var(--line);
  border-radius:var(--r-sm);background:var(--bg);color:var(--fg);font:inherit;
  font-variant-numeric:tabular-nums;accent-color:var(--accent)}
.calc input:focus,.calc select:focus{outline:2px solid var(--accent);outline-offset:1px;border-color:transparent}
.out{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:1.2rem;
  margin-top:1.7rem;padding-top:1.4rem;border-top:1px solid var(--line)}
.out div b{display:block;font-family:var(--fd);font-size:1.6rem;line-height:1.1;
  font-weight:600;font-variant-numeric:tabular-nums}
.out div span{font-size:.82rem;color:var(--muted)}

/* Tables read as records. Numerals align; nothing is decorative. */
table{width:100%;border-collapse:collapse;font-size:.93rem}
th,td{text-align:left;padding:.68rem .7rem;border-bottom:1px solid var(--line-soft)}
th{font-size:.72rem;text-transform:uppercase;letter-spacing:.09em;color:var(--muted);
  font-weight:600;border-bottom-color:var(--line)}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
.scroll{overflow-x:auto}.scroll table{min-width:580px}
.pill{display:inline-block;font-size:.73rem;font-weight:600;padding:.16rem .55rem;
  border-radius:3px;background:var(--sunken);color:var(--muted)}
.pill.good{color:var(--good)}.pill.warn{color:var(--warn)}

/* An aside that carries a promise rather than a warning. */
.note{background:var(--accent-wash);border:1px solid var(--line);border-left:2px solid var(--accent);
  padding:1rem 1.2rem;border-radius:0 var(--r-sm) var(--r-sm) 0;font-size:.93rem;margin:1.4rem 0}
.note p:last-child{margin-bottom:0}

/* Utilities. Every page used to carry its own inline styles for these; one
   definition keeps the five pages on the same rhythm. */
.mt{margin-top:2.7rem}
.fine{font-size:.88rem;color:var(--muted)}
.form{max-width:520px}
.msg{margin:.95rem 0 0;font-size:.9rem;color:var(--muted);min-height:1.3em}
.msg.err{color:var(--bad)}
.msg.ok{color:var(--good)}
.check{display:flex;gap:.65rem;align-items:flex-start;margin-top:1.2rem;cursor:pointer;
  font-size:.89rem;line-height:1.45;color:var(--fg)}
.check input{width:auto;margin-top:.3rem;flex:none}

/* The line the caller actually hears, quoted verbatim. */
.says{display:grid;gap:1px;background:var(--line);border:1px solid var(--line);
  border-radius:var(--r);overflow:hidden;margin-top:1.8rem}
.says div{background:var(--surface);padding:1.25rem 1.4rem}
.says dfn{display:block;font-style:normal;font-size:.74rem;font-weight:600;
  letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin-bottom:.5rem}
.says q{font-size:1.02rem;line-height:1.55;quotes:"\\201C" "\\201D"}

.prose{max-width:68ch}.prose h2{margin-top:2.4rem}
footer{padding-block:3rem;color:var(--muted);font-size:.88rem;border-top:1px solid var(--line)}
footer a{color:var(--muted)}
footer p{max-width:none}
@media(max-width:560px){
  body{font-size:16px}
  .stats{grid-template-columns:1fr 1fr}
}
</style></head><body>
<nav><div class="wrap">
  <a class="logo" href="/">${brand.name}</a>
  <a class="nl" href="/#how">How it works</a>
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
    <div class="card"><h3>Describe the job</h3>
      <p>Tell it in plain words who it is speaking to and what to ask. Nothing to code,
      no scripts to draw out.</p></div>
    <div class="card"><h3>Test it on yourself</h3>
      <p>Talk to your own receptionist first. Fix anything you do not like before a patient hears it.</p></div>
    <div class="card"><h3>Point your number at it</h3>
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
  <h1>Hear it call you</h1>
  <p class="lede">Put in your number and ${brand.name} will ring you in a few seconds,
  in the language you choose. It is the same agent your patients would reach.</p>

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

  <div class="note">One call, about a minute. We use your number only to place this
  call and to stop the same number being called repeatedly. It is not added to any
  marketing list. The call opens by saying it is an AI and may be recorded.</div>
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
