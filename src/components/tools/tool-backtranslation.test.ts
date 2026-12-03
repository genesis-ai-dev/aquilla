// AQU-2736 review: the extension bridge's back-translation calls, as the
// editor services wire them. A tool is never labelled a translator, and never
// replaces a reading a translator wrote or corrected by hand.
import { describe, it, expect, vi } from "vitest"
import type { CellData } from "@/hooks/useCells"
import type { BacktranslationRecord } from "@/lib/completion/bt-record"
import { toolBacktranslate, toolSaveBacktranslation } from "./tool-backtranslation"

const cell = (over: Partial<CellData> = {}) => ({ id: "c1", fileId: "f1", translated: "Mwanzo", ...over }) as CellData
const record = (polished: boolean): BacktranslationRecord =>
  ({ cellId: "c1", btText: "In the beginning", targetEventId: "e1", forText: "Mwanzo", polished, createdAt: 1 })

function deps(over: { cell?: CellData; record?: BacktranslationRecord } = {}) {
  const c = over.cell ?? cell()
  return {
    cellOf: () => c,
    cache: over.record ? new Map([["c1", over.record]]) : undefined,
    runBacktranslation: vi.fn(async () => {}),
    saveBacktranslation: vi.fn(),
  }
}

describe("backtranslation.run from a tool", () => {
  it("reads back a line with no reading", async () => {
    const d = deps()
    expect(await toolBacktranslate(d, "c1")).toBe(true)
    expect(d.runBacktranslation).toHaveBeenCalledWith(d.cellOf(), "read-back")
  })

  it("regenerates an AI reading", async () => {
    const d = deps({ record: record(true) })
    expect(await toolBacktranslate(d, "c1")).toBe(true)
    expect(d.runBacktranslation).toHaveBeenCalledWith(d.cellOf(), "regenerate")
  })

  it("skips a translator's reading and reports it skipped", async () => {
    const d = deps({ record: record(false) })
    expect(await toolBacktranslate(d, "c1")).toBe(false)
    expect(d.runBacktranslation).not.toHaveBeenCalled()
  })
})

describe("backtranslation.save from a tool", () => {
  it("stores a tool's text as machine text, never as a translator's", () => {
    const d = deps({ record: record(true) })
    expect(toolSaveBacktranslation(d, "c1", "At the start")).toBe(true)
    expect(d.saveBacktranslation).toHaveBeenCalledExactlyOnceWith(d.cellOf(), "At the start", true)
  })

  it("saves on a line with no reading", () => {
    const d = deps()
    expect(toolSaveBacktranslation(d, "c1", "At the start")).toBe(true)
    expect(d.saveBacktranslation).toHaveBeenCalledWith(d.cellOf(), "At the start", true)
  })

  it("skips a translator's reading and reports it skipped", () => {
    const d = deps({ record: record(false) })
    expect(toolSaveBacktranslation(d, "c1", "At the start")).toBe(false)
    expect(d.saveBacktranslation).not.toHaveBeenCalled()
  })

  it("reads the cell's own reading when nothing is cached", () => {
    const d = deps({ cell: cell({ backtranslation: "In the beginning", backtranslationPolished: false } as Partial<CellData>) })
    expect(toolSaveBacktranslation(d, "c1", "At the start")).toBe(false)
  })
})
