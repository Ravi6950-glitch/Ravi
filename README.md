# AI calling platform

An AI receptionist for Indian businesses. Answers inbound calls in Telugu, Hindi,
English and eight more Indian languages, books appointments, and hands anything
urgent to a person.

Built to run on an Indian speech and telephony stack, because a Western voice
stack costs more per minute than this product can sell a minute for. See
`docs/` or the launch dossier for the full cost comparison.

## Why this stack

Cost per answered minute, which is the number the whole business hangs on:

| Stack                      | Cost/min | Margin at ₹5.00 |
|----------------------------|---------:|----------------:|
| Sarvam v4 Flash + Plivo    |   ₹1.59  |           68.2% |
| Sarvam v3 + Plivo          |   ₹2.57  |           48.6% |
| ElevenLabs-class + Plivo   |   ₹8.26  |     **−65.2%**  |

Verify every rate against the vendor's live pricing page before committing money.

## Layout

```
brand.config.js        every piece of branding, in one file
packages/core/         audio codecs, resampling, turn detection, billing maths
packages/db/           Postgres schema; the wallet is enforced in SQL
apps/voice/            Plivo <-> Sarvam <-> LLM audio bridge (persistent process)
apps/web/              storefront, dashboard, Razorpay webhook (no build step)
```

## Run it

```bash
cp .env.example .env          # fill in the keys
npm install
npm test                      # 140 tests, no network, keys or database needed

npm run db:load               # schema + migrations

# The wallet is enforced in SQL, so those invariants are tested against a real
# server. With a database pointed at, the same command runs 172.
TEST_DATABASE_URL="$DATABASE_URL" npm test
npm run db:verify             # the same invariants, straight through psql

npm run web                   # storefront on :3000 (works with no DATABASE_URL)
npm run voice                 # voice bridge on :8080 (needs keys)
```

The storefront runs with no database and shows clearly-labelled sample data on
the dashboard, so you can put the brand in front of someone before anything else
is wired up.

## Rebranding

Edit `brand.config.js`, or set the `BRAND_*` variables. Nothing else hardcodes a
name, colour, price or address. `Vaani Setu` (Telugu for "a call") is a placeholder.

## Signing up

Sign-in is a phone number and a six-digit code. No passwords, because the phone
number is the thing that actually matters here — it is how the business is
reached, how DLT registration is keyed, and how a wallet is identified.

```
POST /api/auth/otp/send    { phone }                -> code sent by SMS
POST /api/auth/otp/verify  { phone, code, business } -> session cookie + workspace
GET  /logout                                         -> session revoked
```

Verifying a code for a number that has never signed in before provisions a
workspace, a wallet and the welcome coins in a single transaction
(`provision_workspace` in `002_auth_demo.sql`). It is idempotent: signing in
again returns the same workspace and does not grant the bonus twice.

What stands between this and the usual abuse:

| Control | Why |
| --- | --- |
| Codes stored as HMAC-SHA256, keyed by `OTP_SECRET` and bound to the phone | A database dump does not hand over working codes, and a code lifted from one number cannot be replayed against another |
| Five attempts per code, then the code is dead | A six-digit code is 10^6 wide; without a cap it falls to a script in minutes |
| Single-use, burnt on success | Stops a code being replayed if it leaks from an SMS log |
| Five minutes to live | Shrinks the window a shoulder-surfed code is worth anything |
| 5/hour and 10/day per number, 10/hour per IP | SMS pumping costs you real money per message |
| `Origin` must match on every POST | A form on someone else's site cannot drive your API with a visitor's cookie |
| Cookie is 256 bits of randomness, SHA-256 at rest, HttpOnly + SameSite=Lax + Secure | The cookie in the browser is not what is in the database, so a dump does not yield live sessions |

With no `DEMO_FROM_NUMBER` or Plivo keys set, codes are written to the server log
instead of sent, so the whole flow is testable before telephony is live.

## The demo call

The landing page takes a number and calls it back with the agent speaking. It is
the most persuasive thing on the site and the easiest thing to turn into a
harassment tool, so it is gated:

- the number must be a valid Indian mobile (`+91`, `[6-9]` and nine more)
- the visitor must tick that it is their own number
- the number must not be on the suppression list
- two calls per number per day, three per IP per hour, five per IP per day,
  sixty per hour and three hundred per day across the whole site

The cap is written to the database **before** the call is placed, not after. If
it were recorded afterwards, a provider error would leave no trace and the same
request could be looped to dial a number without limit.

A suppressed number is refused with "We cannot call that number" and nothing
more. Saying *why* would turn the endpoint into a lookup for who has asked to be
left alone.

Demo calls run on a throwaway agent with no workspace, so they are never billed
to anyone's wallet and never write appointments.

## How a call flows

```
caller -> Plivo -> GET /plivo/answer -> <Stream> XML
       -> wss://.../stream
          mu-law 8k -> PCM 16k -> Sarvam STT -> VAD end-of-turn
                                              -> LLM (tools: book / transfer / end)
                                              -> Sarvam TTS -> PCM -> mu-law 8k -> caller
       -> on hangup: call + transcript + wallet debit, in one transaction
```

Two things that decide whether a call feels human, both in
`packages/core/src/voice/turn.js`:

- **End-of-turn** waits 700ms of silence. Below ~500ms the agent talks over
  people; past ~1.2s callers say "hello?" and the call falls apart.
