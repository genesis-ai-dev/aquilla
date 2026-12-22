import { FRONTIER_API_URL } from "./sync-token"
import { noteProjectSettingsWrite } from "./project-settings-write-signal"
import type { ProjectOrgPolicy, ProjectVisibilityFloors, VisibilityFloorView } from "./project-org-policy"
import { RETIRED_LANE_SETTINGS_KEYS } from "../../../db/shared/retired-lane-settings"
import { t } from "@/lib/i18n/standalone"
import { ROLE, type RoleLevel } from "@/lib/frontier/roles"
import type {
  TranslationRule,
  RulePenalties,
  ProjectTtsSettings,
  AlgorithmicCheckOverride,
  AudioTimingMode,
  BuiltinCheckId,
} from "@/lib/parsers/types"
import type { Concept } from "@/lib/terminology/types"
import type { CellUnit, LivingMemoryEntry } from "@/lib/parsers/types"
import type { TranslationBrief } from "@/lib/brief/types"
import type { InheritedFromLink } from "@/lib/sync/inherited-settings"
import type { DraftContextSettings } from "@/lib/completion/draft-context"
import type { DirectionMode } from "@/lib/text-direction"
import type { MediaDefaults } from "../../../db/shared/media-setting-defaults"
import type { LaneDelivers } from "@/lib/lanes/lane-delivers"
import type { DraftingSettings } from "../../../db/shared/drafting-settings"
import { milestoneFloorLevel } from "../../../db/shared/milestone-floor"
import type { SourceTextTier } from "../../../db/shared/source-text-floor"
import type { TtsOp } from "../../../db/shared/tts-ops"

export type { SourceTextTier }

/** Initial server version for projects with no settings row. */
export const PROJECT_SETTINGS_VERSION_INITIAL = 0

/**
 * AQU-1068: the stored `cellEditingFloor` vocabulary — "none" plus the rungs of
 * the standard role ladder this floor may be set to.
 *
 * Exported because ProjectSettings.tsx used to repeat the union literally in
 * two annotations, and a widening that reached only one of them would compile
 * in a rung the control could never actually hold. `ProjectRecord` still
 * spells it out (a type cycle for one alias is a poor trade) but cannot drift
 * narrower: `useProject`'s `assign()` copies this field into it.
 *
 * Deliberately NOT sourced from `db/shared/cell-editing-floor.ts`: the client
 * cannot import server code, which is why this file carries a copy of the
 * mapping at all — see that module's header.
 */
export type CellEditingTier =
  | "none"
  | "commenter"
  | "reviewer"
  | "contributor"
  | "project_lead"
  | "maintainer"

/**
 * AQU-2408: the stored `cellLabelFloor` vocabulary — who may type a label on a
 * cell. Two rungs by decision (Matt, 2026-11-05); an absent key reads as
 * maintainer. Same two-copy arrangement as `CellEditingTier`: the server's
 * copy is `db/shared/cell-label-floor.ts`.
 */
export type CellLabelTier = "maintainer" | "project_lead"

/**
 * AQU-2309: the stored `milestoneFloor` vocabulary — who may set, rename,
 * resize and remove a hand-set milestone. Two rungs; an absent key reads as
 * maintainer. The mapping lives in `db/shared/milestone-floor.ts`, which the
 * events route and `canSetMilestones` both call.
 */
export type MilestoneFloor = "maintainer" | "project_lead"

/**
 * The synced subset of project-wide fields. Mirrors the server's settings
 * JSON. Top-level keys only — replacing `rules` replaces the whole array.
 *
 * Device-local fields (every AI key, audio loading, Git auto-sync,
 * experimental flags, dismissed-banner state) are deliberately absent.
 */
