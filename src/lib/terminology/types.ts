/**
 * Terminology / Glossary data model.
 *
 * A Concept is a controlled-vocabulary entry: one source headword with one or
 * more target renderings each tagged preferred / admitted / forbidden.
 *
 * Active concepts are compiled to TranslationRule instances (derived on read)
 * and fed into the shared rule-engine violation surface — no materialized
 * verdicts are stored for terminology checks done via this path.
 */

import type { MessageKey } from "@/lib/i18n/messages/en"
import type { ConceptExternalIds, ConceptPronunciation, RenderingStatus, TermMatchOptions, TermRendering } from "./model"

export type {
  ConceptExternalIds,
  ConceptPronunciation,
  RenderingStatus,
  TermMatchOptions,
  TermMatchingSettings,
  TermRendering,
} from "./model"

/**
 * `MessageKey` for a rendering status's display label — resolve with
 * `t(renderingStatusLabelKey(status))`. `RenderingStatus` itself (above) is
 * NEVER translated directly: rule compilation (compile.ts), sorting
 * (TermLookupPopover), and CSV/TBX status columns all compare against it as a
 * machine id, the same "canonical id vs. translated label" split
 * `roleName()`/`roleNameKey()` uses in `src/lib/frontier/roles.ts`.
 *
 * Consolidates what used to be six independently hand-copied
 * `Record<RenderingStatus, string>` maps (GlossaryRow, TerminologyTermDetail,
 * TerminologyMergeDialog, TerminologyReviewQueue, EquivalentsPanel,
 * TermLookupPopover) — one of which (TermLookupPopover) had drifted to
 * "avoid" for forbidden while the other five said "forbidden". None of the
 * six ever compared against the DISPLAY label (all switch on the
 * `RenderingStatus` machine id), so no comparison needed to move — only the
 * duplicated label maps needed consolidating.
 */
export function renderingStatusLabelKey(status: RenderingStatus): MessageKey {
  switch (status) {
    case "preferred":
      return "terminology.status.preferred"
    case "admitted":
      return "terminology.status.admitted"
    case "forbidden":
      return "terminology.status.forbidden"
  }
}

export interface Concept {
  id: string
  /** Headword / lemma. Normalized exact match is case-insensitive. */
  sourceTerm: string
  renderings: TermRendering[]
  notes?: string
  status: "active" | "draft" | "deprecated"
  createdAt: string
  createdBy?: string
  updatedAt?: string
  /**
   * When true, source-term matching is case-sensitive. Omitted/false keeps the
   * default case-insensitive match used everywhere else in the term pipeline.
   */
  caseSensitive?: boolean
  /** Matching options; see TermMatchOptions. Absent = all defaults. */
  match?: TermMatchOptions
  /**
   * AQU-1693: the Bible entity this concept names. Plain data: it is stored,
   * synced and exported whatever any flag says. Absent = not linked.
   */
  externalIds?: ConceptExternalIds
  /** How to say the source term: a phonetic spelling and/or a recorded clip. */
  pronunciation?: ConceptPronunciation
  /**
   * Set only on a concept read from a termbase this project subscribes to
   * (useSubscribedConcepts, AQU-1721): the id of the project that owns it.
   * Such a concept is read-only here, so no surface may offer to edit it.
   */
  termbaseProjectId?: string
}

/** Payload from the editor "Add to terminology" popover. */
export interface ConceptDraft {
  sourceTerm: string
  rendering?: string
  caseSensitive?: boolean
  /**
   * True = add the concept ENFORCED (`status: 'active'`); false/absent = add it
   * as a SUGGESTION (`status: 'draft'`) for someone to review.
   *
   * The distinction is not cosmetic: a draft compiles to no rules at all
   * (see compileConceptsToRules), so it changes nothing for anyone else —
   * which is exactly why any contributor may write one, while approving takes
   * the org's configured termbase floor. The server enforces that split
   * independently (sync-worker termbase-authority.ts); this flag only decides
   * what the client ASKS for.
   */
  approve?: boolean
  match?: TermMatchOptions
  /** AQU-1693: "Add to terminology" from a Voices or Who's Who popover links the entity. */
  externalIds?: ConceptExternalIds
}
