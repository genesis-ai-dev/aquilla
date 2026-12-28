import { createBacktranslator, type Backtranslator } from "fast-backtranslation"
import { createBacktranslator as createDecoder } from "fast-backtranslation/fastbt"
import type { FastBtCorpus, FastBtReading } from "./fastbt"
import { tokenize } from "./tokenize"

const hasTokens = (text: string) => /[\p{L}\p{M}\p{N}]/u.test(text)
// Exclusion requires a new fit when the reviewer changes cells. Bound the
// cold start and memory of the interactive model. FastBT samples evenly
// across all usable project pairs after excluding the current cell.
const INTERACTIVE_PAIRS = 512

async function fit({ pairs, seeds }: FastBtCorpus, excludeId: string) {
  // Exclude before sampling or building any review index. Even the optional
  // semantic reading must not see this cell's source or its own corrections.
  if (pairs.some(p => p.id !== excludeId && hasTokens(p.source) && hasTokens(p.target))) {
    return createBacktranslator({ pairs, seeds, excludeId, maxPairs: INTERACTIVE_PAIRS })
  }
  // A new project may already have terminology or corrected glosses.
  // The package's low-level decoder accepts seeds without parallel rows.
  const active = seeds.filter(s => s.originId !== excludeId)
  if (!active.some(s => s.weight > 0)) return null
  const decoder = await createDecoder([], active)
  return {
    translate: (text: string) => decoder.decode(text, { topLogprobs: 5 }),
    dispose: () => decoder.dispose(),
    review: undefined,
  }
}

type Model = Pick<Backtranslator, "translate" | "dispose"> &
  Partial<Pick<Backtranslator, "review">>

// Wordings use half-open token ranges. The review API also supplies
// discontinuous positions, so keep token indices for both kinds of match.
function positions(start: number, end: number) {
  return Array.from({ length: end - start }, (_, i) => start + i)
}

function read(model: Model, text: string, review: boolean): FastBtReading | null {
  const raw = model.translate(text)
  // An all-unknown string (including punctuation) isn't a gloss.
  if (!raw.spans.some(span =>
    span.kind !== "Unseen" && span.kind !== "FunctionDrop" && span.gloss.trim(),
  )) return null
  if (tokenize(raw.text).join(" ") === tokenize(text).join(" ")) return null

  const result = review ? model.review?.(raw) : undefined
  const words = review ? raw.spans.map(span => ({
    input: span.tgtText,
    positions: positions(span.tgtStart, span.tgtEnd),
    selected: span.gloss,
    // A 100% decision to abstain is not evidence for a translation.
    support: span.kind === "Unseen" || span.kind === "FunctionDrop" || span.unresolved
      ? null : span.distribution?.selectedProbability ?? null,
    alternatives: (span.distribution?.options ?? [])
      .filter(o => !o.selected && !o.partial && o.gloss.trim() &&
        o.kind !== "Unseen" && o.kind !== "FunctionDrop")
      .map(o => ({
        positions: positions(o.tgtStart, o.tgtEnd),
        output: o.gloss,
        support: o.probability,
      })),
  })) : []
  // The sentence shortlist can miss repeated occurrences. Keep the leading
  // phrase readings for each set of anchors, including open patterns.
  const phrases = result?.groups.flatMap(group => group.filter(({ unit }) =>
    unit.positions.length > 1 || unit.output.words.length > 1,
  ).slice(0, 3)).sort((a, b) => b.score - a.score)
  return {
    text: raw.text.trim(),
    words,
    phrases: phrases?.map(({ unit, state, share }) => ({
      positions: unit.positions,
      support: share,
      input: unit.input.text,
      output: unit.output.text,
      pairedRows: unit.pairedRows,
      inputRows: unit.inputRows,
      state,
    })) ?? [],
    semantic: result?.semantic ?? "",
    sentences: result?.sentences ?? [],
  }
}

// The worker serializes requests. Reuse the fit for successive drafts,
// disposing it before fitting a different leave-one-out sample.
export function createFastBtModel(corpus: FastBtCorpus) {
  let model: Model | null = null
  let excluded: string | undefined
  function dispose() {
    model?.dispose()
    model = null
    excluded = undefined
  }
  async function predict(text: string, excludeId: string, review = true) {
    if (!hasTokens(text)) return null
    if (excludeId !== excluded) {
      dispose()
      model = await fit(corpus, excludeId)
      excluded = excludeId
    }
    return model ? read(model, text, review) : null
  }
  return { predict, dispose }
}