export interface ProjectWideSettings {
  sourceLanguage?: string
  targetLanguage?: string
  /**
   * AQU-1471: the project's DEFAULT text direction per side — the answer to
   * "this project's target language is right-to-left", asked once instead of
   * once per file.
   *
   * "auto", and an ABSENT key, mean "take it from the language"
   * (`languageDefaultDirection`), which is what every project did before these
   * keys existed. A per-file direction still wins over this, and nothing copies
   * this onto the file rows: resolution happens on every read
   * (db/shared/text-direction.ts states the order), so switching
   * `targetLanguage` to Arabic moves every file that has no override with it.
   */
  sourceTextDirection?: DirectionMode
  targetTextDirection?: DirectionMode
  /** AQU-2342: THE project instructions every AI draft reads (copilot,
   *  Autopilot, the agent). Absent → composed on read from the legacy sources
   *  (db/shared/translation-instructions.ts resolveTranslationInstructions). */
  translationInstructions?: string
  /** Legacy (AQU-2342): no prompt reads it except as a migrate-on-read source
   *  for `translationInstructions`. */
  systemPrompt?: string
  /**
   * AQU-2259: the team's AI drafting settings — the "AI Instructions" card
   * (examples retrieved, context window, batch sizes, example format,
   * assistant language), the model choice (provider, endpoint, model, max
   * tokens, temperature) and the Health penalty. Every reader takes them from
   * here through the overlay (src/hooks/project-settings-overlay.ts), which
   * lays them over the record's `completionSettings`. NEVER an AI key: those
   * stay on the device, in Preferences or with the organization, and the
   * server refuses one here (db/shared/drafting-settings.ts). Absent until a
   * maintainer saves one or this browser's old values are uploaded once
   * (src/lib/completion/drafting-settings.ts); until then each browser keeps
   * reading its own copy, as before.
   */
  draftingSettings?: DraftingSettings
  rules?: TranslationRule[]
  rulePenalties?: RulePenalties
  /** Built-in check overrides (enable/severity). Synced like `rules` —
   *  replacing this key replaces the whole map, so writers must send the
   *  full merged object. Project-wide so LQA severity is consistent across
   *  devices/members (same rationale as `rulePenalties`). */
  algorithmicChecks?: Partial<Record<BuiltinCheckId, AlgorithmicCheckOverride>>
  /** AQU-1906: per-target-lane built-in check overrides, keyed by the lane's
   *  legacy tag (`''` = the default lane). Replaces wholesale like
   *  `algorithmicChecks`, so a writer sends the full merged map. Absent means
   *  every lane shares the project-wide overrides, which is what every project
   *  had before this key existed. */
  algorithmicChecksByLane?: Record<string, Partial<Record<BuiltinCheckId, AlgorithmicCheckOverride>>>
  validationCount?: number
  validationCountAudio?: number
  /**
   * AQU-1083: does this project count structural cells — chapter headings,
   * section titles, book names — toward its progress numbers?
   *
   * ABSENT means "use the organization's default", which is the third state of
   * the control. Deliberately no stored value for it: null would be a third
   * thing the resolver has no meaning for, so choosing the default deletes the
   * key. Absent on the org too means they count, which is what every project
   * did before this existed.
   */
  countStructuralCells?: boolean
  /**
   * AQU-1391: does validating a cell copy its translation into the other cells
   * in the same file whose source text is identical?
   *
   * ABSENT means "use the organization's default" (which is ON unless the org
   * opted out) — the same three-state shape as `countStructuralCells` above,
   * and for the same reason: null would be a fourth thing the resolver has no
   * meaning for, so choosing the default deletes the key.
   */
  autoPropagateRepetitions?: boolean
  /**
   * AQU-1771: this project's own floors for who sees its member list and
   * each member's progress — role levels, stricter-only. The project enforces
   * the higher of this and its org's floor, so a value at or below the org's
   * means nothing. ABSENT means "follow the organization"; choosing the org's
   * floor deletes the key.
   */
  rosterViewMinRole?: number
  memberProgressViewMinRole?: number
  /**
   * AQU-2305: this project's own floor for importing a NEW source file — a
   * role level, stricter-only over its org's `importMinRole` (AQU-2304). The
   * project enforces the higher of the two, so a value at or below the org's
   * means nothing. ABSENT means "follow the organization"; choosing the org's
   * floor deletes the key.
   */
  importMinRole?: number
  validationRoleFloor?: "reviewer" | "project_lead" | "maintainer"
  validationNamedUsers?: string[]
  allowSelfValidation?: boolean
  /** AQU-490: the audio twins. Separate keys, never fallbacks for each other. */
  validationRoleFloorAudio?: "reviewer" | "project_lead" | "maintainer"
  validationNamedUsersAudio?: string[]
  allowSelfValidationAudio?: boolean
  /**
   * AQU-1068: who may add and remove cells in this project's files?
   *
   * Supersedes AQU-646's `allowLineCreation` boolean, which asked the same
   * question of one surface (the timeline's silences) and could only answer
   * yes-or-no. Cell editing is now a project-wide capability with a role
   * FLOOR, named with the product's standard permission ladder so a project
   * admin picks the same words here they picked on the Members panel:
   * "maintainer" admits 600 and up, "project_lead" 500, "contributor" 400,
   * "reviewer" 300, "commenter" 200.
   *
   * "none" — the default, and what an absent key means — admits NOBODY, and
   * that includes an owner. This is a "whether", not a "who": a project that
   * has not opted in does not restructure its files at all, so there is no
   * clearance that skips the question. Off by default because the affordance
   * is the liability the setting exists to contain — removing a cell takes its
   * translations, takes, comments and validations with it (see the cascade in
   * event-projection's `source.cell.delete` case).
   *
   * IT IS A PRODUCT RULE, ENFORCED AT THE AFFORDANCE, AND THAT IS DELIBERATE
   * (Sam, 2026-09-09). This value decides which buttons exist — the row menu,
   * the timeline's add and remove, the gap inserts, and the agent's proposal
   * staging in auth-worker, which reads the same shared mapping. The sync
   * perimeter does NOT check it. It was checked there until 2026-09-09, and
   * doing so silently refused three flows that emit the same event kinds
   * through the user's own outbox: audio-cue re-import, DCS upstream import
   * and repair, and diarization. The setting stops accidents, not attackers,
   * and everyone who can reach the perimeter is already a member the org
   * admitted. Contrast `allowTrackEditing` below, which stays server-enforced.
   *
   * REMOVING AN IMPORTED CELL NEEDS MAINTAINER, WHATEVER THE TIER, and that
   * half IS enforced at the perimeter (authorize.ts) because it protects the
   * client's own file rather than merely shaping the UI. Below that rank a
   * person only ever removes a line somebody added by hand here.
   *
   * The old boolean is deliberately NOT migrated: a project that had it on
   * lands on "none" like everyone else, and a maintainer picks a tier when
   * they want the affordance back (Sam, 2026-08-29).
   */
  cellEditingFloor?: CellEditingTier
  /**
   * AQU-2408: who may type a label on a cell (the Label row in the cell's
   * expansion panel). Absent = maintainer. A product rule enforced where the
   * field is drawn (`src/lib/cell-label-gate.ts`); the sync perimeter applies
   * only the event's static floor, project lead. See
   * docs/decisions/0007-cell-labels-are-metadata-never-cast.md.
   */
  cellLabelFloor?: CellLabelTier
  /**
   * AQU-2309: who may set, rename, resize and remove a hand-set milestone.
   * Absent, and any value this build does not recognise, reads as maintainer.
   * The events route enforces the same floor, so a page that has not picked
   * up a raised setting cannot write past it. Switching it does not rewrite
   * milestones or mark a translation stale.
   */
  milestoneFloor?: MilestoneFloor
  /**
   * AQU-2647: who may edit source text, hide a cell, and split a line at
   * quotes. Absent = the organization's tier, and if that is absent too,
   * maintainer. A project may set a looser or a stricter tier than its org.
   * The events route enforces the same floor.
   */
  sourceTextFloor?: SourceTextTier
  /**
   * AQU-646 stage 2: may this project's timelines be RESTRUCTURED — tracks
   * added and deleted, grouped into folders, recoloured?
   *
   * ON UNLESS EXPLICITLY TURNED OFF (AQU-2214, Sam, after the ETEN demo). It
   * shipped the other way round — multi-track read as capability for the
   * clients who asked for it, so a project that never turned it on was not
   * supposed to be able to tell it was built. Adding a track turned out to be
   * the ordinary case, so the DEFAULT flipped and the gate did not: it is
   * still a SECOND gate rather than a floor change (`file.track.set` is
   * already maintainer-floored, so this answers *whether*, not *who*), and an
   * explicit `false` here — or inherited from the org — still refuses the
   * write to an owner. Only the unset reading changed, on the client and at
   * the perimeter alike; a project or org that already chose keeps its choice.
   *
   * RENAME AND DRAG-TO-REORDER ARE DELIBERATELY NOT GATED ON THIS. Both already
   * shipped before the setting existed, which must not take an existing
   * capability away from a project that switches this OFF. They stay
   * maintainer-only, which is what they were.
   *
   * NOTE HOW THIS DIFFERS FROM `cellEditingFloor` ABOVE. Two differences now.
   * Shape: that one names a role FLOOR as well as answering whether, while
   * this is a bare whether riding `file.track.set`'s existing MAINTAINER
   * floor. And enforcement: THIS ONE IS CHECKED ON THE SERVER and that one is
   * not, because no import or re-import path emits `file.track.set`, so
   * enforcing it at the perimeter breaks nothing. On stranding they AGREE,
   * because both govern removal as well as insertion. Switching
   * this off strands — three user-added tracks become un-deletable and
   * un-recolourable until it goes back on. That is Sam's call (2026-08-22) and
   * it is the coherent one for a structural switch: the tracks keep working and
   * keep playing, they simply stop being editable, which is exactly what "turn
   * track editing off" should mean.
   */
  allowTrackEditing?: boolean
  /**
   * AQU-1758 (Sam's decision 7): does the media view show its dubbing tools —
   * the top bar's Film button and the timeline's Sources menu? Unset, a
   * project of books and documents hides them and any other shows them
   * (lib/media/film-and-sources.ts). Only shows or hides controls; it is not
   * a permission, and nothing on the server reads it.
   */
  filmAndSources?: boolean
  /**
   * AQU-1246: does this project get the experimental Autopilot surface at all?
   *
   * OFF unless an owner or lead explicitly turns it on, and OFF means the
   * surfaces are ABSENT — no pill, no overview panel, no settings entry —
   * rather than present-and-disabled. Autopilot is an experiment; before this
   * key the only gate was a device-local switch every member could flip in one
   * click, so the feature was effectively on-by-one-click for every project in
   * production (Joel, 2026-09-10).
   *
   * This is the ONE key below the maintainer settings floor: a patch that
   * changes only this is admitted at project_lead(500)+, mirroring the
   * `terminology` carve-out. That is deliberate — deciding whether your own
   * project may try an experiment is a lead's call, and it hands them nothing
   * else (AI config, languages, health thresholds all stay maintainer-gated).
   * The server re-derives the same "only this key changed" test and is
   * authoritative (auth-worker/src/routes/project-settings.ts).
   *
   * Turning it back OFF hides the surfaces but does not stop a run — the
   * auth-worker cron owns run lifecycle, and stopping work is what Stop is
   * for. Projects already using Autopilot via the legacy device-local flag
   * keep it; see `isAutopilotVisible` in src/lib/features/flags.ts.
   */
  autopilotEnabled?: boolean
  /**
   * AQU-2041: when on, a project lead can create, edit, and assign voices on
   * the lanes they can write. Absent or false keeps voice management at
   * maintainer. Only a maintainer can change this key. Turning it off leaves
   * voices that were already created.
   */
  projectLeadsManageVoices?: boolean
  /**
   * AQU-1937: the per-project "Smart Extensions" switch. Absent / false = the
   * project is exactly today's Aquilla: the native editor, the built-in
   * importers, and no extensions UI or routes (auth-worker refuses the tools
   * API). True = the extensions UI, the Smart Extension editor as the default
   * (switch-back stays) and extension importers (the first-party Door43 one)
   * in Import. Maintainer (600)+, the ordinary settings floor.
   */
  smartExtensionsEnabled?: boolean
  /**
   * Smart edits for the whole project: underlines on wordings the team has
   * corrected elsewhere, with the correction offered. Absent / true = on;
   * false = no member's editor asks for them. Maintainer (600)+, the ordinary
   * settings floor. The suggestions are computed in auth-worker
   * (routes/ai-smart-edits.ts) from the project's own commit history.
   */
  smartEditsEnabled?: boolean
  /**
   * AQU-2969: whether this project may publish a book at a public link that
   * Seed Bible can open. Absent / false = no new links, and existing ones stop
   * working until it is on again. Maintainer (600)+, the ordinary settings
   * floor; sync-worker enforces it (sync-worker/src/published/route.ts).
   */
  publishedBiblesEnabled?: boolean
  /**
   * AQU-186: minimum role level required to trigger a harmonization sweep on
   * this project. Default (absent) = project_lead (500). Configurable up to
   * maintainer (600); lowering below project_lead is not allowed (hard floor).
   */
  harmonize_min_role?: "project_lead" | "maintainer"
  /** Synced voice profiles (voice library, cast, default voice, engine). The
   *  Gemini apiKey is deliberately omitted — it stays device-local. */
  ttsSettings?: Omit<ProjectTtsSettings, "apiKey">
  /** Project terminology / glossary concepts. Synced to Postgres via the same
   *  top-level key mechanism as `rules`. Absent → no terminology enforcement. */
  terminology?: Concept[]
  /** Authored living-memory guidance entries (instructions + standards). */
  livingMemoryEntries?: LivingMemoryEntry[]
  /** The project's skopos/Paratext translation brief. Synced like
   *  `livingMemoryEntries` — replacing this key replaces the whole object.
   *  Absent → no brief authored yet. See
   *  docs/superpowers/specs/2026-06-17-translation-brief-design.md. */
  translationBrief?: TranslationBrief
  /**
   * AI-draft context budget (Phase 0). Currently just how many preceding
   * committed-target cells to feed the draft as discourse left-context. Synced
   * like other top-level keys; absent → DEFAULT_DRAFT_CONTEXT applies.
   * See docs/superpowers/specs/2026-06-18-paragraph-drafting-retrieval-context-design.md (D10).
   */
  draftContext?: DraftContextSettings
  /**
   * Persisted interlinear alignment seeds (AQU-207). Each entry is a
   * (srcToken, tgtToken, weight) triple; positive weight = confirmed,
   * negative = invalidated. Synced additively the same way as `terminology`.
   */
  alignmentSeeds?: import("@/lib/completion/interlinear").AlignmentSeed[]
  /**
   * Bible Aquifer reference data (bibletranslation.org). AQU-460 derive-on-read:
   * this is the EXPLICIT user override only. When absent, the effective value
   * is derived — on for scripture projects, off otherwise — and is NEVER
   * persisted just by viewing/loading a project. An explicit `true`/`false`
   * here always wins. Read server-side by the agent and the aquifer routes via
   * auth-worker/src/lib/aquifer/gate.ts (mirrors the same derivation).
   * See docs/superpowers/specs/2026-06-13-aquifer-integration-design.md.
   */
  bibleResourcesEnabled?: boolean
  /**
   * The team's default Parallel Bibles versions (helloao translation ids, in
   * panel order). A translator with no pins of their own for this project sees
   * these. Project lead (500)+ may set them — a patch that changes only this
   * key is a carve-out below the maintainer floor, validated and re-checked by
   * the server (db/shared/parallel-bible-versions.ts).
   */
  parallelBibleVersions?: string[]
  /**
   * AQU-1686: one explicit switch per Bible data enrichment
   * (db/shared/bible-enrichments.ts). A missing id means that enrichment's
   * default, and `bibleResourcesEnabled` off turns every one of them off.
   * Maintainer floor, like the rest of the blob. Read server-side through the
   * `bible_enrichments` generated column (auth-worker/src/lib/aquifer/gate.ts).
   */
  bibleEnrichments?: import("../../../db/shared/bible-enrichments").BibleEnrichmentSettings
  /**
   * AQU-1688: facts about the target language that Bible data checks need,
   * one optional slot each (db/shared/language-profile.ts). A check whose slot
   * is empty is dormant. Maintainer floor, like the rest of the blob. Written
   * whole, so a writer merges over the stored value to keep other slots.
   */
  languageProfile?: import("../../../db/shared/language-profile").LanguageProfile
  /**
   * AQU-1691: the decision log — the team's answers to Autopilot's questions
   * (db/shared/project-facts.ts). Typed `unknown[]` on purpose: read it
   * through `readProjectFacts`, and write it with `upsertProjectFact` /
   * `removeProjectFact`, which keep an entry this version cannot read.
   * Maintainer floor, like the rest of the blob; an answer on a question card
   * writes it server-side (db/shared/project-facts-write.ts).
   */
  projectFacts?: unknown[]
  /**
   * AQU-1692: maintainers' corrections of who speaks a Bible Knowledge Pack
   * speech, and to whom, keyed by speech id (db/shared/bible-voice-overrides.ts).
   * Maintainer floor, like the rest of the blob; the settings route refuses a
   * malformed map.
   */
  bibleVoiceOverrides?: import("../../../db/shared/bible-voice-overrides").BibleVoiceOverrides
  /**
   * Knowledge base drafting toggle (spec docs/superpowers/specs/2026-08-07-knowledge-base-design.md).
   * When true, translation generation + predictions inject KB string-search
   * snippets into draft prompts. Agent access to the KB is NOT gated by this.
   * Default false. Read server-side by the draft tool via
   * auth-worker/src/lib/knowledge/gate.ts.
   */
  knowledgeBaseEnabled?: boolean
  /**
   * DCS (Door43) external-upstream cursor (spec §8). Present when this project is
   * a DCS-linked source/"adapter" project — pins it to a Door43 release so the
   * freshness/delta engine can ask "am I out of date?". Written by the Door43
   * importer; replacing this key replaces the whole cursor object.
   * See docs/superpowers/specs/2026-07-06-dcs-importer-design.md §8.
   */
  dcsUpstream?: import("@/lib/dcs/types").DcsCursor
  /**
   * Complete target-language lane registry, including the project's primary
   * lane (the same tag as `targetLanguage`). There is no implicit '' default
   * lane — every lane is an explicit entry. Opaque BCP-47-ish tags; order =
   * display order (primary first).
   */
  targetLanes?: string[]
  /**
   * AQU-601: archived lanes — a subset of `targetLanes` tags. Archived lanes
   * stay registered (their cell data and deep links keep working) but are
   * hidden by default in the workspace lane switcher and the settings manager.
   * Archiving never removes a lane from `targetLanes`; restoring just drops the
   * tag from here. Case-insensitive to match the lane-registry dedupe rule.
   */
  archivedLanes?: string[]
  /**
   * AQU-1271: project affix inventory for terminology source-term matching.
   * Replacing this key replaces the whole object.
   */
  termMatching?: import("@/lib/terminology/types").TermMatchingSettings
  /**
   * AQU-634: per-project opt-out for USFM front matter. When true, a USFM import
   * (primary upload, Paratext project, DCS/Door43 resource, and target-language
   * matching) EXCLUDES book-name/running-header/TOC, main title, and the whole
   * introduction block — restoring the AQU-585 filtering for Biblica-style
   * projects. Absent/false (the default) imports front matter as translatable
   * cells. In-body section headings and Psalm titles import in both modes.
   */
  importExcludeFrontMatter?: boolean
  /** AQU-1720: what one imported cell is for docx/txt/md uploads. `paragraph`
   *  emits one cell per non-empty paragraph with no sentence split and no
   *  length cap — the unit a dubbing/podcast project generates one voice clip
   *  for. Absent/`sentence` (the default) keeps the segmenting behaviour that
   *  suits subtitle and document work. Formats whose cell identity comes from
   *  the format itself (USFM verses, subtitle cues, key/value resources) are
   *  unaffected. */
  importCellUnit?: CellUnit
  /** Typing " or ' in the translation editor produces curly quotes in the
   *  target language's style (src/lib/richtext/smart-quotes.ts). Absent/false
   *  (the default) leaves straight quotes alone. */
  smartQuotes?: boolean
  /** AQU-646 SUB-53: dubbing (the default, and the meaning of absent) or
   *  audio-first. See the AudioTimingMode doc comment in parsers/types.ts. */
  audioTimingMode?: AudioTimingMode
  /**
   * The agent team's autonomy dial (v3 of the agent social workspace):
   * whether the team may pick up work on its own (`initiative`), whether it
   * responds to human edits it sees land (`react`), and what either loop is
   * allowed to do (`scope`). Absent means ALL OFF — the behaviour of every
   * project that never opted in — and is read that way server-side too, so a
   * missing key can never be mistaken for consent. Project-wide rather than
   * device-local on purpose: autonomy only one collaborator could see would
   * be autonomy nobody agreed to. See `@/lib/agent/agent-mode`.
   */
  agentMode?: import("@/lib/agent/agent-mode").AgentMode
  /**
   * AQU-646: may anyone below maintainer move a chip on the timeline?
   *
   * Sam, 2026-08-20: "It needs to be a very active decision to go mess around
   * with subtitle VTT timings." The imported timings are the client's own work
   * and the one thing in the project that nobody here should be adjusting by
   * accident — a stray drag silently moves a line for everybody, and there is
   * no second copy to compare against.
   *
   * Deliberately NOT scoped to project lead: Sam asked for leads to be locked
   * too, on the grounds that they can mess it up just as unintentionally. Only
   * a maintainer can unlock, which this needs no code to arrange — the settings
   * route already refuses every write below maintainer.
   */
  timingLocked?: boolean
  /**
   * AQU-1180: drop author fields from every agent-facing read. `'none'` means
   * `lastEditor`/`author` are ABSENT from the payload (not blanked), even for
   * a credential minted with `pii`. Absent/any other value is the default
   * (pseudonymous ids). Not agent-writable (`POLICY_SETTINGS_KEYS`).
   */
  agentAuthorship?: "none"
  /**
   * AQU-934: per-file genre assignment — fileId → genre id from the vocabulary
   * in `src/lib/rules/file-genre.ts`. Human-set (a model may only suggest); an
   * entry OVERRIDES the genre derived from a scripture book code and is the
   * ONLY way a non-scripture document gets one, so genre-scoped style rules
   * reach every cell of a classified document. Files with no entry keep
   * deriving from their book code, so this map stays small — bounded by file
   * count (tens of entries), not by content, which is why it belongs in the
   * settings blob rather than its own table. Replacing this key replaces the
   * whole map: writers must send the full merged object.
   */
  fileGenres?: Record<string, string>
  /**
   * AQU-1075: which settings this project copies from its upstream, and which
   * of those the maintainer has detached. Absent on a project that has not
   * been offered the choice. The server owns `knowledgeDocCopies`.
   */
  inheritedFromLink?: InheritedFromLink
}

