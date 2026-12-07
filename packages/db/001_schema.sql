-- Schema for a multi-tenant AI calling platform.
-- Money is stored as integer paise. 1 coin = 1 rupee = 100 paise.
-- The wallet is enforced in the database, not in application code, because an
-- application bug must not be able to produce a negative balance or a double charge.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------- tenancy

CREATE TABLE workspace (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text        NOT NULL,
  owner_email   text        NOT NULL,
  gstin         text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app_user (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid        NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  phone_e164    text        NOT NULL,
  email         text,
  display_name  text,
  role          text        NOT NULL DEFAULT 'member'
                CHECK (role IN ('owner','manager','member','viewer')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (phone_e164)
);
CREATE INDEX app_user_workspace_idx ON app_user (workspace_id);

-- ---------------------------------------------------------------- wallet

-- Running balance, one row per workspace. The CHECK is the real guard rail:
-- no code path can drive a workspace below zero.
CREATE TABLE wallet (
  workspace_id  uuid PRIMARY KEY REFERENCES workspace(id) ON DELETE CASCADE,
  balance_paise bigint      NOT NULL DEFAULT 0 CHECK (balance_paise >= 0),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Append-only history. Never UPDATE or DELETE a row here.
CREATE TABLE wallet_entry (
  id              bigserial PRIMARY KEY,
  workspace_id    uuid        NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  -- Unique key makes a webhook retry or a socket reconnect a no-op rather than
  -- a second charge. This is the single most important constraint in the schema.
  idempotency_key text        NOT NULL,
  kind            text        NOT NULL
                  CHECK (kind IN ('recharge','call_debit','number_rental','adjustment','refund','welcome_bonus')),
  amount_paise    bigint      NOT NULL,   -- credits positive, debits negative
  balance_after   bigint      NOT NULL,
  meta            jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (idempotency_key)
);
CREATE INDEX wallet_entry_ws_time_idx ON wallet_entry (workspace_id, created_at DESC);

-- ---------------------------------------------------------------- agents

CREATE TABLE agent (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid        NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  name            text        NOT NULL,
  voice_tier      text        NOT NULL DEFAULT 'boost'
                  CHECK (voice_tier IN ('spark','boost','elite')),
  voice_id        text        NOT NULL,
  primary_lang    text        NOT NULL DEFAULT 'te-IN',
  fallback_langs  text[]      NOT NULL DEFAULT ARRAY['hi-IN','en-IN'],
  system_prompt   text        NOT NULL,
  greeting        text        NOT NULL,
  -- Spoken before anything else. Kept as a column, not a prompt instruction, so
  -- a prompt edit can never silently remove the AI disclosure.
  disclosure      text        NOT NULL DEFAULT 'This call is handled by an AI assistant and may be recorded.',
  handoff_number  text,
  direction       text        NOT NULL DEFAULT 'inbound'
                  CHECK (direction IN ('inbound','outbound','both')),
  calling_window  int4range   NOT NULL DEFAULT int4range(10, 19),  -- local hours, 10:00-19:00
  is_active       boolean     NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_workspace_idx ON agent (workspace_id);

CREATE TABLE phone_number (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid        NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  e164            text        NOT NULL UNIQUE,
  carrier         text        NOT NULL DEFAULT 'plivo',
  carrier_ref     text,
  agent_id        uuid        REFERENCES agent(id) ON DELETE SET NULL,
  channels        smallint    NOT NULL DEFAULT 1 CHECK (channels > 0),
  rental_paid_until date,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX phone_number_workspace_idx ON phone_number (workspace_id);

-- ---------------------------------------------------------------- calls

CREATE TABLE call (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid        NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  agent_id          uuid        REFERENCES agent(id) ON DELETE SET NULL,
  carrier_call_id   text        UNIQUE,
  direction         text        NOT NULL CHECK (direction IN ('inbound','outbound')),
  from_e164         text        NOT NULL,
  to_e164           text        NOT NULL,
  -- 'answered' is the billing trigger. Everything else is free.
  status            text        NOT NULL DEFAULT 'ringing'
                    CHECK (status IN ('ringing','answered','no_answer','busy','failed','completed')),
  answered_at       timestamptz,
  ended_at          timestamptz,
  answered_seconds  integer     NOT NULL DEFAULT 0 CHECK (answered_seconds >= 0),
  voice_tier        text        NOT NULL CHECK (voice_tier IN ('spark','boost','elite')),
  billed_paise      bigint      NOT NULL DEFAULT 0 CHECK (billed_paise >= 0),
  detected_lang     text,
  outcome           text,       -- booked | qualified | callback | not_interested | handoff | unresolved
  summary           text,
  recording_url     text,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX call_ws_time_idx  ON call (workspace_id, created_at DESC);
CREATE INDEX call_outcome_idx  ON call (workspace_id, outcome);

CREATE TABLE call_turn (
  id            bigserial PRIMARY KEY,
  call_id       uuid        NOT NULL REFERENCES call(id) ON DELETE CASCADE,
  seq           integer     NOT NULL,
  speaker       text        NOT NULL CHECK (speaker IN ('caller','agent','system')),
  text          text        NOT NULL,
  lang          text,
  -- Latency per turn. Needed constantly when debugging why a call felt slow.
  stt_ms        integer,
  llm_ms        integer,
  tts_ms        integer,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (call_id, seq)
);

CREATE TABLE appointment (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid        NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  call_id       uuid        REFERENCES call(id) ON DELETE SET NULL,
  person_name   text,
  person_phone  text        NOT NULL,
  starts_at     timestamptz NOT NULL,
  notes         text,
  status        text        NOT NULL DEFAULT 'booked'
                CHECK (status IN ('booked','confirmed','cancelled','no_show','completed')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX appointment_ws_time_idx ON appointment (workspace_id, starts_at);

-- ---------------------------------------------------------------- consent

-- Required before any outbound promotional call. Consent is per purpose and
-- expires, so the table records when and how it was captured, not just a flag.
CREATE TABLE consent (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid        NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  phone_e164    text        NOT NULL,
  channel       text        NOT NULL CHECK (channel IN ('voice','sms','whatsapp','web_form','in_person')),
  purpose       text        NOT NULL CHECK (purpose IN ('transactional','service','promotional')),
  evidence      text,
  granted_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz,
  revoked_at    timestamptz
);
CREATE INDEX consent_lookup_idx ON consent (workspace_id, phone_e164, purpose);

-- Permanent suppression. Survives list re-uploads, which is the point.
CREATE TABLE suppression (
  workspace_id  uuid        NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  phone_e164    text        NOT NULL,
  reason        text        NOT NULL CHECK (reason IN ('dnd','opt_out','complaint','manual','erasure_request')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, phone_e164)
);

-- ---------------------------------------------------------------- payments

CREATE TABLE payment (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid        NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  provider        text        NOT NULL DEFAULT 'razorpay',
  provider_ref    text        NOT NULL UNIQUE,
  amount_paise    bigint      NOT NULL CHECK (amount_paise > 0),
  status          text        NOT NULL DEFAULT 'created'
                  CHECK (status IN ('created','paid','failed','refunded')),
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- the money path

-- Credit or debit a wallet atomically.
-- Returns the new balance, or the existing balance unchanged if this
-- idempotency key was already applied.
CREATE OR REPLACE FUNCTION post_wallet_entry(
  p_workspace_id    uuid,
  p_idempotency_key text,
  p_kind            text,
  p_amount_paise    bigint,
  p_meta            jsonb DEFAULT '{}'::jsonb
) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
  v_balance bigint;
BEGIN
  -- Take the wallet row lock FIRST. Two concurrent postings for the same
  -- workspace then serialise here, which is what makes the duplicate check
  -- below safe. Checking before locking leaves a window where both callers
  -- see "not applied yet" and the loser hits a raw unique-violation instead
  -- of returning cleanly.
  SELECT balance_paise INTO v_balance
    FROM wallet WHERE workspace_id = p_workspace_id FOR UPDATE;

  IF NOT FOUND THEN
    -- Two callers may race to create the wallet; whoever loses just re-reads.
    INSERT INTO wallet (workspace_id, balance_paise) VALUES (p_workspace_id, 0)
      ON CONFLICT (workspace_id) DO NOTHING;
    SELECT balance_paise INTO v_balance
      FROM wallet WHERE workspace_id = p_workspace_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'UNKNOWN_WORKSPACE: %', p_workspace_id
        USING ERRCODE = 'foreign_key_violation';
    END IF;
  END IF;

  -- Now holding the lock: an already-applied key means this is a retry.
  -- Return the balance unchanged so the caller can answer 200 and stop retrying.
  PERFORM 1 FROM wallet_entry WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN v_balance;
  END IF;

  v_balance := v_balance + p_amount_paise;
  IF v_balance < 0 THEN
    RAISE EXCEPTION 'INSUFFICIENT_BALANCE: workspace % short by % paise',
      p_workspace_id, -v_balance USING ERRCODE = 'check_violation';
  END IF;

  UPDATE wallet SET balance_paise = v_balance, updated_at = now()
    WHERE workspace_id = p_workspace_id;

  INSERT INTO wallet_entry (workspace_id, idempotency_key, kind, amount_paise, balance_after, meta)
    VALUES (p_workspace_id, p_idempotency_key, p_kind, p_amount_paise, v_balance, p_meta);

  RETURN v_balance;
END;
$$;

-- Guard against history being rewritten.
CREATE OR REPLACE FUNCTION wallet_entry_is_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'wallet_entry is append-only; % is not permitted', TG_OP;
END;
$$;

CREATE TRIGGER wallet_entry_no_update BEFORE UPDATE OR DELETE ON wallet_entry
  FOR EACH ROW EXECUTE FUNCTION wallet_entry_is_append_only();
