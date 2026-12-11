-- Migration 0220: addresses we no longer send mail to.
--
-- Cloudflare Email Sending gives the whole Frontier R&D account one sending
-- reputation. Every hard bounce counts against it, and so does every message
-- Cloudflare refuses because the address is on its own suppression list. On
-- 2026-12-09 the 7-day bounce rate reached 10% ("at risk"; Cloudflare may pause
-- sending). Most of it was mail we kept sending to addresses that had already
-- bounced.
--
-- auth-worker's 5-minute cron copies permanent failures from Cloudflare's send
-- log into this table (lib/email-suppression-import.ts). Both workers wrap
-- their EMAIL binding so a send drops every recipient listed here
-- (db/shared/email-suppressions.ts). A platform admin can let an address
-- through again; that sets cleared_at. A failure newer than cleared_at
-- suppresses the address again.
--
-- One row per lower-cased address. New table, no backfill: apply BEFORE
-- deploying the workers that read it (the send filter fails open if it is
-- missing, so the order is a nicety, not a requirement).

CREATE TABLE IF NOT EXISTS email_suppressions (
    email           TEXT PRIMARY KEY,
    reason          TEXT NOT NULL,
    detail          TEXT,
    last_sender     TEXT,
    last_subject    TEXT,
    first_failed_at TIMESTAMPTZ NOT NULL,
    last_failed_at  TIMESTAMPTZ NOT NULL,
    cleared_at      TIMESTAMPTZ,
    cleared_by      BIGINT REFERENCES users(id) ON DELETE SET NULL
);