/** Absent means dubbing — the behaviour every project had before SUB-53. */
export function resolveAudioTimingMode(
  settings: Pick<ProjectWideSettings, "audioTimingMode"> | null | undefined,
): AudioTimingMode {
  return settings?.audioTimingMode === "audioFirst" ? "audioFirst" : "dubbing"
}

/**
 * ABSENT MEANS LOCKED — the opposite of the "absent = the behaviour we had
 * before" rule every other setting in this file follows, and deliberately so.
 *
 * A lock that has to be switched on protects nothing until somebody remembers
 * to switch it on, which for a safeguard against ACCIDENTS is the wrong way
 * round. So the only value that unlocks is an explicit `false`, and anything
 * else — missing, malformed, a stale client's `undefined` — locks.
 *
 * The consequence is worth naming: every project that exists locks the moment
 * this ships, and nobody below maintainer can move a chip until someone
 * unlocks it. That is what Sam asked for ("default to locked for everyone").
 */
export function resolveTimingLocked(
  settings: Pick<ProjectWideSettings, "timingLocked"> | null | undefined,
): boolean {
  return settings?.timingLocked !== false
}

/**
 * The role level `cellLabelFloor` admits. Never null: an absent key, and any
 * value this build does not recognise, read as MAINTAINER — the highest rung
 * offered, so a tier a newer client invents can never LOWER the floor here.
 * Keep in lock-step with `db/shared/cell-label-floor.ts`.
 */