- **Barge-in** stops playback and sends `clearAudio` when the caller interrupts.
  Without the carrier-side flush the agent keeps talking for seconds after.
- **Hanging up** waits for the audio already handed to the carrier to finish
  playing (`waitForPlayback`). A fixed grace period cut long closing lines off
  mid-sentence and left dead air after short ones.

## Hearing a call without a carrier

```bash
node apps/voice/tools/demo-call.js
```

Places a call against the real voice service and prints what happened. The
server, the WebSocket, the Plivo event protocol, the G.711 codec, resampling,
turn detection, barge-in and prompt assembly all run for real; Plivo, Sarvam and
the model are stood in locally, because reaching the real ones needs a carrier
account and keys. The caller's audio is genuine mu-law that the VAD has to judge
on its energy.

It prints one line per turn, then what each vendor actually received. Three bugs
came out of running it that no unit test had caught, all of them in the gap
between components rather than inside one.

By default it feeds the caller's audio 10x faster than real time, which measures
the pipeline but compresses the silence the agent is meant to be working during.
`REALTIME=1` feeds at the rate a carrier does, which is the only setting that
measures what a caller actually waits.

## How long a caller waits

Measured from the caller's last word to the first audio back:

```bash
REALTIME=1 node apps/voice/tools/demo-call.js    # mean 1937ms, worst 2433ms
```

It was 2470ms before three changes, each of which removes a wait rather than
making a step faster. Nothing in the pipeline is quicker than it was; less of it
happens in series.

- **The reply is spoken a sentence at a time** (`bridge.js`, `beginSpeech`).
  Synthesis of the second sentence happens while the first is playing, so only
  the first one is on the critical path.
- **The model is streamed** (`providers/llm.js`). Each finished sentence goes to
  synthesis as it lands, so the caller stops waiting for the whole reply to be
  written.
- **The transcript is committed during the hangover, not after it**
  (`turn.js`, `preflush`). After 300ms of silence the audio is sent to be
  finalised; the transcriber's round trip then happens inside the 700ms the
  agent is waiting anyway. Nothing is said on the strength of it, so a caller
  who was only pausing is not cut off.

A single-sentence reply has nothing to start early, so the worst case moves far
less than the mean.

The speech figures the harness uses are measured against Sarvam bulbul:v3 —
about 600ms per request plus 15ms per character, and 80ms of audio per
character of Telugu. They were guesses first (180ms + 6ms/char) and the guess
was out by five times, which made synthesis look like a rounding error when it
is the longest step in a turn. Both numbers in this section moved when the
guesses were replaced: the wait was worse than reported and the saving was
larger. The transcriber and model costs are still estimates, so treat the total
as the shape of the problem rather than a promise.

What is left is mostly not the code. Synthesis is roughly half the wait and
belongs to the vendor; the 700ms hangover is the next largest term and is a
judgement about how long callers pause, not an engineering cost
(`silenceHangoverMs` and `preflushMs` in `turn.js` trade one against the
other).

## The money path

Balances are integer **paise** (1 coin = ₹1 = 100 paise); floats drift.

Correctness is enforced in Postgres, not application code:

- `wallet.balance_paise` has `CHECK (balance_paise >= 0)`.
- `wallet_entry.idempotency_key` is `UNIQUE`, so a replayed webhook or a
  reconnect cannot bill twice.
- `post_wallet_entry()` takes the wallet row lock **before** checking that key.
  Checking first leaves a window where two simultaneous deliveries both pass and
  the loser gets a raw unique-violation instead of a clean no-op.
- `wallet_entry` is append-only; UPDATE and DELETE raise.

Verified against a live Postgres 16: 10 simultaneous duplicate postings produce
one entry, zero errors, and history reconciles to the wallet.

Unanswered, busy and failed calls cost nothing. Answered time bills in 30-second
blocks, rounded up.

## Before you take real calls

Code readiness is not launch readiness. In India the gate is regulatory:

| Step | Lead time | Blocks |
|---|---|---|
| Entity + GSTIN | 3–15 days | everything |
| Plivo KYC, number issued | 2–10 days | all calling |
| Razorpay KYC + live policy pages | 2–7 days | taking money |
| DLT entity, header, templates | 1–4 weeks | **outbound promotional only** |
| DND scrubbing + consent capture | days | **outbound promotional only** |

Inbound answering and calling back people who just submitted your own form do
**not** need the promotional DLT apparatus. That is the fast, legitimate way to
be live. Cold outbound without DLT and consent records is the one move that can
end the business rather than start it.

None of this is legal advice. Take Indian telecom-law advice before your first
outbound campaign.

## Built in, not optional

- Every call opens by stating it is an AI and may be recorded. It is a database
  column read by the bridge, not a line in the editable prompt, so a customer
  editing their prompt cannot remove it.
- Anything medical, urgent or a complaint transfers to a person with a summary.
- `suppression` holds erasure requests permanently and survives list re-uploads.
- `consent` records channel, purpose and timestamp, because consent for a
  specific promotional purpose expires.

## Needs verifying against live docs

Marked `VERIFY BEFORE PRODUCTION` in the source. Each is isolated so there is one
place to correct:

- `apps/voice/src/providers/sarvam-stt.js` — realtime WebSocket response fields.
- `apps/voice/src/providers/sarvam-tts.js` — request fields and audio encoding.
- `apps/voice/src/bridge.js` — Plivo event names and the `playAudio` payload.

The endpoints, auth headers and audio formats come from current vendor docs. The
exact response shapes are what move.
