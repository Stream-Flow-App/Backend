-- One session per sign-in, instead of one per person, address and device.
-- Browsers never received the tokens of the old sessions, so those rows cannot be used any more.
DELETE FROM sessions;

ALTER TABLE sessions
  DROP CONSTRAINT sessions_user_id_ip_device_key,
  ADD COLUMN remember boolean NOT NULL DEFAULT true,
  ADD COLUMN used_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT sessions_token_key UNIQUE (token);

COMMENT ON COLUMN sessions.token IS 'SHA-256 of the refresh token. The token itself is only in the browser.';

CREATE INDEX sessions_user_id ON sessions (user_id);
CREATE INDEX sessions_expires ON sessions (expires);
