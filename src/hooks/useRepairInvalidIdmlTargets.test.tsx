import { createHash } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"

const emit = vi.hoisted(() => ({
  emitPinnedIdmlTargetMarkup: vi.fn<(inputs: unknown[]) => Promise<string[]>>(),
  emitTargetCellCommit: vi.fn(),
  emitTargetCellCommitAndValidate: vi.fn(),
  emitCellValidate: vi.fn(),
}))
vi.mock("@/lib/sync/events-emit", () => emit)

import type { CellStore } from "@/hooks/useActiveCellStore"
import { useRepairInvalidIdmlTargets } from "./useRepairInvalidIdmlTargets"

const STYLE = "CharacterStyle/$ID/[No character style]"
const slot = (text: string) =>
  `<span data-idml-slot="0" data-idml-character-style="${STYLE}" data-idml-protected="slot">${text}</span>`
const BREAK = '<br data-idml-token="0" data-idml-token-kind="br" data-idml-protected="token" contenteditable="false">'
const SOURCE = `<p data-idml-version="2">${slot("Scope")}</p>`
const COPIED = `<p data-idml-version="2">${slot("النطاق")}${BREAK}</p>`
const REPAIRED = `<p data-idml-version="2">${slot("النطاق")}</p>`
const metadata = {
  idml: {
    version: 2,
    slotCount: 1,
    editableSlotIndexes: [0],
    protectedTokenCount: 0,
    anchorSequenceHash: createHash("sha256").update(`slot:0:editable:${STYLE}`).digest("hex"),
  },
}

function cell(over: Record<string, unknown> = {}) {
  return {
    id: "c7",
    originalHtml: SOURCE,
    translated: "النطاق\n",
    translatedHtml: COPIED,
    targetEventId: "edit-1",
    status: "validated",
    metadata,
    ...over,
  }
}

function open(cells: unknown[], over: Partial<Parameters<typeof useRepairInvalidIdmlTargets>[0]> = {}) {
  const store = { getAllCellViews: () => cells } as unknown as CellStore
  return renderHook((props: { version: number }) => useRepairInvalidIdmlTargets({
    enabled: true,
    projectId: "p",
    fileId: "f",
    author: "lead",
    targetLang: "Arabic",
    laneId: "lane-ar",
    store,
    version: props.version,
    ...over,
  }), { initialProps: { version: 1 } })
}

beforeEach(() => {
  for (const fn of Object.values(emit)) fn.mockReset()
  emit.emitPinnedIdmlTargetMarkup.mockResolvedValue(["e"])
})

describe("useRepairInvalidIdmlTargets", () => {
  it("saves a validated cell's repair as markup only, pinned to the edit and the lane", async () => {
    open([cell()])
    await waitFor(() => expect(emit.emitPinnedIdmlTargetMarkup).toHaveBeenCalledTimes(1))
    expect(emit.emitPinnedIdmlTargetMarkup).toHaveBeenCalledWith([{
      projectId: "p",
      fileId: "f",
      cellId: "c7",
      targetHtml: REPAIRED,
      editEventId: "edit-1",
      targetLang: "Arabic",
      laneId: "lane-ar",
      author: "lead",
    }])
  })

  it("never commits or validates in the reader's name, whatever the cell's state", async () => {
    open([cell(), cell({ id: "c8", status: "unvalidated" })])
    await waitFor(() => expect(emit.emitPinnedIdmlTargetMarkup).toHaveBeenCalled())
    expect(emit.emitTargetCellCommit).not.toHaveBeenCalled()
    expect(emit.emitTargetCellCommitAndValidate).not.toHaveBeenCalled()
    expect(emit.emitCellValidate).not.toHaveBeenCalled()
  })

  it("writes nothing for a reader who may not save markup", () => {
    open([cell()], { enabled: false })
    expect(emit.emitPinnedIdmlTargetMarkup).not.toHaveBeenCalled()
  })

  it("leaves a sound target, a plain sentence and an edit still being sent alone", () => {
    open([
      cell({ id: "sound", translatedHtml: REPAIRED }),
      cell({ id: "sentence", translatedHtml: "<p>النطاق</p>" }),
      cell({ id: "pending" }),
    ], { getPendingTargetEventId: (id) => (id === "pending" ? "mine" : null) })
    expect(emit.emitPinnedIdmlTargetMarkup).not.toHaveBeenCalled()
  })

  it("asks once per stored translation, and again after a failed save", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    emit.emitPinnedIdmlTargetMarkup.mockRejectedValueOnce(new Error("outbox closed"))
    const view = open([cell()])
    await waitFor(() => expect(console.warn).toHaveBeenCalled())
    view.rerender({ version: 2 })
    await waitFor(() => expect(emit.emitPinnedIdmlTargetMarkup).toHaveBeenCalledTimes(2))
    view.rerender({ version: 3 })
    expect(emit.emitPinnedIdmlTargetMarkup).toHaveBeenCalledTimes(2)
  })
})
