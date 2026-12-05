-- Migration 002: phone-OTP signup, sessions, and the public demo call.
-- Apply after schema.sql.

-- ---------------------------------------------------------------- auth

-- One row per code sent. Codes are never stored, only an HMAC of them.
CREATE TABLE IF NOT EXISTS otp_challenge (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164  text        NOT NULL,
  code_hash   text        NOT NULL,
  expires_at  timestamptz NOT NULL,
  attempts    integer     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  consumed_at timestamptz,
  ip          inet,
  created_at  timestamptz NOT NULL DEFAULT now()
);
-- Serves both "find the newest challenge" and the per-phone send rate limit.
CREATE INDEX IF NOT EXISTS otp_phone_time_idx ON otp_challenge (phone_e164, created_at DESC);
CREATE INDEX IF NOT EXISTS otp_ip_time_idx    ON otp_challenge (ip, created_at DESC);

CREATE TABLE IF NOT EXISTS session (
  token_hash   text PRIMARY KEY,              -- sha256 of the cookie value
  user_id      uuid        NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  workspace_id uuid        NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS session_user_idx ON session (user_id);

-- ---------------------------------------------------------------- demo

-- Every demo call placed. Doubles as the rate-limit history, so there is no
-- separate counter that can drift away from what actually happened.
CREATE TABLE IF NOT EXISTS demo_call (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164      text        NOT NULL,
  business_name   text,
  language        text        NOT NULL DEFAULT 'te-IN',
  ip              inet,
  carrier_call_id text,
  status          text        NOT NULL DEFAULT 'requested'
                  CHECK (status IN ('requested','placed','failed','completed')),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS demo_phone_time_idx ON demo_call (phone_e164, created_at DESC);
CREATE INDEX IF NOT EXISTS demo_ip_time_idx    ON demo_call (ip, created_at DESC);
CREATE INDEX IF NOT EXISTS demo_time_idx       ON demo_call (created_at DESC);

-- ---------------------------------------------------------------- signup

-- Create a workspace, its first user, a wallet and the welcome coins in one
-- transaction. Returning an existing user on repeat makes signup idempotent,
-- so a double-submitted OTP form cannot mint two workspaces or two bonuses.
CREATE OR REPLACE FUNCTION provision_workspace(
  p_phone        text,
  p_business     text,
  p_welcome_paise bigint DEFAULT 2000
) RETURNS TABLE (user_id uuid, workspace_id uuid, created boolean)
LANGUAGE plpgsql AS $$
DECLARE
  v_user uuid;
  v_ws   uuid;
BEGIN
  SELECT u.id, u.workspace_id INTO v_user, v_ws FROM app_user u WHERE u.phone_e164 = p_phone;
  IF FOUND THEN
    RETURN QUERY SELECT v_user, v_ws, false;
    RETURN;
  END IF;

  INSERT INTO workspace (name, owner_email)
    VALUES (COALESCE(NULLIF(p_business, ''), 'My workspace'), '')
    RETURNING id INTO v_ws;

  INSERT INTO app_user (workspace_id, phone_e164, role)
    VALUES (v_ws, p_phone, 'owner')
    RETURNING id INTO v_user;

  INSERT INTO wallet (workspace_id, balance_paise) VALUES (v_ws, 0);

  -- Keyed on the workspace, so the bonus can only ever be granted once.
  PERFORM post_wallet_entry(v_ws, 'welcome:' || v_ws::text, 'welcome_bonus',
                            p_welcome_paise, '{"reason":"signup"}'::jsonb);

  RETURN QUERY SELECT v_user, v_ws, true;
END;
$$;
