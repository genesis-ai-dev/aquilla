import { useCallback } from "react"
import { getProject, updateProject } from "@/lib/store/project-index"
import { DEFAULT_APPROVED_EXAMPLE_COUNT, DEFAULT_COMPLETION_MAX_TOKENS, DEFAULT_SYSTEM_PROMPT, FRONTIER_CHAT_URL, resolveProvider } from "@/lib/completion/completion-service"
import type { ProjectRecord, CompletionSettings } from "@/lib/parsers/types"
import { DEFAULT_EXAMPLE_VALIDATION } from "../../db/shared/drafting-settings"

/**
 * Build a full CompletionSettings from partial overrides, filling defaults.
 *
 * `systemPrompt` intentionally defaults to "" (not DEFAULT_SYSTEM_PROMPT).
 * Otherwise saving any other field — say, the AI provider — would silently
 * mark the project as having custom instructions, completing the "Set AI
 * instructions" checklist step the user never touched. Consumers (see
 * useCompletion, InstructionsSection) already fall back to
 * DEFAULT_SYSTEM_PROMPT at read time, so leaving it blank here is safe.
 */
export function buildCompletionSettings(
  base: Partial<CompletionSettings> | undefined,
  overrides: Partial<CompletionSettings>,
): CompletionSettings {
  return {
    provider: overrides.provider ?? base?.provider ?? "frontier",
    endpoint: overrides.endpoint ?? base?.endpoint ?? "",
    apiKey: overrides.apiKey ?? base?.apiKey,
    model: overrides.model ?? base?.model ?? "",
    maxTokens: overrides.maxTokens ?? base?.maxTokens ?? DEFAULT_COMPLETION_MAX_TOKENS,
    temperature: overrides.temperature ?? base?.temperature ?? 0.3,
    systemPrompt: overrides.systemPrompt ?? base?.systemPrompt ?? "",
    // AQU-408: these v1 retrieval-tuning keys were previously omitted here,
    // so every save silently reset them to their factory defaults (or, when
    // called with only e.g. a systemPrompt override, dropped whatever the
    // user had set entirely) — the ProjectSettings.tsx Save Changes handler
    // funnels every completion-settings edit through this function.
    top_k: overrides.top_k ?? base?.top_k ?? DEFAULT_APPROVED_EXAMPLE_COUNT,
    contextSize: overrides.contextSize ?? base?.contextSize ?? "medium",
    // Legacy field, kept for wire compatibility; nothing reads it. Which
    // cells retrieval may use as examples is `exampleValidation`, whose
    // default (cells that met the project's validation count) is what this
    // field used to force.
    useOnlyValidatedExamples: true,
    exampleValidation: overrides.exampleValidation ?? base?.exampleValidation ?? DEFAULT_EXAMPLE_VALIDATION,
    main_chat_language: overrides.main_chat_language ?? base?.main_chat_language ?? "",
    fewShotExampleFormat: overrides.fewShotExampleFormat ?? base?.fewShotExampleFormat ?? "source-and-target",
    // AQU-586: configurable batch sizes. Preserved through every save the same
    // way as top_k/contextSize above, so editing an unrelated field can't reset
    // them. Left `undefined` when never set (consumers fall back to defaults).
    completionBatchSize: overrides.completionBatchSize ?? base?.completionBatchSize,
    validationBatchSize: overrides.validationBatchSize ?? base?.validationBatchSize,
    // Live back-translation: same rule — kept through unrelated saves, and
    // `undefined` when never set (off / the drafting model).
    liveBacktranslation: overrides.liveBacktranslation ?? base?.liveBacktranslation,
    backtranslationModel: overrides.backtranslationModel ?? base?.backtranslationModel,
  }
}

/**
 * Get the resolved provider for a given settings object.
 */
export { resolveProvider }
export { DEFAULT_SYSTEM_PROMPT, FRONTIER_CHAT_URL }

export interface CompletionSettingsSaveExtras {
  /** Device-local: the Set up AI chooser should not return after this save. */
  aiProviderChosen?: boolean
}

/**
 * A hook that provides a safe, race-free way to update completion settings
 * on a project. Always reads the latest from IDB before merging, so
 * multiple callers (checklist, settings page) don't overwrite each other.
 *
 * Thin-client (AD-3) projects often have no IDB row yet. A missing row used
 * to make this a silent no-op — the Set up AI dialog closed, sparkle asked
 * again, and Project Settings stayed on Frontier. Seed from the in-memory
 * `project` in that case, same as AiModelsStep's skip path (AQU-701).
 */
export function useSaveCompletionSettings(
  project: ProjectRecord | undefined,
  onUpdated: (p: ProjectRecord) => void,
) {
  const save = useCallback(
    async (
      overrides: Partial<CompletionSettings>,
      extras?: CompletionSettingsSaveExtras,
    ) => {
      if (!project) return
      const latest = (await getProject(project.id)) ?? project
      const merged = buildCompletionSettings(latest.completionSettings, overrides)
      const updated: ProjectRecord = {
        ...latest,
        completionSettings: merged,
        ...(extras?.aiProviderChosen !== undefined
          ? { aiProviderChosen: extras.aiProviderChosen }
          : {}),
      }
      await updateProject(updated)
      onUpdated(updated)
    },
    [project, onUpdated],
  )

  return save
}