export function resolveCellLabelFloor(
  settings: Pick<ProjectWideSettings, "cellLabelFloor"> | null | undefined,
): RoleLevel {
  return settings?.cellLabelFloor === "project_lead" ? ROLE.PROJECT_LEAD : ROLE.MAINTAINER
}

/**
 * The role level `milestoneFloor` admits. Never looser than maintainer: an
 * absent key, and any value this build does not recognise, stay there.
 * `db/shared/milestone-floor.ts` is the copy the events route uses.
 */
export function resolveMilestoneFloor(
  settings: Pick<ProjectWideSettings, "milestoneFloor"> | null | undefined,
): RoleLevel {
  return milestoneFloorLevel(settings?.milestoneFloor) === ROLE.PROJECT_LEAD
    ? ROLE.PROJECT_LEAD
    : ROLE.MAINTAINER
}

/**
 * The role level `cellEditingFloor` admits, or `null` for "nobody".
 *
 * `null` is the answer for "none", for an absent key, and for any value this
 * build does not recognise — a tier a newer client invents must not read as
 * permission on an older one.
 *
 * THIS IS THE DECISION, not a mirror of one. Since 2026-09-09 the sync worker
 * does not check the tier at all (see its authorize.ts for why), so the
 * affordances gated on this function are what the setting means. The other
 * reader is auth-worker's agent staging, through the shared mapping in
 * `db/shared/cell-editing-floor.ts` — an apply button is a button too. Keep
 * this function and that one in lock-step.
 */
