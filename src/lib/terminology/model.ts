/**
 * Terminology data types with no UI or i18n imports.
 *
 * The matcher and the sync-worker occurrence query both import this module.
 * Keep it free of `@/` aliases so the worker bundle can follow the import
 * without pulling the SPA catalog in.
 */

export type RenderingStatus = "preferred" | "admitted" | "forbidden"

export interface TermRendering {
  rendering: string
  status: RenderingStatus
  /** `lanes.id`. Absent means the project's `legacy_tag === ''` lane. */
  laneId?: string
}

/**
 * Per-concept matching options. Every field is optional; absent fields resolve
 * to script- and project-derived defaults in `resolveMatchOptions`
 * (match-options.ts). Stored verbatim in `concepts.match_options`.
 */
export interface TermMatchOptions {
  /** Ignore combining marks (vowel points, accents) on both sides. */
  foldMarks?: boolean
  /** Allow the project's configured prefixes/suffixes around the term. */
  affixes?: boolean
  /** Extra literal source forms treated as alternates of sourceTerm. */
  forms?: string[]
  /** Matched surface forms the user rejected; compared after folding. */
  excludedForms?: string[]
}

/**
 * Links from a concept to records outside the termbase (AQU-1693). Stored
 * verbatim in `concepts.external_ids`; NULL or `{}` there means no link.
 */
export interface ConceptExternalIds {
  /**
   * An ACAI entity id, as the Bible Knowledge Pack keys it: "person:Jesus.2".
   * Voices and Who's Who name that entity with the concept's agreed rendering.
   */
  acai?: string
}

/**
 * How to say a concept's source term: a phonetic spelling, a recorded clip, or
 * both. Stored verbatim in `concepts.pronunciation`; NULL or `{}` there means
 * none. Voice actors meet Greek and Hebrew terms they have to say aloud.
 */
export interface ConceptPronunciation {
  /** A phonetic spelling, as the team writes it: "eks-uh-JEE-sis". */
  phonetic?: string
  /**
   * The recorded clip's object name. The bytes live in the project's
   * term-audio folder (sync-worker term-pronunciation.ts), not under the
   * concept, so a merge can hand the clip to the surviving concept.
   */
  audioId?: string
}

/**
 * Project-level affix inventory for source-term matching. Plain data: the
 * matcher knows "prefix strings" and "suffix strings", nothing about any
 * language. Presets (affix-presets.ts) only pre-fill these lists.
 */
export interface TermMatchingSettings {
  prefixes: string[]
  suffixes: string[]
  /** Chained affixes allowed per side. Default 2. */
  maxAffixes?: number
  /** Overrides the script-derived foldMarks default for every concept. */
  foldMarksDefault?: boolean
}

/** The fields the shared matcher reads. A full `Concept` satisfies this. */
export interface ConceptMatchInput {
  sourceTerm: string
  match?: TermMatchOptions
  caseSensitive?: boolean
  renderings?: TermRendering[]
}
