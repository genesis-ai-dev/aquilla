// Classify scanned cells. No database access.
// Flags: codex-sup, split-fields, unclosed, lost-note.
// Action: copy (an older event still holds the note), convert (Codex sup → USFM), or review.

import { hasCodexSup, uploadStorageOk, usfmNotes } from "./fnrules"
import { unescapeHtml } from "./html-unescape"
import { sequenceRatio } from "./sequence-matcher"
import type { ClassifiedHit, FootnoteEvent, LaneRow, LiveCell, RepairAction } from "./types"

const NOTE = /\\f\s.*?\\f\*/gs
const OPEN = /\\f(?=\s)/g
const CLOSE = "\\f*"
const USFMSPAN = /<span[^>]*data-usfm-footnote="([^"]*)"[^>]*>(?:<\/span>)?/g
const TAG = /<\/?[A-Za-z][^>]*>/g
const DFBODY = /data-footnote="([^"]*)"/g
const STRAY = /(?<!\d)(?:(?<=[^\W\d_])|(?<=[.,;:!?»”’"')]))\d{1,2}(?!\d)(?=\s|$|[^\w])/gu
const MARKER_DIGIT = /(?<=[^\W\d_]|[.,;:!?”’"])\d{1,2}(?=\s|$|[^\w])/gu

function norm(s: string | null | undefined): string {
  return (s ?? "").replace(/\s+/gu, " ").trim()
}

function htmlText(h: string | null | undefined): string {
  let t = h ?? ""
  for (let i = 0; i < 2; i++) {
    t = t.replace(USFMSPAN, (_m, raw: string) => unescapeHtml(raw))
    t = unescapeHtml(t.replace(TAG, ""))
  }
  return norm(t)
}

function notes(s: string | null | undefined): string[] {
  return [...(s ?? "").matchAll(NOTE)].map((m) => norm(m[0]))
}

function found(re: RegExp, s: string): boolean {
  return new RegExp(re.source, re.flags.replace("g", "")).test(s)
}

function unclosedCount(s: string | null | undefined): boolean {
  const t = s ?? ""
  const opens = [...t.matchAll(OPEN)].length
  const closes = t.split(CLOSE).length - 1
  return opens > closes
}

function cellKey(c: Pick<LiveCell, "project_id" | "file_id" | "cell_id" | "lane_id">): string {
  return `${c.project_id}\0${c.file_id}\0${c.cell_id}\0${c.lane_id}`
}

/**
 * Newest target lane wins the (project, legacy tag) lookup, matching setdefault:
 * the first lane recorded for a tag is the one later events resolve to.
 */
export function attachResolvedLanes(events: FootnoteEvent[], lanes: LaneRow[]): FootnoteEvent[] {
  const bytag = new Map<string, string>()
  for (const lane of lanes) {
    if (lane.role !== "target") continue
    const tag = lane.legacy_tag == null ? "\0null" : lane.legacy_tag
    const key = `${lane.project_id}\0${tag}`
    if (!bytag.has(key)) bytag.set(key, lane.id)
  }
  return events.map((event) => {
    let res = event.lane_id || null
    if (!res) {
      const tag = event.target_lang || ""
      res = bytag.get(`${event.project_id}\0${tag}`) ?? null
    }
    return { ...event, res_lane: res }
  })
}

function present(note: string, liveNotes: string[]): boolean {
  if (liveNotes.includes(note) || liveNotes.some((ln) => ln.includes(note))) return true
  return liveNotes.some((ln) => sequenceRatio(note, ln) >= 0.6)
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

export function classify(liveRows: LiveCell[], events: FootnoteEvent[], lanes: LaneRow[]): ClassifiedHit[] {
  const resolved = events.every((e) => e.res_lane) ? events : attachResolvedLanes(events, lanes)
  const live = new Map<string, LiveCell>()
  for (const cell of liveRows) live.set(cellKey(cell), cell)
  const evk = new Map<string, FootnoteEvent[]>()
  for (const event of resolved) {
    if (!event.res_lane) continue
    const key = `${event.project_id}\0${event.file_id}\0${event.cell_id}\0${event.res_lane}`
    const list = evk.get(key)
    if (list) list.push(event)
    else evk.set(key, [event])
  }

  const hits: ClassifiedHit[] = []
  for (const [key, cell] of live) {
    const value = cell.value ?? ""
    const html = cell.value_html ?? ""
    const valueNotes = notes(htmlText(value))
    const htmlNotes = notes(htmlText(html))
    const cases: string[] = []
    if (hasCodexSup(html)) cases.push("codex-sup")
    if (
      (valueNotes.length || htmlNotes.length) &&
      !sameSet(valueNotes, htmlNotes) &&
      !uploadStorageOk(value, cell.value_html)
    ) {
      if (valueNotes.some((n) => !htmlNotes.includes(n)) || htmlNotes.some((n) => !valueNotes.includes(n))) {
        cases.push("split-fields")
      }
    }
    if (unclosedCount(htmlText(value)) || unclosedCount(htmlText(html))) cases.push("unclosed")

    const liveSeq = cell.live_seq
    const older = (evk.get(key) ?? [])
      .filter((event) => {
        if (event.id === cell.live_event_id) return false
        if (liveSeq == null || event.server_seq == null) return true
        return Number(event.server_seq) < Number(liveSeq)
      })
      .sort((a, b) => Number(b.server_seq ?? 0) - Number(a.server_seq ?? 0))
    const withNote = older.filter((event) => notes(htmlText(event.value)).length > 0)
    const withData = older.filter(
      (event) => found(DFBODY, event.value_html ?? "") || found(DFBODY, event.value ?? ""),
    )

    const meta = usfmNotes(cell.metadata).map(norm)
    const inMeta = (n: string) => meta.some((m) => m && (m === n || m.includes(n) || n.includes(m)))

    let lost: { kind: "f" | "df"; event: FootnoteEvent } | null = null
    for (const event of withNote) {
      const missing = notes(htmlText(event.value)).filter((n) => !present(n, valueNotes) && !inMeta(n))
      if (missing.length) {
        lost = { kind: "f", event }
        break
      }
    }
    if (!lost && withData.length && valueNotes.length === 0) {
      const liveBodies = new Set([...html.matchAll(DFBODY)].map((m) => norm(unescapeHtml(m[1] ?? ""))))
      for (const event of withData) {
        const bodies = [
          ...`${event.value_html ?? ""}${event.value ?? ""}`.matchAll(DFBODY),
        ].map((m) => norm(unescapeHtml(m[1] ?? "")))
        const missing = bodies.some(
          (body) => !liveBodies.has(body) && ![...liveBodies].some((liveBody) => sequenceRatio(body, liveBody) >= 0.6),
        )
        if (missing) {
          lost = { kind: "df", event }
          break
        }
      }
    }

    const stray = found(STRAY, value)
    if (lost && (lost.kind === "f" || hasCodexSup(html) || stray || found(OPEN, value + html))) {
      cases.push("lost-note")
    }
    if (cases.length === 0) continue

    let src: FootnoteEvent | null = null
    let srcMatch: number | null = null
    if (withNote.length) {
      const livePlain = norm(htmlText(value).replace(NOTE, "").replace(/\\f\s.*$/s, ""))
      const livePlain2 = norm(livePlain.replace(MARKER_DIGIT, ""))
      let best: { ratio: number; event: FootnoteEvent } | null = null
      for (const event of withNote) {
        const plain = norm(htmlText(event.value).replace(NOTE, ""))
        const ratio = sequenceRatio(plain, livePlain2)
        if (!best || ratio > best.ratio + 1e-9) best = { ratio, event }
        if (plain === livePlain2) {
          best = { ratio: 1, event }
          break
        }
      }
      if (best) {
        src = best.event
        srcMatch = round3(best.ratio)
      }
    }

    let action: RepairAction
    if (cases.includes("unclosed") && !src) action = "review"
    else if (src) action = "copy"
    else if (cases.includes("codex-sup")) action = "convert"
    else action = "review"

    const [projectId, fileId, cellId, laneId] = key.split("\0") as [string, string, string, string]
    hits.push({
      key: [projectId, fileId, cellId, laneId],
      cases,
      action,
      src: src?.id ?? null,
      src_match: src ? srcMatch : null,
      stray,
      lost_ev: lost?.event.id ?? null,
    })
  }
  return hits
}

function sameSet(a: string[], b: string[]): boolean {
  const left = new Set(a)
  const right = new Set(b)
  if (left.size !== right.size) return false
  for (const item of left) if (!right.has(item)) return false
  return true
}