export function resolveCellEditingFloor(
  settings: Pick<ProjectWideSettings, "cellEditingFloor"> | null | undefined,
): RoleLevel | null {
  switch (settings?.cellEditingFloor) {
    case "maintainer":
      return ROLE.MAINTAINER
    case "project_lead":
      return ROLE.PROJECT_LEAD
    case "contributor":
      return ROLE.CONTRIBUTOR
    case "reviewer":
      return ROLE.REVIEWER
    case "commenter":
      return ROLE.COMMENTER
    default:
      return null
  }
}

/**
 * Who last saved the shared settings, as the identity worker sends it: the
 * saver's user id (`project_settings.updated_by`, a number, or a string id for
 * an agent-sourced save). The object form is what this type used to promise
 * and the server never sent; it stays accepted so a server that does send a
 * name is shown it. Read it through `settingsEditorName`.
 */
export type ProjectSettingsEditor = number | string | { id: number; username: string } | null

/** The saver's username when the response carries one, else null. A bare id
 *  is not a name: the General page printed "Last edited by undefined" by
 *  reading `.username` off a number (walk 10-02). */
export function settingsEditorName(editor: ProjectSettingsEditor | undefined): string | null {
  if (editor == null || typeof editor !== "object") return null
  return typeof editor.username === "string" && editor.username !== "" ? editor.username : null
}

export interface ProjectSettingsResponse {
  /**
   * AQU-2342: the agent's legacy free-text brief (`project_briefs`), sent while
   * the project has stored no `translationInstructions`, so the copilot
   * migrates on read from exactly the sources the server paths do. "" or
   * absent otherwise (and on a server that predates it).
   */
  legacyProjectBriefText?: string
  version: number
  updatedAt: string
  updatedBy: ProjectSettingsEditor
  settings: ProjectWideSettings
  /**
   * AQU-1083: the org default this project inherits when `settings` carries no
   * `countStructuralCells` of its own. Null when the project has no org.
   *
   * It rides on THIS response rather than the project record because this is
   * the one an open editor re-reads — on a remote change frame and on window
   * focus — so an org-level flip reaches a workspace that is already open.
   * Optional: a server that predates this simply omits it.
   */
  orgCountStructuralCells?: boolean | null
  /**
   * AQU-1771: the org's defaults for how many validations a cell / a take
   * needs, used when `settings` carries no `validationCount` /
   * `validationCountAudio` of its own. Null when the org set none (or the
   * project has no org); then the threshold is 1.
   */
  orgValidationCount?: number | null
  orgValidationCountAudio?: number | null
  /**
   * AQU-1768: the org's media defaults (valid values only; empty when it set
   * none). A project with no value of its own for one of these keys follows
   * the org's; the server gates resolve the same way.
   */
  orgMediaDefaults?: MediaDefaults
  /**
   * AQU-2647: the organization's source-text floor, used when `settings`
   * carries no `sourceTextFloor` of its own. Null when the org set none (or
   * the project has no org); then the floor is Maintainer.
   */
  orgSourceTextFloor?: SourceTextTier | null
  /**
   * AQU-1771: the rest of the org's policy this project's surfaces apply —
   * both visibility floors, assignment authority, the repetition default, the
   * export floor — carried here so a member outside the org gets the org's
   * real values. Optional: a server that predates it omits it. See
   * src/lib/sync/project-org-policy.ts.
   */
  orgPolicy?: ProjectOrgPolicy
  /** AQU-1771: each visibility floor as the org sets it, as this project sets it, and as enforced. */
  visibilityFloors?: ProjectVisibilityFloors
  /** AQU-2305: the import floor as the org sets it, as this project sets it, and as enforced. */
  importFloor?: VisibilityFloorView
  /** Lane rows. Optional: a server that predates AQU-1418 omits them. */
  lanes?: ProjectLaneView[]
}

