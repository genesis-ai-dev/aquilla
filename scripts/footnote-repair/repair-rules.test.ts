import { describe, expect, it } from "vitest"
import { autoReviewFailures, meaningUnchanged, restoreText } from "./repair-rules"

const NOTE = String.raw`\f + \fr 1:1 \ft NOTE\f*`
const before = `Alpha ${NOTE} river`

describe("meaningUnchanged", () => {
  it("treats whitespace, nbsp, and entities as the same meaning", () => {
    expect(meaningUnchanged(before, null, before).ok).toBe(true)
    expect(meaningUnchanged(`Alpha\u00a0river ${NOTE}`, null, `Alpha river ${NOTE}`).ok).toBe(true)
    expect(meaningUnchanged(`Alpha&nbsp;river ${NOTE}`, null, `Alpha river ${NOTE}`).ok).toBe(true)
    expect(meaningUnchanged(`Alpha&amp;nbsp;river ${NOTE}`, null, `Alpha river ${NOTE}`).ok).toBe(true)
  })

  it("reports M1 through M4 on made-up verse text", () => {
    const cases: Array<{ name: string; after: string; rule: string }> = [
      { name: "dropped note", after: "Alpha river", rule: "M1" },
      { name: "note text case", after: `Alpha ${NOTE.replace("NOTE", "note")} river`, rule: "M2" },
      { name: "note moved", after: `Alpha river ${NOTE}`, rule: "M3" },
      { name: "verse word", after: `Alpha ${NOTE} bank`, rule: "M4" },
    ]
    const seen = cases.map((row) => {
      const result = meaningUnchanged(before, null, row.after)
      return { name: row.name, ok: result.ok, rule: result.reasons.some((reason) => reason.startsWith(row.rule)) }
    })
    expect(seen).toEqual(cases.map((row) => ({ name: row.name, ok: false, rule: true })))
    const moved = meaningUnchanged(before, null, `Alpha river ${NOTE}`)
    expect(moved.reasons.some((reason) => reason.startsWith("M4"))).toBe(false)
    const reworded = meaningUnchanged(before, null, `Alpha ${NOTE} bank`)
    expect(reworded.reasons.some((reason) => reason.startsWith("M3"))).toBe(false)
  })
})

describe("autoReviewFailures", () => {
  const html = `<p>Example river text <sup class="footnote-marker" data-footnote="example note">1</sup> continues.</p>`
  const value = "Example river text 1 continues."
  const good = String.raw`Example river text \f + \fr 1:1 \ft example note\f* continues.`

  it("accepts a convert that keeps the note and the verse", () => {
    expect(autoReviewFailures({
      newValue: good,
      action: "convert",
      ref: "1:1",
      beforeValue: value,
      beforeHtml: html,
    })).toEqual([])
  })

  it("names each failed check", () => {
    const args = { action: "convert" as const, ref: "1:1", beforeValue: value, beforeHtml: html }
    const failed = [
      ["rescan_clean", good.replace("continues.", "<b>continues.</b>")],
      ["rescan_clean", good.replace("continues.", "continues.\u00a0")],
      ["marker_counts", "Example river text continues."],
      ["expected_output", good.replace("1:1", "2:2")],
      ["meaning_unchanged", good.replace("river", "ocean")],
    ] as const
    const named = failed.map(([check, next]) =>
      autoReviewFailures({ ...args, newValue: next }).some((failure) => failure.startsWith(check)),
    )
    expect(named).toEqual([true, true, true, true, true])
  })

  it("rejects a copy whose new value is not the source event", () => {
    const src = String.raw`River text \f + \fr 1:1 \ft example note\f* continues.`
    expect(autoReviewFailures({ newValue: src, action: "copy", srcValue: src })).toEqual([])
    expect(autoReviewFailures({ newValue: src + " extra", action: "copy", srcValue: src }).join(" ")).toContain("expected_output")
  })
})

describe("restoreText", () => {
  it("rebuilds a Codex sup as a paste-back USFM note", () => {
    const html = `<p>Example river text <sup class="footnote-marker" data-footnote="example note">1</sup> continues.</p>`
    expect(restoreText({ value: "Example river text 1 continues.", valueHtml: html, ref: "1:1" })).toBe(
      String.raw`\f + \fr 1:1 \ft example note\f*`,
    )
  })
})
