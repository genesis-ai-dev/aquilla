-- AQU-1580. Existing tokens keep their expiry and join only the current window.
ALTER TABLE api_credentials
  ADD COLUMN IF NOT EXISTS reminder_days SMALLINT;

-- One delivery lease and daily dismissal per token owner, independent of
-- how many tokens are due. Calendar dates use UTC.
CREATE TABLE IF NOT EXISTS token_reminder_state (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    sent_on DATE,
    retry_at TIMESTAMPTZ,
    dismissed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_api_credentials_reminders ON api_credentials(expires_at)
  WHERE revoked_at IS NULL AND expires_at IS NOT NULL;

ALTER TABLE api_credentials
  ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS advance_dismissed_days SMALLINT,
  ADD COLUMN IF NOT EXISTS expiry_dismissed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expiry_failed_at TIMESTAMPTZ;