export interface ProjectLaneView {
  id: string
  role: "source" | "target"
  /**
   * AQU-1592: the freeform language the user typed, never derived. Null on a
   * row that predates migration 0152, and absent from a server that predates
   * it — read it through `laneLanguage` / `laneDisplayName`
   * (src/lib/lanes/lane-display.ts), which fall back to `name`.
   */
  language?: string | null
  /** Optional display override. Null means "display the language". */
  name: string | null
  /** Optional BCP 47 override. Null means "derive from the language on read". */
  langCode: string | null
  legacyTag: string | null
  position: number
  archivedAt: string | null
  /**
   * AQU-1954: does every file owe audio in this language? Off, a file counts
   * this language's audio only once it has a recording in it. Absent from a
   * server that predates migration 0173, which reads as off.
   */
  recordsAudio?: boolean
  /**
   * Media redesign slice 1: what this language delivers — Text, Audio, or
   * Text and audio. Null is "not chosen yet" (a language that had "Records
   * audio" on before this existed), which counts as before and asks for a
   * choice. Absent from a server that predates migration 0187.
   */
  delivers?: LaneDelivers | null
}

export type PatchResult =
  | { kind: "ok"; value: ProjectSettingsResponse }
  | { kind: "conflict"; latest: ProjectSettingsResponse }
  | { kind: "forbidden"; required: number; role: number }
  | { kind: "error"; status: number; message: string }

/** The `{error}` an API refusal carries, or the raw body when it is not that. */
function errorMessageFrom(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown }
    if (typeof parsed?.error === "string" && parsed.error.trim()) return parsed.error
  } catch {
    /* not JSON — the body is the best message there is */
  }
  return body
}

function authHeaders(jwt: string): HeadersInit {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${jwt}`,
  }
}

export type RenameLaneResult =
  | { kind: "ok"; lane: ProjectLaneView }
  | { kind: "duplicate" }
  /** AQU-1592: the code override is not a well-formed BCP 47 tag. */
  | { kind: "malformed_code" | "too_long" | "forbidden" }
  | { kind: "error"; message: string }

async function laneValidationFailure(res: Response): Promise<"malformed_code" | "too_long" | "forbidden" | null> {
  if (res.status === 403) return "forbidden"
  if (res.status !== 400) return null
  const body = await res.json().catch(() => null) as { error?: unknown } | null
  return body?.error === "malformed_code" || body?.error === "too_long" ? body.error : null
}

/**
 * AQU-1592: the identity fields the languages screen may edit. Omit a field to
 * leave it as it is; `null` on `name` or `code` clears that override.
 */
export interface LaneIdentityEdit {
  name?: string | null
  language?: string
  code?: string | null
}

/** PATCH /api/v2/projects/:id/lanes/:laneId. Language-edit floor. */
export async function renameProjectLane(
  jwt: string,
  projectId: string,
  laneId: string,
  edit: string | LaneIdentityEdit,
  apiUrl: string = FRONTIER_API_URL,
): Promise<RenameLaneResult> {
  const patchBody: LaneIdentityEdit = typeof edit === "string" ? { name: edit } : edit
  let res: Response
  try {
    res = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/lanes/${encodeURIComponent(laneId)}`,
      {
        method: "PATCH",
        headers: authHeaders(jwt),
        body: JSON.stringify(patchBody),
      },
    )
  } catch (e) {
    return { kind: "error", message: e instanceof Error ? e.message : String(e) }
  }
  if (res.status === 409) return { kind: "duplicate" }
  const failure = await laneValidationFailure(res)
  if (failure) return { kind: failure }
  if (!res.ok) {
    return { kind: "error", message: `rename failed (${res.status})` }
  }
  const body = (await res.json()) as { lane: ProjectLaneView }
  return { kind: "ok", lane: body.lane }
}

export type CreateLaneResult =
  | { kind: "ok"; lane: ProjectLaneView }
  | { kind: "duplicate" }
  /** AQU-1592: the code override is not a well-formed BCP 47 tag. */
  | { kind: "malformed_code" | "too_long" | "forbidden" }
  | { kind: "error"; message: string }

/** POST /api/v2/projects/:id/lanes. Language-edit floor. */
export async function createProjectLane(
  jwt: string,
  projectId: string,
  /** AQU-1784: `allowDuplicateName` accepts a display name that duplicates an
   *  active lane's — sent by the languages screen, which shows the collision
   *  inline before the save. Omitted everywhere else, where a duplicate is
   *  still refused with `{ kind: "duplicate" }`. */
  input: {
    name: string
    language: string
    code?: string | null
    allowDuplicateName?: boolean
    /** Media redesign slice 1: what the language delivers. Omitted, Text. */
    delivers?: LaneDelivers
    /** AQU-2355: who else gets the new lane, from {@link fetchNewLaneGrantCandidates}.
     *  Omitted, nobody below Maintainer does (a lane-less project's first lane
     *  still reaches its members). */
    grants?: NewLaneGrantPicks
  },
  apiUrl: string = FRONTIER_API_URL,
): Promise<CreateLaneResult> {
  let res: Response
  try {
    res = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/lanes`,
      {
        method: "POST",
        headers: authHeaders(jwt),
        body: JSON.stringify(input),
      },
    )
  } catch (e) {
    return { kind: "error", message: e instanceof Error ? e.message : String(e) }
  }
  if (res.status === 409) return { kind: "duplicate" }
  const failure = await laneValidationFailure(res)
  if (failure) return { kind: failure }
  if (!res.ok) return { kind: "error", message: `create failed (${res.status})` }
  const body = (await res.json()) as { lane: ProjectLaneView }
  return { kind: "ok", lane: body.lane }
}

/** AQU-2355: one person the create-lane step offers. */
export interface NewLanePersonCandidate {
  userId: number
  username: string
  displayName: string | null
  /** The highest role they hold on the other lanes listed. */
  roleLevel: number
  laneNames: string[]
}

/** AQU-2355: one team the create-lane step offers. */
export interface NewLaneTeamCandidate {
  groupId: number
  name: string
  roleLevel: number
  memberCount: number
  laneNames: string[]
}

export interface NewLaneGrantCandidates {
  people: NewLanePersonCandidate[]
  teams: NewLaneTeamCandidate[]
}

export interface NewLaneGrantPicks {
  userIds?: number[]
  teamIds?: number[]
}

/**
 * AQU-2355: the people and teams on this project's other lanes, which the
 * create-lane step lists (unticked). Null when it could not be read — the step
 * then offers nobody, and the lane is still created.
 */
export async function fetchNewLaneGrantCandidates(
  jwt: string,
  projectId: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<NewLaneGrantCandidates | null> {
  try {
    const res = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/lanes/grant-candidates`,
      { headers: authHeaders(jwt) },
    )
    if (!res.ok) return null
    const body = (await res.json()) as Partial<NewLaneGrantCandidates>
    return { people: body.people ?? [], teams: body.teams ?? [] }
  } catch {
    return null
  }
}

