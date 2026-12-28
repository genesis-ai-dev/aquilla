import { describe, expect, it } from "vitest"
import { buildCompletionSettings } from "@/hooks/useCompletionSettings"
import { DEFAULT_APPROVED_EXAMPLE_COUNT, DEFAULT_COMPLETION_MAX_TOKENS } from "@/lib/completion/completion-service"
import type { CompletionSettings } from "@/lib/parsers/types"

// AQU-408: the AI Settings panel's Save Changes handler funnels every
// completion-settings edit through `buildCompletionSettings` (see
// ProjectSettings.tsx handleSave -> buildCompletionSettings(latest.completionSettings,
// completionUpdates)). Before this fix, the function's return object omitted
// the v1 retrieval-tuning keys entirely, so they were silently dropped on
// every save regardless of what `base` or `overrides` contained — only the
// fields it explicitly listed (systemPrompt, provider, endpoint, ...)
// persisted. This test encodes that every field on the settings panel must
// round-trip through the merge, not just systemPrompt.
describe("buildCompletionSettings — AQU-408 retrieval-tuning keys", () => {
  const base: CompletionSettings = {
    provider: "frontier",
    endpoint: "",
    model: "",
    maxTokens: 512,
    temperature: 0.3,
    systemPrompt: "existing instructions",
    top_k: 15,
    contextSize: "medium",
    useOnlyValidatedExamples: false,
    main_chat_language: "",
    fewShotExampleFormat: "source-and-target",
  }

  it("carries forward retrieval-tuning fields from base when not overridden", () => {
    // Simulates handleSave calling buildCompletionSettings with an unrelated
    // override (e.g. only systemPrompt changed) — the other fields must
    // survive the merge, not silently reset to their factory defaults.
    const merged = buildCompletionSettings(base, { systemPrompt: "new instructions" })
    expect(merged.top_k).toBe(15)
    expect(merged.contextSize).toBe("medium")
    expect(merged.useOnlyValidatedExamples).toBe(true)
    expect(merged.main_chat_language).toBe("")
    expect(merged.fewShotExampleFormat).toBe("source-and-target")
    expect(merged.systemPrompt).toBe("new instructions")
  })

  it("applies explicit overrides for every retrieval-tuning field", () => {
    // Simulates the user changing Top K 15->17, context medium->large,
    // enabling validated-only, setting an assistant language, and switching
    // example format, then clicking Save Changes.
    const merged = buildCompletionSettings(base, {
      top_k: 17,
      contextSize: "large",
      useOnlyValidatedExamples: true,
      main_chat_language: "es",
      fewShotExampleFormat: "target-only",
    })
    expect(merged.top_k).toBe(17)
    expect(merged.contextSize).toBe("large")
    expect(merged.useOnlyValidatedExamples).toBe(true)
    expect(merged.main_chat_language).toBe("es")
    expect(merged.fewShotExampleFormat).toBe("target-only")
  })

  it("falls back to spec defaults when neither base nor overrides set a field", () => {
    const merged = buildCompletionSettings(undefined, {})
    expect(merged.maxTokens).toBe(DEFAULT_COMPLETION_MAX_TOKENS)
    expect(merged.top_k).toBe(DEFAULT_APPROVED_EXAMPLE_COUNT)
    expect(merged.contextSize).toBe("medium")
    expect(merged.useOnlyValidatedExamples).toBe(true)
    expect(merged.main_chat_language).toBe("")
    expect(merged.fewShotExampleFormat).toBe("source-and-target")
  })

  // A project that never chose a level must keep the examples it has always
  // had (cells that met the validation count), and a team's choice must
  // survive a save of some other field.
  it("defaults the example level to fully validated and carries a chosen one through saves", () => {
    expect(buildCompletionSettings(undefined, {}).exampleValidation).toBe("fully-validated")
    expect(buildCompletionSettings(base, { useOnlyValidatedExamples: false }).exampleValidation).toBe("fully-validated")
    const chosen = buildCompletionSettings(base, { exampleValidation: "validated" })
    expect(chosen.exampleValidation).toBe("validated")
    expect(buildCompletionSettings(chosen, { top_k: 3 }).exampleValidation).toBe("validated")
  })

  it("ignores legacy attempts to opt drafting into unreviewed examples", () => {
    const validatedOnlyBase: CompletionSettings = { ...base, useOnlyValidatedExamples: true }
    const merged = buildCompletionSettings(validatedOnlyBase, { useOnlyValidatedExamples: false })
    expect(merged.useOnlyValidatedExamples).toBe(true)
  })

  // AQU-586: configurable batch sizes must survive the same merge as the other
  // completion knobs, and stay undefined until a project sets them.
  it("round-trips completionBatchSize / validationBatchSize and preserves them across unrelated saves", () => {
    const withSizes = buildCompletionSettings(base, { completionBatchSize: 20, validationBatchSize: 30 })
    expect(withSizes.completionBatchSize).toBe(20)
    expect(withSizes.validationBatchSize).toBe(30)
    // An unrelated later save (e.g. only systemPrompt) must not drop them.
    const later = buildCompletionSettings(withSizes, { systemPrompt: "x" })
    expect(later.completionBatchSize).toBe(20)
    expect(later.validationBatchSize).toBe(30)
  })

  it("leaves batch sizes undefined when neither base nor overrides set them", () => {
    const merged = buildCompletionSettings(undefined, {})
    expect(merged.completionBatchSize).toBeUndefined()
    expect(merged.validationBatchSize).toBeUndefined()
  })
})
