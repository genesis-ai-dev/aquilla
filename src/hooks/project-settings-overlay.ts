import type { ProjectRecord } from "@/lib/parsers/types"
import { buildCompletionSettings } from "@/hooks/useCompletionSettings"
import type { ProjectWideSettings, ProjectLaneView } from "@/lib/sync/project-settings"
import { readBibleEnrichments } from "../../db/shared/bible-enrichments"
import { readDraftingSettings } from "../../db/shared/drafting-settings"
import { applyDraftingSettings } from "@/lib/completion/drafting-settings"
import type { MediaDefaults } from "../../db/shared/media-setting-defaults"
import { settingsValidationCountAudio } from "@/lib/progress/read-validation-count"
import type { SourceTextTier } from "../../db/shared/source-text-floor"

/**
 * Overlay synced project-wide settings onto the server-returned ProjectRecord.
 * Mutates a shallow copy — never the input.
 */
export function overlaySettings(
  record: ProjectRecord,
  settings: ProjectWideSettings,
  lanes?: ProjectLaneView[] | null,
  /**
   * AQU-1771: the org's validation defaults. When given, a project with no
   * value of its own carries the org's, so every reader of the record
   * (readValidationCount and friends) sees the threshold actually in force.
   * The Project settings form leaves this out: it must see only the project's
   * own value, to tell "inherit" from an explicit number.
   */
  orgDefaults?: {
    validationCount?: number | null
    validationCountAudio?: number | null
    /**
     * AQU-1768: the org's media defaults. Same rule as the counts: a project
     * that sets none of its own carries the org's, so the editor's gates
     * (timing lock, track editing, add/remove lines, audio validation) match
     * what the server enforces.
     */
    media?: MediaDefaults
    /**
     * AQU-2647: the org's source-text floor. Same rule as the counts: the
     * Project settings form leaves this out so it can tell "inherit" from an
     * explicit tier. The editor passes it, so the record carries the tier in
     * force.
     */
    sourceTextFloor?: SourceTextTier | null
  },
): ProjectRecord {
  let next: ProjectRecord | null = null
  const draft = () => {
    next ??= { ...record }
    return next
  }
  const assign = <K extends keyof ProjectRecord>(key: K, value: ProjectRecord[K] | null | undefined) => {
    if (value == null) return
    if (record[key] === value) return
    draft()[key] = value
  }
  assign("sourceLanguage", settings.sourceLanguage)
  assign("targetLanguage", settings.targetLanguage)
  // AQU-538: the lane registry must reach the workspace or the LaneSwitcher
  // never renders (found by the add-target-language e2e journey).
  assign("targetLanes", settings.targetLanes)
  if (lanes) {
    draft().lanes = lanes
    // AQU-601: archived-lane markers ride alongside the registry so the lane
    // lists can hide archived lanes. AQU-2223: they come from the rows'
    // `archivedAt` — the settings mirror is no longer written, so it misses
    // every lane archived since. The tags are the rows' own; `''` (the former
    // default lane) is never a registry entry, so it is left out.
    draft().archivedLanes = lanes.flatMap((lane) =>
      lane.role === "target" && lane.archivedAt && lane.legacyTag ? [lane.legacyTag] : [],
    )
  }
  // AQU-2259: the team's drafting settings replace this browser's copy of
  // them. Validated on the way in, so a malformed field reads as its default.
  // The record keeps only what the blob never carries: this device's project
  // AI key, and the legacy `systemPrompt` (overlaid just below). AQU-2342: no
  // prompt reads that copy — it only feeds translationInstructions on read.
  let completion = record.completionSettings
  const drafting = readDraftingSettings(settings.draftingSettings)
  if (drafting) completion = applyDraftingSettings(completion, drafting)
  if (settings.systemPrompt != null && completion?.systemPrompt !== settings.systemPrompt) {
    completion = buildCompletionSettings(completion, { systemPrompt: settings.systemPrompt })
  }
  if (completion !== record.completionSettings
    && JSON.stringify(completion ?? null) !== JSON.stringify(record.completionSettings ?? null)) {
    draft().completionSettings = completion
  }
  assign("rules", settings.rules)
  assign("rulePenalties", settings.rulePenalties)
  assign("algorithmicChecks", settings.algorithmicChecks)
  assign("algorithmicChecksByLane", settings.algorithmicChecksByLane)
  assign("terminology", settings.terminology)
  assign("termMatching", settings.termMatching)
  assign("fileGenres", settings.fileGenres)
  // AQU-207: confirmed/invalidated interlinear alignments. Must reach the
  // workspace or the glosser and the alignment panel both read an empty list:
  // a confirmation then persisted server-side but never fed the BT, never
  // rendered as decided, and the next PATCH replaced the array instead of
  // extending it (the panel's dedupe reads this same field).
  assign("alignmentSeeds", settings.alignmentSeeds)
  assign("translationInstructions", settings.translationInstructions)
  assign("livingMemoryEntries", settings.livingMemoryEntries)
  assign("translationBrief", settings.translationBrief)
  assign("validationCount", settings.validationCount ?? orgDefaults?.validationCount)
  assign("validationCountAudio", settingsValidationCountAudio(settings, orgDefaults?.validationCountAudio))
  assign("validationRoleFloor", settings.validationRoleFloor)
  assign("validationNamedUsers", settings.validationNamedUsers)
  assign("allowSelfValidation", settings.allowSelfValidation)
  // AQU-490: the audio policy. Must reach the workspace or the gutter control
  // would apply the TEXT project's rules to recordings — the one thing Sam's
  // "separate settings" ruling exists to prevent.
  assign("validationRoleFloorAudio", settings.validationRoleFloorAudio ?? orgDefaults?.media?.validationRoleFloorAudio)
  assign("validationNamedUsersAudio", settings.validationNamedUsersAudio)
  assign("allowSelfValidationAudio", settings.allowSelfValidationAudio ?? orgDefaults?.media?.allowSelfValidationAudio)
  assign("cellEditingFloor", settings.cellEditingFloor ?? orgDefaults?.media?.cellEditingFloor)
  // AQU-2408: who may type a cell's label. No org default: absent = maintainer.
  assign("cellLabelFloor", settings.cellLabelFloor)
  // AQU-2647: the project's own tier, else the organization's. Absent on both
  // reads as maintainer where the floor is resolved, so nothing is assigned
  // until one of them is set.
  assign("sourceTextFloor", settings.sourceTextFloor ?? orgDefaults?.sourceTextFloor)
  // AQU-2309: who may set milestones. No org default: absent = maintainer.
  assign("milestoneFloor", settings.milestoneFloor)
  // AQU-646 stage 2: the second gate on track editing. Must reach the workspace
  // or the add-track button and the colour menu would be invisible everywhere,
  // since they render only when this is on.
  assign("allowTrackEditing", settings.allowTrackEditing ?? orgDefaults?.media?.allowTrackEditing)
  // AQU-1758: Film and Sources in the media view. No org default: unset, the
  // project's kind decides (lib/media/film-and-sources.ts).
  assign("filmAndSources", settings.filmAndSources)
  // AQU-1246: the Autopilot opt-in. Must reach the workspace and the project
  // overview or the gate reads false everywhere and an opted-in project would
  // see no Autopilot at all — the surfaces render only when this is on (or the
  // legacy device-local flag was already stored true).
  assign("autopilotEnabled", settings.autopilotEnabled)
  // Must reach the workspace: a stored false is the only thing that turns
  // smart edits off, and the editor reads it from the record.
  assign("smartEditsEnabled", settings.smartEditsEnabled)
  // AQU-2041: the voice-management switch. Absent stays off; a stored false
  // must still reach the workspace or a lead keeps the controls after a
  // maintainer turns them off.
  assign("projectLeadsManageVoices", settings.projectLeadsManageVoices)
  assign("bibleResourcesEnabled", settings.bibleResourcesEnabled)
  // AQU-1686: must reach the workspace, or the pack client loads layers for
  // enrichments the project switched off. Validated on the way in, the same
  // way the server reads it: an unknown id or a value that is not a boolean
  // counts as unset, so a hand-edited {voices: "off"} no longer shows as a
  // switch that is on.
  assign(
    "bibleEnrichments",
    settings.bibleEnrichments == null ? settings.bibleEnrichments : readBibleEnrichments(settings.bibleEnrichments),
  )
  // AQU-1688: quotation marks enable Bible data checks in the workspace.
  assign("languageProfile", settings.languageProfile)
  assign("knowledgeBaseEnabled", settings.knowledgeBaseEnabled)
  // AQU-1699: must reach the workspace, or the name and clusivity checks never
  // see the project's render.* and clusivity.* decisions.
  assign("projectFacts", settings.projectFacts)
  // AQU-1692: must reach the workspace, or a saved voice correction never
  // shows in the editor.
  assign("bibleVoiceOverrides", settings.bibleVoiceOverrides)
  assign("draftContext", settings.draftContext)
  // AQU-646 SUB-53: the Media lens reads this to decide whether to draw the
  // timeline against the imported file's clock or lay the verses out end to end.
  assign("audioTimingMode", settings.audioTimingMode)
  // AQU-646: the timeline lock. Must reach the workspace or the chips would be
  // draggable for everyone until someone opened Project Settings.
  assign("timingLocked", settings.timingLocked ?? orgDefaults?.media?.timingLocked)
  // AQU-634: USFM front-matter opt-out must reach the workspace so ImportDialog
  // and the target-import panel drop front matter when it's on.
  assign("importExcludeFrontMatter", settings.importExcludeFrontMatter)
  // AQU-1720: the import cell unit must reach the workspace, where
  // ImportDialog forwards it into the parse.
  assign("importCellUnit", settings.importCellUnit)
  assign("harmonize_min_role", settings.harmonize_min_role)
  // Smart quotes must reach the workspace, where the cell editor reads it.
  assign("smartQuotes", settings.smartQuotes)
  if (settings.ttsSettings != null) {
    // Server carries voice profiles (no apiKey); keep any device-local apiKey.
    const merged = { ...record.ttsSettings, ...settings.ttsSettings }
    if (JSON.stringify(record.ttsSettings ?? {}) !== JSON.stringify(merged)) {
      draft().ttsSettings = merged
    }
  }
  return next ?? record
}
