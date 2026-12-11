-- Migration 0225: Aquilla Courseware progress and official certificates.
--
-- User-scoped progress for the aquilla.app/courses/* learning hub. Each lesson
-- records independent timestamps for watching the video and passing the
-- knowledge check; completed_at is stamped server-side only once both are
-- recorded. Completing all lessons in a track (or all tracks for Aquilla
-- Mastery, scope = 'all') mints an immutable, publicly verifiable certificate
-- row locked to COALESCE(users.display_name, users.username) at issuance.
--
-- Idempotent. A database loaded from schema.sql already has both tables.

CREATE TABLE IF NOT EXISTS course_lesson_progress (
    user_id          BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lesson_id        TEXT NOT NULL,
    video_watched_at TIMESTAMPTZ,
    quiz_passed_at   TIMESTAMPTZ,
    completed_at     TIMESTAMPTZ,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, lesson_id)
);

CREATE TABLE IF NOT EXISTS course_certificates (
    id             TEXT PRIMARY KEY,
    user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope          TEXT NOT NULL,
    recipient_name TEXT NOT NULL,
    issued_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, scope)
);

CREATE INDEX IF NOT EXISTS idx_course_certificates_user_id
    ON course_certificates (user_id);
