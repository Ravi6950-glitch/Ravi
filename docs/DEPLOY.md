# Going live

Two services, one database, one image.

| Service | What it is | Must not sleep |
|---|---|---|
| `vaanisetu-web` | the storefront, sign-in, dashboard, demo form | sign-in SMS is lost while asleep |
| `vaanisetu-voice` | the audio bridge Plivo opens a WebSocket into | **a sleeping bridge drops live calls** |

They are separate because the bridge holds a socket open for the length of every
call. Sharing a process would mean a storefront deploy cut whoever was mid-call,
and a busy storefront starved the audio loop.

---

## 1. Keys you need first

Get these before you start; two of them involve someone else's KYC queue.

| Key | Where | Lead time |
|---|---|---|
| `SARVAM_API_KEY` | https://dashboard.sarvam.ai | minutes |
| `LLM_API_KEY` | your model provider | minutes |
| `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN` | https://console.plivo.com | KYC: 2–10 days for an Indian number |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | https://dashboard.razorpay.com | KYC: 2–7 days |
| `BRAND_LEGAL_ENTITY`, `BRAND_ADDRESS` | your registration certificate | — |

The last two are not optional. They are printed in the footer of every page,
Razorpay reads the policy pages during activation, and Indian consumer law
requires them. Preflight treats a placeholder there as an error, not a warning.

## 2. Render (blueprint)

`render.yaml` describes everything. In Render: **New → Blueprint**, point it at
this repository and the branch you deploy from.

It creates `vaanisetu-db`, `vaanisetu-web`, `vaanisetu-voice`, and an env group
`vaanisetu-brand`. Fill in every variable marked `sync: false` in the dashboard —
they are deliberately absent from the file so no secret is ever committed.

**After the first deploy**, open the `vaanisetu-voice` service, copy its public
hostname, and set on that service:

```
VOICE_PUBLIC_WSS = <that hostname>          # e.g. vaanisetu-voice.onrender.com
VOICE_PUBLIC_URL = <that hostname>
```

A bare hostname is fine — the code adds `wss://` and `/stream` itself. A
service cannot refer to its own hostname in its own blueprint entry, which is
why this one step is manual. The storefront picks up the voice hostname
automatically via `fromService`.

Then redeploy the voice service.

### Plans

`starter`, not `free`, on both. The free web plan sleeps after 15 minutes: a
sleeping storefront silently loses the sign-in SMS, and a sleeping voice bridge
drops the call Plivo is trying to open. The free database expires after 30 days.

`region: singapore` is the nearest Render region to Indian callers. Every
millisecond of round trip is audible in a conversation.

## 3. Railway

Two services from the same repository.

| Service | Config file to set as `RAILWAY_CONFIG_FILE` |
|---|---|
| web | `railway.json` (the default) |
| voice | `railway.voice.json` |

Add a Postgres plugin, then reference it from both services as `DATABASE_URL`.
Set the rest of the variables on each service, generate a public domain for the
voice service, and put that domain in `VOICE_PUBLIC_WSS` / `VOICE_PUBLIC_URL`.

## 4. Point Plivo at it

In the Plivo console, create an application whose **Answer URL** is:

```
https://<voice hostname>/plivo/answer      method: GET
```

and attach your number to that application. Plivo fetches that URL when a call
lands; the XML it gets back tells it to open the audio socket.

## 5. What runs on every deploy

```
node tools/preflight.js --web|--voice     refuses settings that only fail on a live call
node packages/db/migrate.js               applies pending migrations, once
node apps/<service>/src/server.js
```

**Preflight** checks the things that are invisible until they are expensive: a
TTS speaker the model does not accept (kills the agent on its first sentence), a
public address no carrier can reach (the phone just never rings), a short OTP
secret, placeholder legal details. Run it locally the same way:

```
npm run preflight
```

**Migrations** are tracked in a `schema_migration` table and guarded by a
Postgres advisory lock, so a rolling deploy cannot apply the same migration
twice. Each file is checksummed: editing one that has already run is refused —
add a new numbered file instead.

If you are deploying against a database that already has the schema from before
this runner existed, record it once without re-running it:

```
npm run db:baseline
```

## 6. Health

Both services answer `GET /health`. The check queries the database, so an
instance whose pool has died fails it and gets replaced, rather than staying in
rotation serving errors.

## 7. Verify it is actually live

```bash
curl -s https://<web hostname>/health          # {"ok":true,"demo":false}
curl -s https://<voice hostname>/health        # {"ok":true}
curl -s "https://<voice hostname>/plivo/demo-answer?lang=te-IN&business=Test&demo=1"
```

The third must come back as `<Response><Stream …>wss://…/stream…</Stream></Response>`.
If the `wss://` in it says `localhost`, `VOICE_PUBLIC_WSS` is not set on the
voice service and no call will ever connect.

Then open `/demo` on the storefront and call yourself. That is the only test
that proves the whole chain — carrier, socket, speech, model, speech — works.

## 8. Running it locally in Docker

```bash
docker build -t vaanisetu .
docker run --rm -p 3000:3000 \
  -e DATABASE_URL=postgres://… -e OTP_SECRET=$(openssl rand -base64 48) \
  vaanisetu
docker run --rm -p 8080:8080 \
  -e DATABASE_URL=postgres://… -e SARVAM_API_KEY=… -e LLM_API_KEY=… \
  vaanisetu node apps/voice/src/server.js
```

One image, both services; the start command picks which. It runs as the
non-root `node` user.

## 9. After launch

- **TRUST_PROXY** is set to `1` on Render because Render always rewrites
  `X-Forwarded-For`. Do not set it on a host without such a proxy — a visitor
  could then spoof their IP and walk straight through the demo rate limits.
- **OTP_SECRET** is generated by Render and never printed here. Changing it
  invalidates every sign-in code in flight.
- **Recordings and transcripts** are kept 90 days, per the privacy policy. There
  is no job enforcing that yet — it is the next thing to build.
