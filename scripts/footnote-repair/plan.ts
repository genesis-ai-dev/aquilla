// Offline plan. No database access.
// A safety-rule rejection becomes status=review (except "no change", which stays a skip).
// keep_validation is set only for a convert that passed meaning_unchanged.

import { CODEX_TOKEN } from "./fnrules"
import { autoReviewFailures, restoreText, unstyle } from "./repair-rules"
import { fullUnescape, normalizeValue } from "./textnorm"
import type { FootnoteEvent, HitRow, LaneRow, LiveCell, PlanEntry } from "./types"
import { VERSE_REF } from "./types"

const SUP =
  /<sup\s+(?:data-footnote="(?<a>[^"]*)"\s+class="footnote-marker(?: footnote-selected)?"|class="footnote-marker(?: footnote-selected)?"\s+data-footnote="(?<b>[^"]*)")>(?<n>[^<]*)<\/sup>/g
const WRAP = /<\/?(?:p|span)>|<br\s*\/?>/gi
const BODYTAG = /<\/?(?:p|span|em|i|strong|b|u)>|<br\s*\/?>/gi
const OUTSIDE_MARKUP = /<(?!\/?(?:p|span)>|br\s*\/?>)[^>]*>/i
const INNER_MARKUP = /<(?!\/?(?:p|span|em|i|strong|b|u)>|br\s*\/?>)[^>]*>/i

export interface PlanInput {
  hits: HitRow[]
  live: LiveCell[]
  lanes: LaneRow[]
  events: FootnoteEvent[]
}

export function buildPlan(input: PlanInput): PlanEntry[] {
  const live = new Map<string, LiveCell>()
  for (const cell of input.live) {
    live.set(`${cell.project_id}\0${cell.file_id}\0${cell.cell_id}\0${cell.lane_id}`, cell)
  }
  const lanes = new Map(input.lanes.map((lane) => [`${lane.project_id}\0${lane.id}`, lane]))
  const events = new Map(input.events.map((event) => [event.id, event]))
  const plan: PlanEntry[] = []

  for (const hit of input.hits) {
    if (hit.action === "review") continue
    const cell = live.get(`${hit.project_id}\0${hit.file_id}\0${hit.cell_id}\0${hit.lane_id}`)
    const lane = lanes.get(`${hit.project_id}\0${hit.lane_id}`)
    if (!cell || !lane) throw new Error(`plan: missing live cell or lane for ${hit.cell_id}`)
    const entry: PlanEntry = {
      project_id: hit.project_id,
      file_id: hit.file_id,
      cell_id: hit.cell_id,
      lane_id: hit.lane_id,
      org: hit.org_name,
      project: hit.project_name,
      ref: hit.canonical_ref,
      action: hit.action,
      cases: hit.cases,
      lane_tag: lane.legacy_tag || "",
      scan_event_id: cell.live_event_id,
      scan_value: cell.value ?? null,
      scan_value_html: cell.value_html ?? null,
      file_name: hit.file_name,
      status: "skip",
    }
    const reviewCategories = new Set(["human_removed_note", "non_import_note", "repair_check_failed", "other"])
    const hold = (category: string, reason: string): void => {
      const status = reviewCategories.has(category) && reason !== "no change" ? "review" : "skip"
      entry.status = status
      entry.category = category
      entry.reason = reason
      if (status === "review") {
        const source = events.get(hit.copy_event_id) ?? events.get(hit.lost_note_source_event || "")
        const ref = VERSE_REF.exec(hit.canonical_ref || "")
        entry.restore_text = restoreText({
          value: cell.value,
          valueHtml: unstyle(cell.value_html),
          srcValue: source?.value,
          ref: ref?.[1] ?? null,
        })
      }
      plan.push(entry)
    }

    if (hit.dropped_by_human === "yes") {
      hold("human_removed_note", `note removed by a person: ${hit.note_dropped_by_commit}`)
      continue
    }
    if (lane.archived_at) {
      hold("other", "lane archived")
      continue
    }

    let built: string
    let sourceValue: string | null = null
    if (hit.action === "copy") {
      const source = events.get(hit.copy_event_id) ?? events.get(hit.lost_note_source_event || "")
      const author = source?.author
      if (author !== "legacy-import") {
        hold("non_import_note", `note was written in Aquilla by ${author || "an unknown author"}, not by the Codex import`)
        continue
      }
      const match = String(hit.copy_wording_match ?? "")
      if (match !== "1.0" && match !== "1") {
        hold("other", `copy: verse wording differs from source event (similarity ${hit.copy_wording_match}); needs manual merge`)
        continue
      }
      if (!source?.value || !source.value.includes("\\f")) {
        hold("other", "copy: source event value missing")
        continue
      }
      if (source.value.includes("&lt;\\f") || source.value.includes("&gt;")) {
        hold("other", "copy: source event value uses escaped-marker form; ambiguous")
        continue
      }
      built = normalizeValue(source.value)
      sourceValue = source.value
    } else {
      const ref = VERSE_REF.exec(hit.canonical_ref || "")
      if (!ref) {
        hold("other", `convert: non-verse ref '${hit.canonical_ref}' (no \\fr value)`)
        continue
      }
      const converted = buildConvert(cell, ref[1]!)
      if (converted.reason) {
        hold("other", converted.reason)
        continue
      }
      built = converted.value!
    }

    if (built === (cell.value ?? "")) {
      hold("other", "no change")
      continue
    }
    const ref = VERSE_REF.exec(hit.canonical_ref || "")
    const failures = autoReviewFailures({
      newValue: built,
      action: hit.action,
      ref: ref?.[1] ?? null,
      beforeValue: cell.value ?? "",
      beforeHtml: unstyle(cell.value_html),
      srcValue: hit.action === "copy" ? sourceValue : null,
    })
    if (failures.length) {
      hold("repair_check_failed", "repair check failed: " + failures.join(" | "))
      continue
    }
    const keep = hit.action === "convert"
    entry.status = "planned"
    entry.new_value = built
    entry.src_value = hit.action === "copy" ? sourceValue : null
    entry.keep_validation = keep
    entry.meaning_unchanged = keep ? true : null
    entry.prior_validated = Number(cell.validated || 0)
    plan.push(entry)
  }
  return plan
}

export function buildConvert(cell: LiveCell, ref: string): { value: string | null; reason: string | null } {
  const html = unstyle(cell.value_html)
  SUP.lastIndex = 0
  const sups = [...html.matchAll(SUP)]
  if (sups.length === 0) return { value: null, reason: "convert: no parsable footnote sup in value_html" }
  SUP.lastIndex = 0
  const rest = html.replace(SUP, "")
  if (CODEX_TOKEN.test(rest)) return { value: null, reason: "convert: unparsable sup variant" }
  if ([...rest.matchAll(/<p\b/gi)].length > 1) return { value: null, reason: "convert: multi-paragraph cell (newline mapping ambiguous)" }
  if (OUTSIDE_MARKUP.test(rest)) return { value: null, reason: "convert: inline formatting outside note would be lost" }

  const out: string[] = []
  const brokenA: string[] = []
  const brokenB: string[] = []
  let pos = 0
  for (const match of sups) {
    const seg = html.slice(pos, match.index ?? 0)
    out.push(seg)
    brokenA.push(seg)
    brokenB.push(seg)
    const rawAttr = match.groups?.a != null ? match.groups.a : match.groups?.b ?? ""
    let inner = unstyle(unescapeOnce(rawAttr))
    if (INNER_MARKUP.test(inner)) return { value: null, reason: "convert: unexpected markup inside note body" }
    inner = inner.replace(/<\/p>\s*<p>|<br\s*\/?>/gi, " ")
    BODYTAG.lastIndex = 0
    let body = inner.replace(BODYTAG, "").replace(/\s+/g, " ").trim()
    if (!body) return { value: null, reason: "convert: empty note body" }
    if (body.includes("<") || body.includes(">")) return { value: null, reason: "convert: stray angle bracket in note body" }
    body = normalizeValue(fullUnescape(body)).replace(/\s+/g, " ").trim()
    const leadingRef = /^(\d+:\d+)/.exec(body)
    if (leadingRef && !ref.startsWith(leadingRef[1]!) && leadingRef[1] !== ref.split("-")[0]) {
      return { value: null, reason: `convert: note text starts with ${leadingRef[1]} but cell ref is ${ref}` }
    }
    if (body.includes("\\")) return { value: null, reason: "convert: backslash inside note body" }
    out.push(`\\f + \\fr ${ref} \\ft ${body}\\f*`)
    const className = /class="([^"]*)"/.exec(match[0])
    if (!className) return { value: null, reason: "convert: no parsable footnote sup in value_html" }
    brokenA.push(`${rawAttr.replace(/<[^>]*>/g, "")}" class="${className[1]}">${match.groups?.n ?? ""}`)
    brokenB.push(match.groups?.n ?? "")
    pos = (match.index ?? 0) + match[0].length
  }
  out.push(html.slice(pos))
  brokenA.push(html.slice(pos))
  brokenB.push(html.slice(pos))

  const flat = (s: string) => s.replace(WRAP, (m) => (m.toLowerCase().startsWith("<br") ? "\n" : ""))
  let value = normalizeValue(
    out.map((part) => (part.startsWith("\\f + \\fr ") ? part : fullUnescape(flat(part)))).join(""),
  )
  const squeezed = (s: string) => normalizeValue(fullUnescape(s)).replace(/[\s\ufeff]+/gu, "")
  const current = cell.value ?? ""
  if (squeezed(current) !== squeezed(flat(brokenA.join(""))) && squeezed(current) !== squeezed(flat(brokenB.join("")))) {
    return { value: null, reason: "convert: current value does not match value_html (cannot confirm it is only the broken marker)" }
  }
  if (value !== value.trim()) value = value.trim()
  return { value, reason: null }
}

function unescapeOnce(s: string): string {
  // Attribute text is unescaped once here; fullUnescape runs on the body below.
  return fullUnescape(s, 1)
}
