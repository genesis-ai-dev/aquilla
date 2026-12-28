// Aquilla Courseware API (migration 0225).
//
// Mounted at /api/v2/courses:
//   GET  /api/v2/courses/progress                  (authenticated)
//   POST /api/v2/courses/progress/:lessonId        (authenticated)
//   GET  /api/v2/courses/certificates/:id          (public, read-only verify)
//
// Completion rule: a lesson is completed only once BOTH videoWatched and
// quizPassed are recorded. Progress timestamps are monotonic — once earned,
// repeat requests never clear them. Track certificates and Aquilla Mastery
// ('all') are minted server-side and locked to COALESCE(display_name, username).

import { Hono } from "hono"
import { zValidator } from "@hono/zod-validator"
import { z } from "zod"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import type { AuthUser } from "../types"
import {
  ALL_COURSE_LESSON_IDS,
  CERTIFICATE_ISSUER,
  COURSE_TRACKS,
  MASTERY_SCOPE,
  describeCertificateScope,
  getTrackForLesson,
  isKnownCourseLessonId,
  type CertificateScope,
} from "../lib/courses-catalog"

const courses = new Hono<AuthHonoEnv>()

const CERT_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
const CERT_ID_PATTERN = /^FRD-\d{4}-[A-Z0-9]{6,12}$/

const progressUpdateSchema = z
  .object({
    videoWatched: z.literal(true).optional(),
    quizPassed: z.literal(true).optional(),
  })
  .refine((data) => data.videoWatched === true || data.quizPassed === true, {
    message: "Provide at least one of videoWatched: true or quizPassed: true",
  })

interface ProgressRow {
  lesson_id: string
  video_watched_at: string | Date | null
  quiz_passed_at: string | Date | null
  completed_at: string | Date | null
}

interface CertificateRow {
  id: string
  scope: string
  recipient_name: string
  issued_at: string | Date
}

export interface LessonProgressDto {
  videoWatched: boolean
  videoWatchedAt?: string
  quizPassed: boolean
  quizPassedAt?: string
  completed: boolean
  completedAt?: string
}

export interface CertificateDto {
  id: string
  scope: string
  title: string
  badgeName: string
  isMastery: boolean
  recipientName: string
  issuedAt: string
  issuer: typeof CERTIFICATE_ISSUER
}

function toIso(value: string | Date | null | undefined): string | undefined {
  if (value == null) return undefined
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString()
}

function formatAccount(user: AuthUser) {
  const displayName = user.display_name?.trim() || user.username
  return {
    id: String(user.id),
    username: user.username,
    displayName,
  }
}

function formatCertificate(row: CertificateRow): CertificateDto {
  const meta = describeCertificateScope(row.scope) ?? {
    title: row.scope,
    badgeName: row.scope,
    isMastery: row.scope === MASTERY_SCOPE,
  }
  return {
    id: row.id,
    scope: row.scope,
    title: meta.title,
    badgeName: meta.badgeName,
    isMastery: meta.isMastery,
    recipientName: row.recipient_name,
    issuedAt: toIso(row.issued_at) ?? new Date().toISOString(),
    issuer: CERTIFICATE_ISSUER,
  }
}

function generateCertificateId(now: Date): string {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  let code = ""
  for (let i = 0; i < bytes.length; i++) {
    code += CERT_CODE_ALPHABET[bytes[i]! % CERT_CODE_ALPHABET.length]
  }
  return `FRD-${now.getUTCFullYear()}-${code}`
}

async function loadUserCourseState(
  db: AquillaDb,
  user: AuthUser,
): Promise<{
  account: ReturnType<typeof formatAccount>
  lessons: Record<string, LessonProgressDto>
  certificates: CertificateDto[]
}> {
  const [progressResult, certResult] = await Promise.all([
    db
      .prepare(
        `SELECT lesson_id, video_watched_at, quiz_passed_at, completed_at
         FROM course_lesson_progress
         WHERE user_id = ?`,
      )
      .bind(user.id)
      .all<ProgressRow>(),
    db
      .prepare(
        `SELECT id, scope, recipient_name, issued_at
         FROM course_certificates
         WHERE user_id = ?
         ORDER BY issued_at ASC`,
      )
      .bind(user.id)
      .all<CertificateRow>(),
  ])

  const lessons: Record<string, LessonProgressDto> = {}
  for (const row of progressResult.results) {
    if (!isKnownCourseLessonId(row.lesson_id)) continue
    const videoWatchedAt = toIso(row.video_watched_at)
    const quizPassedAt = toIso(row.quiz_passed_at)
    const completedAt = toIso(row.completed_at)
    lessons[row.lesson_id] = {
      videoWatched: Boolean(videoWatchedAt),
      ...(videoWatchedAt ? { videoWatchedAt } : {}),
      quizPassed: Boolean(quizPassedAt),
      ...(quizPassedAt ? { quizPassedAt } : {}),
      completed: Boolean(completedAt),
      ...(completedAt ? { completedAt } : {}),
    }
  }

  return {
    account: formatAccount(user),
    lessons,
    certificates: certResult.results.map(formatCertificate),
  }
}