export type SetLaneDeliversResult =
  | { kind: "ok"; lane: ProjectLaneView | null }
  /** The caller is below the project's language-edit floor. */
  | { kind: "forbidden" }
  | { kind: "error"; message: string }

/** Media redesign slice 1: POST /api/v2/projects/:id/lanes/:laneId/delivers. */
export async function setProjectLaneDelivers(
  jwt: string,
  projectId: string,
  laneId: string,
  delivers: LaneDelivers,
  apiUrl: string = FRONTIER_API_URL,
): Promise<SetLaneDeliversResult> {
  let res: Response
  try {
    res = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/lanes/${encodeURIComponent(laneId)}/delivers`,
      {
        method: "POST",
        headers: authHeaders(jwt),
        body: JSON.stringify({ delivers }),
      },
    )
  } catch (e) {
    return { kind: "error", message: e instanceof Error ? e.message : String(e) }
  }
  if (res.status === 403) return { kind: "forbidden" }
  if (!res.ok) return { kind: "error", message: `save failed (${res.status})` }
  const body = (await res.json().catch(() => null)) as { lane?: ProjectLaneView } | null
  return { kind: "ok", lane: body?.lane ?? null }
}

/** POST /api/v2/projects/:id/lanes/:laneId/archive. */
export async function setProjectLaneArchived(
  jwt: string,
  projectId: string,
  laneId: string,
  archived: boolean,
  apiUrl: string = FRONTIER_API_URL,
): Promise<{ kind: "ok" } | { kind: "error"; message: string }> {
  let res: Response
  try {
    res = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/lanes/${encodeURIComponent(laneId)}/archive`,
      {
        method: "POST",
        headers: authHeaders(jwt),
        body: JSON.stringify({ archived }),
      },
    )
  } catch (e) {
    return { kind: "error", message: e instanceof Error ? e.message : String(e) }
  }
  if (!res.ok) return { kind: "error", message: `archive failed (${res.status})` }
  return { kind: "ok" }
}

/** AQU-1464: the newest target edit in one lane, as the archive dialog shows it. */
export interface LaneLastChange {
  /** Epoch milliseconds of the edit. */
  at: number
  /** The editing member's username, or null when the row records no editor. */
  by: string | null
}

/**
 * `lastChange: null` means the lane has genuinely never been edited — the
 * server answered. An `error` means the lookup FAILED and the answer is
 * unknown; callers must say so rather than rendering "no changes yet", which
 * would read as a safe-to-archive signal the server never gave.
 */
export type LaneLastChangeResult =
  | { kind: "ok"; lastChange: LaneLastChange | null }
  | { kind: "error"; message: string }

/**
 * GET /api/v2/projects/:id/lanes/:laneId/last-change. Language-edit floor —
 * the same one that guards archiving, so a Contributor gets 403 → `error`.
 */
export async function fetchLaneLastChange(
  jwt: string,
  projectId: string,
  laneId: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<LaneLastChangeResult> {
  let res: Response
  try {
    res = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/lanes/${encodeURIComponent(laneId)}/last-change`,
      { method: "GET", headers: authHeaders(jwt) },
    )
  } catch (e) {
    return { kind: "error", message: e instanceof Error ? e.message : String(e) }
  }
  if (!res.ok) return { kind: "error", message: `last-change failed (${res.status})` }
  let body: { lastChange?: { at?: unknown; by?: unknown } | null }
  try {
    body = (await res.json()) as typeof body
  } catch (e) {
    return { kind: "error", message: e instanceof Error ? e.message : String(e) }
  }
  const raw = body.lastChange
  if (!raw) return { kind: "ok", lastChange: null }
  // Defend the formatter: a non-finite or non-positive stamp would render as an
  // "Invalid date" or a 1970 date, which is worse than admitting we don't know.
  const at = typeof raw.at === "number" ? raw.at : Number(raw.at)
  if (!Number.isFinite(at) || at <= 0) return { kind: "ok", lastChange: null }
  return { kind: "ok", lastChange: { at, by: typeof raw.by === "string" && raw.by ? raw.by : null } }
}

/**
 * Discriminated GET outcome so callers can tell "the server answered and
 * there are no settings for you" apart from "the request failed".
 *
 * - `{ok:true, value}`      — 200; the parsed settings row.
 * - `{ok:true, value:null}` — 403/404; the server ANSWERED: no settings exist
 *   for this caller (no access / project unknown). Definitive — treat as
 *   fetched.
 * - `{ok:false}`            — transport failure, 401 (expired token), or 5xx.
 *   The settings state is UNKNOWN; callers gating a destructive-if-wrong
 *   affordance (the DCS source lockdown) must stay fail-closed and retry
 *   later rather than treating this as "no settings".
 */
export type FetchProjectSettingsResult =
  | { ok: true; value: ProjectSettingsResponse | null }
  | { ok: false; status: number; message: string }

/** GET /api/v2/projects/:id/settings with a fail-closed-capable outcome. */
export async function fetchProjectSettingsResult(
  jwt: string,
  projectId: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<FetchProjectSettingsResult> {
  let res: Response
  try {
    res = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/settings`,
      { headers: authHeaders(jwt) },
    )
  } catch (e) {
    return { ok: false, status: 0, message: e instanceof Error ? e.message : String(e) }
  }
  if (res.ok) {
    try {
      return { ok: true, value: (await res.json()) as ProjectSettingsResponse }
    } catch (e) {
      return { ok: false, status: res.status, message: e instanceof Error ? e.message : String(e) }
    }
  }
  // 403/404: definitive "no settings for this caller" — the server answered.
  if (res.status === 403 || res.status === 404) return { ok: true, value: null }
  const text = await res.text().catch(() => "")
  return { ok: false, status: res.status, message: text }
}

/**
 * GET /api/v2/projects/:id/settings — legacy null-collapsing shape.
 *
 * Returns null on 403/404 (caller has no access or project doesn't exist
 * server-side) and on any transport/server failure — callers fall back to
 * local IDB. Consumers that must distinguish "no settings" from "request
 * failed" (fail-closed gates like the DCS source lockdown) must use
 * `fetchProjectSettingsResult` instead.
 */
