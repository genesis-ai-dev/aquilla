import type { IdmlLayoutInline, IdmlLayoutModel, IdmlLayoutTextVariable } from "@aquilla/idml-roundtrip"
import type { StoryFlow } from "./flow"
import type { RealParagraph } from "./itemize"

/** The source items one line on a page covers: `from`..`to` of a real paragraph's range. */
export interface PageSpan {
  readonly flow: StoryFlow
  readonly paragraph: number
  readonly from: number
  readonly to: number
}

function itemText(item: IdmlLayoutInline | undefined): string {
  if (item?.kind === "text") return item.text
  if (item?.kind === "variable") return item.resultText
  return ""
}

function paragraphText(paragraph: RealParagraph): string {
  let text = ""
  for (let index = paragraph.from; index < paragraph.to; index += 1) text += itemText(paragraph.range.items[index])
  return text
}

function styled(item: IdmlLayoutInline | undefined, style: string): boolean {
  return item?.kind === "text" && item.style === style && item.text.length > 0
}

/** The whole run of same-styled text an item is part of, inside its real paragraph. */
function runText(paragraph: RealParagraph, index: number, style: string): string {
  const { items } = paragraph.range
  let first = index
  while (first > paragraph.from && styled(items[first - 1], style)) first -= 1
  let text = ""
  for (let at = first; at < paragraph.to && styled(items[at], style); at += 1) text += itemText(items[at])
  return text
}

function matchParagraphStyle(style: string, last: boolean, spans: readonly PageSpan[]): string | undefined {
  const count = spans.length
  for (let step = 0; step < count; step += 1) {
    const span = spans[last ? count - 1 - step : step]!
    const paragraph = span.flow.paragraphs[span.paragraph]!
    if (paragraph.range.style === style) return paragraphText(paragraph)
  }
  // None on this page: the header keeps the last one before it.
  const first = spans[0]
  if (!first) return undefined
  for (let index = first.paragraph - 1; index >= 0; index -= 1) {
    const paragraph = first.flow.paragraphs[index]!
    if (paragraph.range.style === style) return paragraphText(paragraph)
  }
  return ""
}

function matchCharacterStyle(style: string, last: boolean, spans: readonly PageSpan[]): string | undefined {
  const count = spans.length
  for (let step = 0; step < count; step += 1) {
    const span = spans[last ? count - 1 - step : step]!
    const paragraph = span.flow.paragraphs[span.paragraph]!
    const { items } = paragraph.range
    for (let offset = 0; offset <= span.to - span.from; offset += 1) {
      const index = last ? span.to - offset : span.from + offset
      if (styled(items[index], style)) return runText(paragraph, index, style)
    }
  }
  const first = spans[0]
  if (!first) return undefined
  for (let at = first.paragraph; at >= 0; at -= 1) {
    const paragraph = first.flow.paragraphs[at]!
    const { items } = paragraph.range
    for (let index = (at === first.paragraph ? first.from : paragraph.to) - 1; index >= paragraph.from; index -= 1) {
      if (styled(items[index], style)) return runText(paragraph, index, style)
    }
  }
  return ""
}

function changeCase(text: string, rule: string | undefined): string {
  switch (rule) {
    case "Uppercase": return text.toUpperCase()
    case "Lowercase": return text.toLowerCase()
    case "TitleCase": return text.replace(/(^|\s)(\p{L})/gu, (_, space: string, letter: string) => space + letter.toUpperCase())
    case "SentenceCase": return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase()
    default: return text
  }
}

/**
 * What a text variable shows on a page, given the lines of body text set on
 * it. Undefined means the composer cannot work it out (a date, a file name):
 * the caller keeps the text InDesign last stored.
 */
export function evaluateTextVariable(
  variable: IdmlLayoutTextVariable | undefined,
  spans: readonly PageSpan[],
  model: IdmlLayoutModel,
): string | undefined {
  if (!variable) return undefined
  let text: string | undefined
  switch (variable.type) {
    case "MatchParagraphStyleType":
      text = variable.appliedStyle
        ? matchParagraphStyle(variable.appliedStyle, variable.searchStrategy === "LastOnPage", spans)
        : undefined
      break
    case "MatchCharacterStyleType":
      text = variable.appliedStyle
        ? matchCharacterStyle(variable.appliedStyle, variable.searchStrategy === "LastOnPage", spans)
        : undefined
      break
    case "CustomTextType":
      return variable.contents
    case "LastPageNumberType":
      text = model.pages[model.pages.length - 1]?.name
      break
    default:
      return undefined
  }
  if (text === undefined) return undefined
  if (variable.deleteEndPunctuation) text = text.replace(/[\s.,;:!?]+$/u, "")
  text = changeCase(text.trim(), variable.changeCase)
  return text ? variable.textBefore + text + variable.textAfter : ""
}
