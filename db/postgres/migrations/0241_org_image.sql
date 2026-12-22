-- Migration 0234: an organization's own uploaded image (q307).
--
-- `image_key` names the image's object in the SNAPSHOTS R2 bucket under
-- `org-images/<orgId>/<image_key>`: a random id plus the file's extension
-- (png, jpg or webp), so the public image URL cannot be guessed and a new
-- upload gets a new URL (served immutable). NULL = no image: the apps show
-- the organization's coloured initials.
--
-- Additive and idempotent. A database loaded from schema.sql already has it.

ALTER TABLE organizations ADD COLUMN IF NOT EXISTS image_key TEXT;