export async function fetchProjectSettings(
  jwt: string,
  projectId: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<ProjectSettingsResponse | null> {
  const out = await fetchProjectSettingsResult(jwt, projectId, apiUrl)
  return out.ok ? out.value : null
}

/**
 * PATCH /api/v2/projects/:id/settings. The HTTP handler replaces the entire
 * settings blob (no per-key merge). The four retired lane keys are omitted
 * here; the server rejects a body that includes them and keeps the stored
 * copies. Per-key merge is only available via the `useProjectSettings` hook
 * and the Agent API PatchSettings command. Caller must include
 * `ifMatchVersion`; mismatched version returns `{kind: "conflict", latest}`.
 * Sub-PROJECT_LEAD callers get `{kind: "forbidden", required, role}`.
 */
/** Drop the retired language keys. The server rejects a body that includes them. */
function settingsForPatch(settings: ProjectWideSettings): ProjectWideSettings {
  const next: ProjectWideSettings = { ...settings }
  for (const key of RETIRED_LANE_SETTINGS_KEYS) delete next[key]
  return next
}

export async function patchProjectSettings(
  jwt: string,
  projectId: string,
  settings: ProjectWideSettings,
  ifMatchVersion: number,
  apiUrl: string = FRONTIER_API_URL,
): Promise<PatchResult> {
  // Before the request and after it: a read in flight across this write may
  // hold the row from before it (project-settings-shared-read.ts).
  noteProjectSettingsWrite(projectId)
  try {
    return await sendProjectSettingsPatch(jwt, projectId, settings, ifMatchVersion, apiUrl)
  } finally {
    noteProjectSettingsWrite(projectId)
  }
}

async function sendProjectSettingsPatch(
  jwt: string,
  projectId: string,
  settings: ProjectWideSettings,
  ifMatchVersion: number,
  apiUrl: string,
): Promise<PatchResult> {
  let res: Response
  try {
    res = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/settings`,
      {
        method: "PATCH",
        headers: authHeaders(jwt),
        body: JSON.stringify({ settings: settingsForPatch(settings), ifMatchVersion }),
      },
    )
  } catch (e) {
    return { kind: "error", status: 0, message: e instanceof Error ? e.message : String(e) }
  }

  if (res.ok) {
    const value = (await res.json()) as ProjectSettingsResponse
    return { kind: "ok", value }
  }
  if (res.status === 409) {
    const body = (await res.json()) as {
      latest?: ProjectSettingsResponse
      current?: ProjectSettingsResponse
    }
    const latest = body.latest ?? body.current
    if (latest) return { kind: "conflict", latest }
    return { kind: "error", status: res.status, message: t("org.sync.versionConflictError") }
  }
  if (res.status === 403) {
    const body = (await res.json().catch(() => ({}))) as { required?: number; role?: number }
    return { kind: "forbidden", required: body.required ?? 500, role: body.role ?? 0 }
  }
  // AQU-1943: the server's refusals carry `{error}`, and a settings refusal is
  // now something a user has to read (the TTS cap names the limit and their
  // actual count). Handing the raw JSON to a toast showed them the braces.
  const text = await res.text().catch(() => "")
  return { kind: "error", status: res.status, message: errorMessageFrom(text) }
}

/**
 * AQU-2101: what the voice copy did.
 * `saved` — the server accepted it. Apply the same copy locally.
 * `unsaved` — the request never landed (network, 5xx, version conflict)
 * after a few tries. Do not paint a local copy the server does not have.
 * `refused` — the server rejected the body or the role. Same: leave local alone.
 */
export type SplitCastCopyStatus = "saved" | "unsaved" | "refused"

/** What the per-item voice route made of an edit (AQU-2940). */
export type TtsOpsResult =
  | { kind: "ok"; version: number; changed: boolean }
  /**
   * The server cannot take per-item edits: an older worker without the route,
   * or one whose voice tables are not there yet. Save the whole value instead.
   */
  | { kind: "unsupported" }
  | { kind: "forbidden"; required: number; role: number }
  | { kind: "error"; status: number; message: string }

const TTS_OPS_ATTEMPTS = 2

/**
 * AQU-2940: send one voice or cast edit as the ops it amounts to. The server
 * writes only the rows the ops name, so a rename costs one voice however
 * large the cast is, and two people casting different lines both keep their
 * change. No version is sent: each op is a set, not a delta.
 */
export async function postProjectTtsOps(
  jwt: string,
  projectId: string,
  ops: readonly TtsOp[],
  apiUrl: string = FRONTIER_API_URL,
): Promise<TtsOpsResult> {
  // Before the request and after it, as for the whole-document save: a read in
  // flight across this write may hold the row from before it.
  noteProjectSettingsWrite(projectId)
  try {
    let last: TtsOpsResult = { kind: "error", status: 0, message: "" }
    for (let attempt = 0; attempt < TTS_OPS_ATTEMPTS; attempt++) {
      last = await sendProjectTtsOps(jwt, projectId, ops, apiUrl)
      // 409 is "the settings changed while this was being written". The ops
      // are still what the person meant, so they are sent once more as they are.
      if (last.kind !== "error" || last.status !== 409) return last
    }
    return last
  } finally {
    noteProjectSettingsWrite(projectId)
  }
}

async function sendProjectTtsOps(
  jwt: string,
  projectId: string,
  ops: readonly TtsOp[],
  apiUrl: string,
): Promise<TtsOpsResult> {
  let res: Response
  try {
    res = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/settings/tts`,
      { method: "POST", headers: authHeaders(jwt), body: JSON.stringify({ ops }) },
    )
  } catch (e) {
    return { kind: "error", status: 0, message: e instanceof Error ? e.message : String(e) }
  }
  if (res.ok) {
    const body = (await res.json().catch(() => ({}))) as { version?: unknown; changed?: unknown }
    return {
      kind: "ok",
      version: typeof body.version === "number" ? body.version : 0,
      changed: body.changed !== false,
    }
  }
  if (res.status === 404 || res.status === 405 || res.status === 501) return { kind: "unsupported" }
  if (res.status === 403) {
    const body = (await res.json().catch(() => ({}))) as { required?: number; role?: number }
    return { kind: "forbidden", required: body.required ?? 500, role: body.role ?? 0 }
  }
  const text = await res.text().catch(() => "")
  return { kind: "error", status: res.status, message: errorMessageFrom(text) }
}

const SPLIT_CAST_ATTEMPTS = 3

function splitCastRefused(status: number): boolean {
  return status === 400 || status === 403 || status === 422
}

/**
 * AQU-2101: ask the server to copy each lane's cast of these rows onto the new
 * narration pieces. The server holds every lane, including ones this client
 * was not shown. `fileId` is how it checks the new pieces really were split
 * from those rows.
 */
export async function postSplitCastCopies(
  jwt: string,
  projectId: string,
  fileId: string,
  splits: readonly { cellId: string; sameKindAsFirst: readonly string[] }[],
  apiUrl: string = FRONTIER_API_URL,
): Promise<SplitCastCopyStatus> {
  const body = JSON.stringify({ fileId, splits })
  for (let attempt = 0; attempt < SPLIT_CAST_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(
        `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/split-casts`,
        {
          method: "POST",
          headers: authHeaders(jwt),
          body,
        },
      )
      if (res.ok) return "saved"
      if (splitCastRefused(res.status)) return "refused"
    } catch {
      // A dropped request is worth another try. A refusal is not.
    }
  }
  return "unsaved"
}
