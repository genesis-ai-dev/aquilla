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
    translate: (text: string) => decoder.decode(text),
    dispose: () => decoder.dispose(),
    review: undefined,
  }
}

type Model = Pick<Backtranslator, "translate" | "dispose"> &
  Partial<Pick<Backtranslator, "review">>

function read(model: Model, text: string, review: boolean): FastBtReading | null {
  const raw = model.translate(text)
  // An all-unknown string (including punctuation) isn't a gloss.
  if (!raw.spans.some(span =>
    span.kind !== "Unseen" && span.kind !== "FunctionDrop" && span.gloss.trim(),
  )) return null
  if (tokenize(raw.text).join(" ") === tokenize(text).join(" ")) return null

  const result = review ? model.review?.(raw) : undefined
  const words = result ? raw.spans.map(span => {
    // The distribution also includes overlapping phrases. Only present
    // options for the exact same input here. Phrases have their own list.
    const options = span.distribution?.options ?? []
    const selected = options.find(option => option.selected)?.gloss ?? span.gloss
    const alternatives = options.filter(option =>
      !option.selected && !option.partial && option.gloss !== selected &&
      option.tgtStart === span.tgtStart && option.tgtEnd === span.tgtEnd &&
      option.kind !== "Unseen" && option.kind !== "FunctionDrop",
    ).map(option => option.gloss)
    return { input: span.tgtText, selected, alternatives: [...new Set(alternatives)] }
  }) : []
  return {
    text: raw.text.trim(),
    words,
    phrases: result?.shortlist.map(({ unit, state }) => ({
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
