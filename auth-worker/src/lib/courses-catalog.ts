/**
 * Canonical server-side Aquilla Courseware curriculum manifest.
 *
 * The backend owns track membership and completion rules so progress writes
 * cannot reference unknown lessons or spoof track/Mastery completion. Keep
 * lesson IDs and track slugs aligned with `aquilla-courses/src/data/courses.ts`.
 */

export const MASTERY_SCOPE = "all" as const
export const MASTERY_TITLE = "Aquilla Mastery"
export const CERTIFICATE_ISSUER = {
  name: "Frontier R&D",
  url: "https://frontierrnd.com/",
} as const

export type CourseTrackSlug =
  | "translator-essentials"
  | "quality-and-checks"
  | "audio-and-media"
  | "org-and-project-admin"

export type CertificateScope = CourseTrackSlug | typeof MASTERY_SCOPE

export interface CourseTrackMeta {
  slug: CourseTrackSlug
  title: string
  badgeName: string
  lessons: readonly string[]
}

export const COURSE_TRACKS: readonly CourseTrackMeta[] = [
  {
    slug: "translator-essentials",
    title: "Translator Essentials",
    badgeName: "Translator Ready",
    lessons: [
      "find-your-way-around",
      "translate-a-verse",
      "validate-a-verse",
      "comment-on-a-verse",
      "link-a-source",
      "export-your-work",
      "find-help",
    ],
  },
  {
    slug: "quality-and-checks",
    title: "Quality & Checks",
    badgeName: "Quality Guardian",
    lessons: [
      "import-a-file",
      "built-in-checks",
      "add-a-rule",
      "terminology",
      "living-memory",
    ],
  },
  {
    slug: "audio-and-media",
    title: "Audio & Media",
    badgeName: "Audio Producer",
    lessons: ["media-view", "trim-and-cut", "volume-and-fades"],
  },
  {
    slug: "org-and-project-admin",
    title: "Org & Project Admin",
    badgeName: "Project Steward",
    lessons: [
      "create-a-project",
      "preferences",
      "invite-people",
      "who-has-access",
      "change-a-role",
      "remove-someone",
      "add-a-language-lane",
      "manage-a-language-lane",
      "staff-a-lane",
    ],
  },
] as const

const LESSON_TO_TRACK = new Map<string, CourseTrackMeta>()
const TRACK_BY_SLUG = new Map<CourseTrackSlug, CourseTrackMeta>()

for (const track of COURSE_TRACKS) {
  TRACK_BY_SLUG.set(track.slug, track)
  for (const lessonId of track.lessons) {
    LESSON_TO_TRACK.set(lessonId, track)
  }
}

export const ALL_COURSE_LESSON_IDS: readonly string[] = COURSE_TRACKS.flatMap(
  (t) => t.lessons,
)

export function isKnownCourseLessonId(lessonId: string): boolean {
  return LESSON_TO_TRACK.has(lessonId)
}

export function getTrackForLesson(lessonId: string): CourseTrackMeta | undefined {
  return LESSON_TO_TRACK.get(lessonId)
}

export function describeCertificateScope(scope: string): {
  title: string
  badgeName: string
  isMastery: boolean
} | null {
  if (scope === MASTERY_SCOPE) {
    return {
      title: MASTERY_TITLE,
      badgeName: MASTERY_TITLE,
      isMastery: true,
    }
  }
  const track = TRACK_BY_SLUG.get(scope as CourseTrackSlug)
  if (!track) return null
  return {
    title: track.title,
    badgeName: track.badgeName,
    isMastery: false,
  }
}
