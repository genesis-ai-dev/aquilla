-- Migration 0221: when each address last received our mail.
--
-- auth-worker's 5-minute cron copies this from Cloudflare's send log, next to
-- the failures in email_suppressions (0220). The admin console shows it on
-- "Report a problem" inboxes, so an admin can tell a working address from one
-- nobody has mailed yet.
--
-- This is NOT email verification. A delivered message proves the inbox exists,
-- not that the account holder controls it. Never set users.email_verified_at
-- from it: that column decides who may accept an emailed invite.
--
-- One row per lower-cased address. New table. While it is empty the cron reads
-- the last 30 days of the log instead of the last 30 minutes, so it fills
-- itself on the first run.

CREATE TABLE IF NOT EXISTS email_deliveries (
    email             TEXT PRIMARY KEY,
    last_delivered_at TIMESTAMPTZ NOT NULL
);
