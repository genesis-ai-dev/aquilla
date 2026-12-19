-- An admin approval references the account factor without copying its seed.
ALTER TABLE admin_totp ADD COLUMN IF NOT EXISTS account_generation TEXT;