async function mintCertificateIfMissing(
  db: AquillaDb,
  userId: number,
  scope: CertificateScope,
  recipientName: string,
  now: Date,
): Promise<CertificateDto | null> {
  const existing = await db
    .prepare(
      `SELECT id, scope, recipient_name, issued_at
       FROM course_certificates
       WHERE user_id = ? AND scope = ?`,
    )
    .bind(userId, scope)
    .first<CertificateRow>()
  if (existing) return null

  const nowIso = now.toISOString()
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = generateCertificateId(now)
    try {
      const inserted = await db
        .prepare(
          `INSERT INTO course_certificates (id, user_id, scope, recipient_name, issued_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (user_id, scope) DO NOTHING
           RETURNING id, scope, recipient_name, issued_at`,
        )
        .bind(id, userId, scope, recipientName, nowIso)
        .first<CertificateRow>()
      if (inserted) return formatCertificate(inserted)
      // Concurrent insert won the (user_id, scope) race.
      return null
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes("course_certificates_pkey") && attempt < 4) continue
      throw err
    }
  }
  return null
}

courses.get("/progress", authMiddleware, async (c) => {
  const user = c.get("user")
  const state = await loadUserCourseState(c.env.AQUILLA_PG, user)
  return c.json({ version: 1, ...state })
})

courses.post(
  "/progress/:lessonId",
  authMiddleware,
  zValidator("json", progressUpdateSchema),
  async (c) => {
    const lessonId = c.req.param("lessonId")
    if (!isKnownCourseLessonId(lessonId)) {
      return c.json({ error: "Unknown course lesson" }, 400)
    }

    const body = c.req.valid("json")
    const user = c.get("user")
    const now = new Date()
    const nowIso = now.toISOString()

    const videoWatchedTs = body.videoWatched ? nowIso : null
    const quizPassedTs = body.quizPassed ? nowIso : null
    const completedTs = videoWatchedTs && quizPassedTs ? nowIso : null

    // Monotonic upsert: preserve the first timestamp for each milestone and
    // stamp completed_at only once both milestones are present.
    await c.env.AQUILLA_PG.prepare(
      `INSERT INTO course_lesson_progress (
         user_id, lesson_id, video_watched_at, quiz_passed_at, completed_at, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, lesson_id) DO UPDATE SET
         video_watched_at = COALESCE(course_lesson_progress.video_watched_at, EXCLUDED.video_watched_at),
         quiz_passed_at   = COALESCE(course_lesson_progress.quiz_passed_at, EXCLUDED.quiz_passed_at),
         completed_at     = COALESCE(
           course_lesson_progress.completed_at,
           CASE
             WHEN COALESCE(course_lesson_progress.video_watched_at, EXCLUDED.video_watched_at) IS NOT NULL
              AND COALESCE(course_lesson_progress.quiz_passed_at, EXCLUDED.quiz_passed_at) IS NOT NULL
             THEN CAST(? AS TIMESTAMPTZ)
             ELSE NULL
           END
         ),
         updated_at       = ?`,
    )
      .bind(
        user.id,
        lessonId,
        videoWatchedTs,
        quizPassedTs,
        completedTs,
        nowIso,
        nowIso,
        nowIso,
      )
      .run()

    // Reload progress to check whether this update completed the track or
    // all four tracks (Aquilla Mastery).
    const beforeCerts = await loadUserCourseState(c.env.AQUILLA_PG, user)
    const completedSet = new Set(
      Object.entries(beforeCerts.lessons)
        .filter(([, rec]) => rec.completed)
        .map(([id]) => id),
    )

    const recipientName = formatAccount(user).displayName
    const newlyIssued: CertificateDto[] = []

    const track = getTrackForLesson(lessonId)
    if (track && track.lessons.every((id) => completedSet.has(id))) {
      const issued = await mintCertificateIfMissing(
        c.env.AQUILLA_PG,
        user.id,
        track.slug,
        recipientName,
        now,
      )
      if (issued) newlyIssued.push(issued)
    }

    if (
      COURSE_TRACKS.length > 0 &&
      ALL_COURSE_LESSON_IDS.every((id) => completedSet.has(id))
    ) {
      const mastery = await mintCertificateIfMissing(
        c.env.AQUILLA_PG,
        user.id,
        MASTERY_SCOPE,
        recipientName,
        now,
      )
      if (mastery) newlyIssued.push(mastery)
    }

    const finalState =
      newlyIssued.length > 0
        ? await loadUserCourseState(c.env.AQUILLA_PG, user)
        : beforeCerts

    return c.json({
      version: 1,
      ...finalState,
      newlyIssued,
    })
  },
)

courses.get("/certificates/:certificateId", async (c) => {
  const rawId = c.req.param("certificateId").trim().toUpperCase()
  if (!CERT_ID_PATTERN.test(rawId)) {
    return c.json({ error: "Certificate not found" }, 404)
  }

  const row = await c.env.AQUILLA_PG.prepare(
    `SELECT id, scope, recipient_name, issued_at
     FROM course_certificates
     WHERE id = ?`,
  )
    .bind(rawId)
    .first<CertificateRow>()

  if (!row) {
    return c.json({ error: "Certificate not found" }, 404)
  }

  c.header("Cache-Control", "public, max-age=300")
  return c.json({
    verified: true,
    certificate: formatCertificate(row),
  })
})

export default courses
