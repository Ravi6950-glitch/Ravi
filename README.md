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
npm test                      # 67 tests, no network or keys needed

psql "$DATABASE_URL" -f packages/db/schema.sql

npm run web                   # storefront on :3000 (works with no DATABASE_URL)
npm run voice                 # voice bridge on :8080 (needs keys)
```

The storefront runs with no database and shows clearly-labelled sample data on
the dashboard, so you can put the brand in front of someone before anything else
is wired up.

## Rebranding

Edit `brand.config.js`, or set the `BRAND_*` variables. Nothing else hardcodes a
name, colour, price or address. `Pilupu` (Telugu for "a call") is a placeholder.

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
