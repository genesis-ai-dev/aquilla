-- AQU-1580. Existing tokens keep their expiry and join only the current window.
ALTER TABLE api_credentials
  ADD COLUMN IF NOT EXISTS reminder_days SMALLINT,
  ADD COLUMN IF NOT EXISTS reminder_retry_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_api_credentials_reminders ON api_credentials(expires_at)
  WHERE revoked_at IS NULL AND expires_at IS NOT NULL;

ALTER TABLE api_credentials ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ;

-- No rows by default. A scope alone never opts a credential into escalation.
CREATE TABLE IF NOT EXISTS token_notice_projects (
  credential_id UUID NOT NULL REFERENCES api_credentials(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  org_id BIGINT,
  affected JSONB NOT NULL,
  PRIMARY KEY (credential_id, project_id)
);

CREATE TABLE IF NOT EXISTS token_notice_deliveries (
  credential_id UUID NOT NULL,
  project_id TEXT NOT NULL,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  days SMALLINT NOT NULL,
  retry_at TIMESTAMPTZ,
  PRIMARY KEY (credential_id, project_id, user_id, days),
  FOREIGN KEY (credential_id, project_id) REFERENCES token_notice_projects ON DELETE CASCADE
);
