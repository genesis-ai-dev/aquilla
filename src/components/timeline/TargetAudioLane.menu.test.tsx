// AQU-1767 (Sam, 2026-10-14): a take's right-click menu.
import { describe, it, expect, vi } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
vi.mock("@/lib/audio/transport-pause", () => ({ pauseAllTransports: vi.fn() }))

import { TargetAudioLane, type ChangeVoiceMenuState, type TakeMenuActions } from "./TargetAudioLane"
import type { CellData } from "@/hooks/useCells"
import { renderWithTooltips } from "@/test-utils/tooltip"
import { takeMenuRefusals } from "./take-menu-refusals"
import { ROLE } from "@/lib/sync/role-policy"
import { translate } from "@/lib/i18n/translate"

const SOURCE_ID = "audio-f1-1690000000-shared.mp3"
const TAKE = "audio-c1-1700000000-take.wav"
const PIECE = "audio-c1-1700000500-piece.wav"

function cell(attachments: Record<string, object>): CellData {
  return {
    id: "c1", fileId: "f1", original: "", translated: "",
    medium: "media", startTime: 10, endTime: 20,
    selectedAudioId: TAKE,
    attachments: {
      ...attachments,
      [SOURCE_ID]: { type: "audio", url: "frontier-audio://src", slot: "recording", role: "source" },
    },
  } as unknown as CellData
}

const oneTake = () =>
  cell({ [TAKE]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 4000, label: "Take 1" } })

const base = {
  validationRequirementAudio: 1,
  pxPerSec: 40,
  viewStartSec: 0,
  viewEndSec: 100,
  selectedId: null,
  editable: true,
  snapEnabled: false,
  onSelect: () => {},
}

/** AQU-2026: a Change voice state with nothing in the way, overridable. */
function changeVoiceState(over: Partial<ChangeVoiceMenuState> = {}): ChangeVoiceMenuState {
  return {
    voiceName: "Narrator",
    blocker: null,
    ...over,
  }
}

function menuActions(over: Partial<TakeMenuActions> = {}): Required<TakeMenuActions> {
  return {
    reRecord: vi.fn(),
    regenerate: vi.fn(),
    changeVoice: vi.fn(),
    changeVoiceState: vi.fn(() => changeVoiceState()),
    rename: vi.fn(),
    remove: vi.fn(),
    vote: vi.fn(),
    voteState: vi.fn(() => ({ canVote: true, voted: false })),
    ...over,
  } as Required<TakeMenuActions>
}

/** Right-click the chip at `clientX` (happy-dom lays it at x = 0, so x is the offset in). */
function rightClick(testId: string, clientX: number) {
  const chip = screen.getByTestId(testId)
  fireEvent.pointerDown(chip, { button: 2, clientX, pointerId: 1 })
  fireEvent.contextMenu(chip, { button: 2, clientX })
}

describe("TargetAudioLane — a take's right-click menu (AQU-1767)", () => {
  it("offers split, re-record, regenerate, approve, rename and delete", async () => {
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
        onCutTarget={vi.fn()}
        takeMenu={menuActions()}
      />,
    )
    rightClick("tl-target-c1", 80)
    for (const id of ["split", "rerecord", "regenerate", "vote", "rename", "delete"]) {
      expect(await screen.findByTestId(`tl-take-menu-${id}`), id).toBeInTheDocument()
    }
    expect(screen.getByTestId("tl-take-menu-split").textContent).toBe("Split here")
    expect(screen.getByTestId("tl-take-menu-vote").textContent).toContain("Validate this take")
    expect(screen.getByTestId("tl-take-menu-delete").textContent).toContain("Delete take")
  })

  it("splits where it was right-clicked, in the take's own ms", async () => {
    const onCutTarget = vi.fn()
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
        onCutTarget={onCutTarget}
        takeMenu={menuActions()}
      />,
    )
    // 80px at 40px/s = 2s into a take that starts at 10s.
    rightClick("tl-target-c1", 80)
    fireEvent.click(await screen.findByTestId("tl-take-menu-split"))
    expect(onCutTarget).toHaveBeenCalledTimes(1)
    const [cellId, audioId, atMs] = onCutTarget.mock.calls[0]
    expect([cellId, audioId]).toEqual(["c1", TAKE])
    expect(atMs).toBeCloseTo(2000)
  })

  it("cannot split right at the edge", async () => {
    const onCutTarget = vi.fn()
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
        onCutTarget={onCutTarget}
        takeMenu={menuActions()}
      />,
    )
    rightClick("tl-target-c1", 2)
    const split = await screen.findByTestId("tl-take-menu-split")
    expect(split.getAttribute("aria-disabled") === "true" || split.hasAttribute("data-disabled")).toBe(true)
    fireEvent.click(split)
    expect(onCutTarget).not.toHaveBeenCalled()
  })

  it("hands each action this take", async () => {
    const actions = menuActions()
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
        onCutTarget={vi.fn()}
        takeMenu={actions}
      />,
    )
    const pick = async (id: string) => {
      rightClick("tl-target-c1", 80)
      fireEvent.click(await screen.findByTestId(`tl-take-menu-${id}`))
    }
    await pick("rerecord")
    expect(actions.reRecord).toHaveBeenCalledWith("c1")
    await pick("regenerate")
    expect(actions.regenerate).toHaveBeenCalledWith("c1")
    await pick("vote")
    expect(actions.vote).toHaveBeenCalledWith("c1", TAKE, true)
    await pick("rename")
    expect(actions.rename).toHaveBeenCalledWith("c1", TAKE, "Take 1")
    await pick("delete")
    expect(actions.remove).toHaveBeenCalledWith("c1", TAKE)
  })

  it("offers to withdraw your approval once you have given it, and nothing to someone who may not vote", async () => {
    const voted = menuActions({ voteState: vi.fn(() => ({ canVote: true, voted: true })) })
    const { unmount } = render(
      <TargetAudioLane {...base} items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]} onCutTarget={vi.fn()} takeMenu={voted} />,
    )
    rightClick("tl-target-c1", 80)
    const item = await screen.findByTestId("tl-take-menu-vote")
    expect(item.textContent).toContain("Remove my validation")
    fireEvent.click(item)
    expect(voted.vote).toHaveBeenCalledWith("c1", TAKE, false)
    unmount()

    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
        onCutTarget={vi.fn()}
        takeMenu={menuActions({ voteState: vi.fn(() => ({ canVote: false, voted: false })) })}
      />,
    )
    rightClick("tl-target-c1", 80)
    await screen.findByTestId("tl-take-menu-rename")
    expect(screen.queryByTestId("tl-take-menu-vote")).toBeNull()
  })

  // AQU-2733 review: your only vote is the automatic one from recording the
  // take — the item approves it yourself, never withdraws it.
  it("on a take carrying only your automatic vote, offers to approve it yourself", async () => {
    const auto = menuActions({ voteState: vi.fn(() => ({ canVote: true, voted: false, auto: true })) })
    render(
      <TargetAudioLane {...base} items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]} onCutTarget={vi.fn()} takeMenu={auto} />,
    )
    rightClick("tl-target-c1", 80)
    const item = await screen.findByTestId("tl-take-menu-vote")
    expect(item.textContent).toContain("Validated automatically — validate it yourself")
    fireEvent.click(item)
    expect(auto.vote).toHaveBeenCalledWith("c1", TAKE, true)
  })

  it("names a cut take's part a piece", async () => {
    const c = cell({
      [TAKE]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 4000, trimEndMs: 2000, label: "Take 1 · 1" },
      [PIECE]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 4000, trimStartMs: 2000, pieceOf: TAKE, label: "Take 1 · 4" },
    })
    const actions = menuActions()
    render(
      <TargetAudioLane
        {...base}
        items={[
          { cell: c, kind: "take", audioId: TAKE, pieceIndex: 0, pieceCount: 2 },
          { cell: c, kind: "take", audioId: PIECE, pieceIndex: 1, pieceCount: 2 },
        ]}
        onCutTarget={vi.fn()}
        takeMenu={actions}
      />,
    )
    rightClick("tl-target-c1-p2", 20)
    expect((await screen.findByTestId("tl-take-menu-delete")).textContent).toContain("Delete this piece")
    // Decision 7: a piece is approved and renamed on its own, and the rename
    // box opens holding the piece's own name, numbered by where it sits.
    expect(screen.getByTestId("tl-take-menu-vote").textContent).toContain("Validate this piece")
    expect(actions.voteState).toHaveBeenCalledWith("c1", PIECE)
    fireEvent.click(screen.getByTestId("tl-take-menu-vote"))
    expect(actions.vote).toHaveBeenCalledWith("c1", PIECE, true)
    rightClick("tl-target-c1-p2", 20)
    fireEvent.click(await screen.findByTestId("tl-take-menu-rename"))
    expect(actions.rename).toHaveBeenCalledWith("c1", PIECE, "Take 1 · 2")
  })

  it("opens a piece renamed on its own with that name", async () => {
    const c = cell({
      [TAKE]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 4000, trimEndMs: 2000, label: "Take 1 · 1" },
      [PIECE]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 4000, trimStartMs: 2000, pieceOf: TAKE, label: "Chorus" },
    })
    const actions = menuActions()
    render(
      <TargetAudioLane
        {...base}
        items={[
          { cell: c, kind: "take", audioId: TAKE, pieceIndex: 0, pieceCount: 2 },
          { cell: c, kind: "take", audioId: PIECE, pieceIndex: 1, pieceCount: 2 },
        ]}
        takeMenu={actions}
      />,
    )
    rightClick("tl-target-c1-p2", 20)
    fireEvent.click(await screen.findByTestId("tl-take-menu-rename"))
    expect(actions.rename).toHaveBeenCalledWith("c1", PIECE, "Chorus")
    rightClick("tl-target-c1", 20)
    fireEvent.click(await screen.findByTestId("tl-take-menu-rename"))
    expect(actions.rename).toHaveBeenLastCalledWith("c1", TAKE, "Take 1 · 1")
  })

  it("opens nothing on a timeline you cannot edit", () => {
    render(
      <TargetAudioLane
        {...base}
        editable={false}
        items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
        onCutTarget={vi.fn()}
        takeMenu={menuActions()}
      />,
    )
    rightClick("tl-target-c1", 80)
    expect(screen.queryByTestId("tl-take-menu-split")).toBeNull()
  })
})

/**
 * AQU-2026: Change voice for one line, from the take menu. The Audio tab's
 * voice card is the only other home for it and a time-ordered (Media) file
 * draws no voice cards, so these are the rules the Media surface has.
 */
describe("TargetAudioLane — per-line Change voice (AQU-2026)", () => {
  const lane = (actions: Required<TakeMenuActions>) => (
    <TargetAudioLane
      {...base}
      items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
      onCutTarget={vi.fn()}
      takeMenu={actions}
    />
  )

  it("converts this line in one click — no quality submenu (AQU-2291)", async () => {
    const actions = menuActions()
    render(lane(actions))
    rightClick("tl-target-c1", 80)
    const item = await screen.findByTestId("tl-take-menu-change-voice")
    expect(item.textContent).toContain("Change voice")
    fireEvent.click(item)
    expect(actions.changeVoice).toHaveBeenCalledWith("c1", TAKE)
    expect(actions.changeVoiceState).toHaveBeenCalledWith("c1", TAKE)
  })

  // AQU-2499 (review, Nov 9): on an added track the menu re-voiced the main
  // track's take; it now names the take that was right-clicked.
  it("names the take right-clicked, so an added track's take is the one converted", async () => {
    const ADDED = "audio-c1-1700000900-added.wav"
    const actions = menuActions()
    const onAdded = cell({ [ADDED]: { type: "audio", url: "frontier-audio://added", slot: "0199aaaa-track", durationMs: 4000 } })
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: onAdded, kind: "take", audioId: ADDED }]}
        onCutTarget={vi.fn()}
        takeMenu={actions}
      />,
    )
    rightClick("tl-target-c1", 80)
    fireEvent.click(await screen.findByTestId("tl-take-menu-change-voice"))
    expect(actions.changeVoiceState).toHaveBeenCalledWith("c1", ADDED)
    expect(actions.changeVoice).toHaveBeenCalledWith("c1", ADDED)
  })

  it("says nothing on a line whose only sound is the film's own audio", async () => {
    render(lane(menuActions({ changeVoiceState: vi.fn(() => null) })))
    rightClick("tl-target-c1", 80)
    // The rest of the menu is there; Change voice simply is not.
    await screen.findByTestId("tl-take-menu-regenerate")
    expect(screen.queryByTestId("tl-take-menu-change-voice")).toBeNull()
  })

  it.each([
    ["not-trained" as const, "Narrator can read text but can't re-voice recordings — Change voice works with character, trained and ElevenLabs voices."],
    ["up-to-date" as const, "This take is already in Narrator's voice"],
  ])("greys the item under its own name, the reason behind its (i), when it cannot run (%s)", async (blocker, reason) => {
    // AQU-2585 (browser pass, Nov 27): like every greyed item in this menu,
    // Change voice keeps its short name and says why behind a click (i); its
    // long reason used to be its label.
    const actions = menuActions({ changeVoiceState: vi.fn(() => changeVoiceState({ blocker })) })
    render(lane(actions))
    rightClick("tl-target-c1", 80)
    const item = await screen.findByTestId("tl-take-menu-change-voice")
    expect(item.getAttribute("aria-disabled") === "true" || item.hasAttribute("data-disabled")).toBe(true)
    expect(item).toHaveAccessibleName("Change voice")
    expect(item).toHaveAccessibleDescription(reason)
    const text = screen.getByTestId("tl-take-menu-change-voice-reason")
    expect(text).toHaveAttribute("data-open", "false")
    await userEvent.click(screen.getByRole("button", { name: "About Change voice" }))
    expect(text).toHaveAttribute("data-open", "true")
    expect(text).toHaveTextContent(reason)
    fireEvent.click(item)
    expect(actions.changeVoice).not.toHaveBeenCalled()
  })

  // A conversion already running on the line has no extra words: greyed, no (i).
  it("greys the item with no (i) while a conversion runs on the line", async () => {
    const actions = menuActions({ changeVoiceState: vi.fn(() => changeVoiceState({ blocker: "busy" })) })
    render(lane(actions))
    rightClick("tl-target-c1", 80)
    const item = await screen.findByTestId("tl-take-menu-change-voice")
    expect(item.getAttribute("aria-disabled") === "true" || item.hasAttribute("data-disabled")).toBe(true)
    expect(item.textContent).toBe("Change voice")
    expect(screen.queryByTestId("tl-take-menu-change-voice-info")).toBeNull()
    fireEvent.click(item)
    expect(actions.changeVoice).not.toHaveBeenCalled()
  })

  it("offers nothing on a timeline you cannot edit", () => {
    render(
      <TargetAudioLane
        {...base}
        editable={false}
        items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
        onCutTarget={vi.fn()}
        takeMenu={menuActions()}
      />,
    )
    rightClick("tl-target-c1", 80)
    expect(screen.queryByTestId("tl-take-menu-change-voice")).toBeNull()
  })
})

// AQU-2499 (review, Nov 9): Change voice on a line whose recording other lines
// share converted the whole recording, paid, once per line. It is refused,
// and the item says why in one sentence.
describe("TargetAudioLane — Change voice on a recording several lines share", () => {
  it("greys the item and says how many lines share the recording", async () => {
    const actions = menuActions({ changeVoiceState: vi.fn(() => changeVoiceState({ blocker: "shared", sharedLines: 24 })) })
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
        onCutTarget={vi.fn()}
        takeMenu={actions}
      />,
    )
    rightClick("tl-target-c1", 80)
    const item = await screen.findByTestId("tl-take-menu-change-voice")
    expect(item.getAttribute("aria-disabled") === "true" || item.hasAttribute("data-disabled")).toBe(true)
    expect(item).toHaveAccessibleName("Change voice")
    expect(item).toHaveAccessibleDescription("This recording is shared by 24 lines, so Change voice can't re-voice one line of it yet.")
    fireEvent.click(item)
    expect(actions.changeVoice).not.toHaveBeenCalled()
  })
})

// AQU-2503 (Sam, Nov 9): a hidden line never reaches the timeline, so a take's
// menu has no "hidden" case any more: it offers re-record as on any take.
describe("TargetAudioLane — a take's menu has no hidden case (AQU-2503)", () => {
  it("offers re-record whatever it is handed", async () => {
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: { ...oneTake(), hidden: true } as CellData, kind: "take", audioId: TAKE }]}
        takeMenu={menuActions()}
      />,
    )
    rightClick("tl-target-c1", 80)
    expect(await screen.findByTestId("tl-take-menu-rename")).toBeInTheDocument()
    expect(screen.getByTestId("tl-take-menu-rerecord")).toBeInTheDocument()
  })
})

// AQU-1758: the Audio view's voice card turned a take into a character, and
// named a take's voice when it was not the line's. The timeline does both now.
const GEN = "audio-c1-1700000900-gen.wav"
const generatedTake = () =>
  cell({ [GEN]: { type: "audio", url: "frontier-audio://gen", slot: "generatedVoice", durationMs: 4000, voiceId: "v-narrator" } })

describe("TargetAudioLane — train a voice from a take (AQU-1758, AQU-2291)", () => {
  it("offers it on a person's take, and hands over the take's line and audio", async () => {
    const trainFromTake = vi.fn()
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
        takeMenu={menuActions({ trainFromTake })}
      />,
    )
    rightClick("tl-target-c1", 80)
    const item = await screen.findByTestId("tl-take-menu-train-voice")
    expect(item.textContent).toBe("Train a voice from this recording")
    fireEvent.click(item)
    expect(trainFromTake).toHaveBeenCalledWith("c1", TAKE)
  })

  it("leaves it out on a generated take, and for someone who may not make voices", async () => {
    const { unmount } = render(
      <TargetAudioLane
        {...base}
        items={[{ cell: generatedTake(), kind: "generated", audioId: GEN }]}
        takeMenu={menuActions({ trainFromTake: vi.fn() })}
      />,
    )
    rightClick("tl-target-c1", 80)
    await screen.findByTestId("tl-take-menu-regenerate")
    expect(screen.queryByTestId("tl-take-menu-train-voice")).toBeNull()
    unmount()
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
        takeMenu={menuActions()}
      />,
    )
    rightClick("tl-target-c1", 80)
    await screen.findByTestId("tl-take-menu-rerecord")
    expect(screen.queryByTestId("tl-take-menu-train-voice")).toBeNull()
  })
})

describe("TargetAudioLane — a take's voice on its clip (AQU-1758)", () => {
  it("names the take's voice when it is not the line's, with the reason in its right-click details (AQU-2260)", async () => {
    renderWithTooltips(
      <TargetAudioLane
        {...base}
        items={[{ cell: generatedTake(), kind: "generated", audioId: GEN }]}
        takeVoiceFor={() => ({ takeVoiceName: "Narrator", lineVoiceName: "Naomi" })}
      />,
    )
    expect(screen.getByTestId("tl-target-c1-take-voice")).toHaveTextContent("Narrator")
    // AQU-2260: hovering the clip shows nothing; the sentence is at the top
    // of its right-click menu, among the take's details.
    await userEvent.setup().hover(screen.getByTestId("tl-target-c1"))
    expect(screen.queryByRole("tooltip")).toBeNull()
    fireEvent.contextMenu(screen.getByTestId("tl-target-c1"), { button: 2 })
    expect((await screen.findByTestId("tl-take-details-c1")).textContent)
      .toContain("This take was voiced by Narrator. The line’s voice is now Naomi.")
  })

  it("says the voice was removed when it is no longer in the project", () => {
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: generatedTake(), kind: "generated", audioId: GEN }]}
        takeVoiceFor={() => ({ takeVoiceName: null, lineVoiceName: "Naomi" })}
      />,
    )
    expect(screen.getByTestId("tl-target-c1-take-voice")).toHaveTextContent("Removed voice")
  })

  it("names nothing when the take's voice is the line's", () => {
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: generatedTake(), kind: "generated", audioId: GEN }]}
        takeVoiceFor={() => null}
      />,
    )
    expect(screen.queryByTestId("tl-target-c1-take-voice")).toBeNull()
  })
})

// AQU-1758 (Sam, decision 4): a ⋯ in the take's top-right corner, on hover,
// opens the same menu as a right-click.
describe("TargetAudioLane — a take's ⋯ (AQU-1758)", () => {
  it("opens the take's menu, the same items as a right-click", async () => {
    const trainFromTake = vi.fn()
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
        onCutTarget={vi.fn()}
        onOpenRecording={vi.fn()}
        takeMenu={menuActions({ trainFromTake })}
      />,
    )
    const more = screen.getByTestId("tl-target-c1-more")
    expect(more).toHaveAttribute("aria-label", "More actions")
    // AQU-2235: both in the name bar's right end, the ⋯ to the right of the mic.
    const hover = screen.getByTestId("tl-target-c1-bar-hover")
    expect(hover.contains(more)).toBe(true)
    expect(screen.getByTestId("tl-target-c1-record").nextElementSibling).toBe(more)
    fireEvent.click(more)
    for (const id of ["split", "rerecord", "regenerate", "train-voice", "vote", "rename", "delete"]) {
      expect(await screen.findByTestId(`tl-take-menu-${id}`), id).toBeInTheDocument()
    }
    fireEvent.click(screen.getByTestId("tl-take-menu-train-voice"))
    expect(trainFromTake).toHaveBeenCalledWith("c1", TAKE)
  })

  it("splits at the playhead from there, when the playhead is on the take", async () => {
    const onCutTarget = vi.fn()
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
        onCutTarget={onCutTarget}
        takeMenu={menuActions()}
        getPlayheadSec={() => 11.5}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-target-c1-more"))
    const split = await screen.findByTestId("tl-take-menu-split")
    expect(split.textContent).toBe("Split at the playhead")
    fireEvent.click(split)
    const [cellId, audioId, atMs] = onCutTarget.mock.calls[0]
    expect([cellId, audioId]).toEqual(["c1", TAKE])
    expect(atMs).toBeCloseTo(1500)
  })

  it("cannot split from there when the playhead is off the take", async () => {
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
        onCutTarget={vi.fn()}
        takeMenu={menuActions()}
        getPlayheadSec={() => 40}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-target-c1-more"))
    expect(await screen.findByTestId("tl-take-menu-split")).toHaveAttribute("data-disabled")
  })

  it("gives a narrow take the same button", () => {
    const narrow = cell({ [TAKE]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 300 } })
    render(
      <TargetAudioLane
        {...base}
        items={[{ cell: narrow, kind: "take", audioId: TAKE }]}
        onOpenRecording={vi.fn()}
        takeMenu={menuActions()}
      />,
    )
    // 0.3 s at 40 px/s is 12 px: no room for the mic, the ⋯ is still there —
    // in the name bar (AQU-2235), the same glyph as on a wide take.
    expect(screen.queryByTestId("tl-target-c1-record")).toBeNull()
    expect(screen.getByTestId("tl-target-c1-bar-hover").contains(screen.getByTestId("tl-target-c1-more"))).toBe(true)
  })

  it("is not there for someone who cannot change the take", () => {
    render(
      <TargetAudioLane
        {...base}
        editable={false}
        items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]}
        takeMenu={menuActions()}
      />,
    )
    expect(screen.queryByTestId("tl-target-c1-more")).toBeNull()
  })
})

// AQU-1758 (Sam's decision 3): following the recordings, a gap someone
// dragged open between two pieces of a take is deliberate silence. It is
// drawn as nothing at all — plain timeline (Sam, Oct 28) — but it still
// counts in the line's length and plays as silence.
describe("TargetAudioLane — the silence inside a split take (AQU-1758)", () => {
  it("draws nothing in the gap between two pieces, and the line keeps it", async () => {
    const SPLIT_TAKE = "audio-c1-1700000000-take.wav"
    const SPLIT_PIECE = "audio-c1-1700000500-piece.wav"
    const c = {
      id: "c1", fileId: "f1", original: "", translated: "", medium: "text",
      selectedAudioId: SPLIT_TAKE,
      attachments: {
        [SPLIT_TAKE]: { type: "audio", url: "frontier-audio://t", slot: "recording", durationMs: 4000, trimStartMs: 200, trimEndMs: 1500 },
        [SPLIT_PIECE]: { type: "audio", url: "frontier-audio://t", slot: "recording", pieceOf: SPLIT_TAKE, durationMs: 4000, trimStartMs: 2500, trimEndMs: 3700,
          // Moved 0.7 s along from the end of the first piece.
          targetOffsetMs: 700 },
      },
    } as unknown as CellData
    const { buildTimelineLayout } = await import("@/lib/timeline/layout")
    const layout = buildTimelineLayout("audioFirst", [c], [c], null, { standInLenSec: () => 2 })
    renderWithTooltips(
      <TargetAudioLane
        {...base}
        layout={layout}
        items={[
          { cell: c, kind: "take", audioId: SPLIT_TAKE, pieceIndex: 0, pieceCount: 2 },
          { cell: c, kind: "take", audioId: SPLIT_PIECE, pieceIndex: 1, pieceCount: 2 },
        ]}
      />,
    )
    // No band, no words.
    expect(screen.queryByTestId(`tl-target-gap-${SPLIT_PIECE}`)).toBeNull()
    expect(screen.queryByRole("img", { name: /pause/i })).toBeNull()
    // The silence is still the line's: 1.3 s, then 0.7 s of nothing, then the
    // 1.2 s piece — 3.2 s in all, the second piece starting at 2.0 s (80 px).
    expect(layout.programme?.byCellId.get("c1")?.slotLenSec).toBeCloseTo(3.2, 5)
    expect(screen.getByTestId("tl-target-c1-p2").style.left).toBe("80px")
  })
})

/**
 * AQU-2585 (Sam, Nov 13, question 47): Split here, Re-record, Rename, Delete
 * take and Approve this take stay in the menu for people who cannot do them,
 * greyed out under their own names, with the reason behind a click (i), the
 * ⋯ menu's rule (AQU-2260): a click opens it in place under the label and a
 * second shuts it, it never runs the item, and it is the item's accessible
 * description. The sentences are the role policy's own floors: every audio
 * write needs Contributor, an approval needs Reviewer.
 */
describe("TargetAudioLane — items you cannot use say why (AQU-2585)", () => {
  const NEED_CONTRIBUTOR = (who: string) => `${who} cannot perform this action — you need at least Contributor access.`
  const NEED_REVIEWER = (who: string) => `${who} cannot perform this action — you need at least Reviewer access.`
  const REFUSED: Record<string, { refusals: NonNullable<TakeMenuActions["refusals"]>; voteWorks: boolean }> = {
    viewer: {
      refusals: {
        split: NEED_CONTRIBUTOR("Viewers"), reRecord: NEED_CONTRIBUTOR("Viewers"), regenerate: NEED_CONTRIBUTOR("Viewers"), changeVoice: NEED_CONTRIBUTOR("Viewers"), rename: NEED_CONTRIBUTOR("Viewers"),
        remove: NEED_CONTRIBUTOR("Viewers"), vote: NEED_REVIEWER("Viewers"),
      },
      voteWorks: false,
    },
    commenter: {
      refusals: {
        split: NEED_CONTRIBUTOR("Commenters"), reRecord: NEED_CONTRIBUTOR("Commenters"), regenerate: NEED_CONTRIBUTOR("Commenters"), changeVoice: NEED_CONTRIBUTOR("Commenters"), rename: NEED_CONTRIBUTOR("Commenters"),
        remove: NEED_CONTRIBUTOR("Commenters"), vote: NEED_REVIEWER("Commenters"),
      },
      voteWorks: false,
    },
    reviewer: {
      refusals: {
        split: NEED_CONTRIBUTOR("Reviewers"), reRecord: NEED_CONTRIBUTOR("Reviewers"), regenerate: NEED_CONTRIBUTOR("Reviewers"), changeVoice: NEED_CONTRIBUTOR("Reviewers"), rename: NEED_CONTRIBUTOR("Reviewers"),
        remove: NEED_CONTRIBUTOR("Reviewers"),
      },
      voteWorks: true,
    },
  }
  // test id → the refusal it shows, and each item's own name.
  const ITEMS = [
    ["split", "split", "Split here"],
    ["rerecord", "reRecord", "Re-record this line"],
    ["regenerate", "regenerate", "Regenerate voice"],
    ["change-voice", "changeVoice", "Change voice"],
    ["rename", "rename", "Rename…"],
    ["delete", "remove", "Delete take"],
    ["vote", "vote", "Validate this take"],
  ] as const

  const isDisabled = (el: HTMLElement) => el.getAttribute("aria-disabled") === "true" || el.hasAttribute("data-disabled")

  /** The refused item's (i): its own name, greyed, the reason shut until clicked. */
  async function expectReasonBehindInfo(id: string, label: string, reason: string) {
    const item = await screen.findByTestId(`tl-take-menu-${id}`)
    expect(isDisabled(item), id).toBe(true)
    expect(item, id).toHaveAccessibleName(label)
    expect(item, id).toHaveAccessibleDescription(reason)
    expect(screen.getByTestId(`tl-take-menu-${id}-info`), id).toBeInTheDocument()
    const info = screen.getByRole("button", { name: `About ${label}` })
    const text = screen.getByTestId(`tl-take-menu-${id}-reason`)
    expect(text, id).toHaveAttribute("data-open", "false")
    await userEvent.click(info)
    expect(text, id).toHaveAttribute("data-open", "true")
    expect(text, id).toHaveTextContent(reason)
    await userEvent.click(info)
    expect(text, id).toHaveAttribute("data-open", "false")
    fireEvent.click(item)
  }

  it.each(Object.keys(REFUSED))("a %s sees each item they cannot use greyed under its own name, the reason behind its (i), and nothing runs", async (role) => {
    const { refusals, voteWorks } = REFUSED[role]
    const onCutTarget = vi.fn()
    const actions = menuActions({ refusals })
    render(
      <TargetAudioLane {...base} items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]} onCutTarget={onCutTarget} takeMenu={actions} />,
    )
    for (const [id, key, label] of ITEMS) {
      rightClick("tl-target-c1", 80)
      const reason = refusals[key]
      if (reason == null) {
        const item = await screen.findByTestId(`tl-take-menu-${id}`)
        expect(isDisabled(item), id).toBe(false)
        expect(screen.queryByTestId(`tl-take-menu-${id}-info`), id).toBeNull()
        continue
      }
      await expectReasonBehindInfo(id, label, reason)
    }
    expect(onCutTarget).not.toHaveBeenCalled()
    expect(actions.reRecord).not.toHaveBeenCalled()
    expect(actions.regenerate).not.toHaveBeenCalled()
    expect(actions.changeVoice).not.toHaveBeenCalled()
    expect(actions.rename).not.toHaveBeenCalled()
    expect(actions.remove).not.toHaveBeenCalled()
    if (voteWorks) {
      rightClick("tl-target-c1", 80)
      const vote = await screen.findByTestId("tl-take-menu-vote")
      expect(vote.textContent).toBe("Validate this take")
      fireEvent.click(vote)
      expect(actions.vote).toHaveBeenCalledWith("c1", TAKE, true)
    } else {
      expect(actions.vote).not.toHaveBeenCalled()
    }
  })

  // Change voice is refused by the voice too (no trained model, already in it,
  // a conversion running). As for the approval, the role's reason comes first.
  it.each(["not-trained", "up-to-date", "busy"] as const)(
    "a viewer's Change voice gives the role's reason over the voice's (%s), and runs nothing",
    async (blocker) => {
      const reason = NEED_CONTRIBUTOR("Viewers")
      const actions = menuActions({
        refusals: { changeVoice: reason },
        changeVoiceState: vi.fn(() => changeVoiceState({ blocker })),
      })
      render(
        <TargetAudioLane {...base} items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]} onCutTarget={vi.fn()} takeMenu={actions} />,
      )
      rightClick("tl-target-c1", 80)
      await expectReasonBehindInfo("change-voice", "Change voice", reason)
      expect(screen.getByTestId("tl-take-menu-change-voice-reason")).not.toHaveTextContent("Narrator")
      expect(actions.changeVoice).not.toHaveBeenCalled()
    },
  )

  // The approval is refused by more than the role: the project's audio floor,
  // its named validators, no self-approval, the person's assignment. Each is
  // greyed with its reason like the rest, never hidden.
  it("greys Approve this take with the reason the take refuses it, and runs nothing", async () => {
    const reason = "You recorded this — someone else must validate it"
    const actions = menuActions({ voteState: vi.fn(() => ({ canVote: false, voted: false, refusal: reason })) })
    render(
      <TargetAudioLane {...base} items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]} onCutTarget={vi.fn()} takeMenu={actions} />,
    )
    rightClick("tl-target-c1", 80)
    await expectReasonBehindInfo("vote", "Validate this take", reason)
    expect(actions.vote).not.toHaveBeenCalled()
  })

  // Browser pass, Nov 27: in Safari a tap on a greyed item's (i) did nothing.
  // The disabled item cancelled the tap's pointerdown, and Safari then makes no
  // click. The (i) keeps its pointerdown, so the click comes and opens it.
  it("a tap on a greyed item's (i) opens the reason: its pointerdown is not cancelled", async () => {
    const reason = NEED_CONTRIBUTOR("Viewers")
    const actions = menuActions({ refusals: { remove: reason } })
    render(
      <TargetAudioLane {...base} items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]} onCutTarget={vi.fn()} takeMenu={actions} />,
    )
    rightClick("tl-target-c1", 80)
    await screen.findByTestId("tl-take-menu-delete")
    const info = screen.getByRole("button", { name: "About Delete take" })
    const text = screen.getByTestId("tl-take-menu-delete-reason")
    expect(fireEvent.pointerDown(info, { pointerType: "touch", pointerId: 2, button: 0 }), "pointerdown cancelled").toBe(true)
    fireEvent.pointerUp(info, { pointerType: "touch", pointerId: 2, button: 0 })
    fireEvent.click(info)
    expect(text).toHaveAttribute("data-open", "true")
    expect(screen.getByTestId("tl-take-menu-delete")).toBeInTheDocument()
    expect(actions.remove).not.toHaveBeenCalled()
  })

  it("a keyboard user opens and shuts the (i) with Enter and Space, the menu staying open", async () => {
    const reason = NEED_CONTRIBUTOR("Viewers")
    const actions = menuActions({ refusals: { rename: reason } })
    render(
      <TargetAudioLane {...base} items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]} onCutTarget={vi.fn()} takeMenu={actions} />,
    )
    rightClick("tl-target-c1", 80)
    await screen.findByTestId("tl-take-menu-rename")
    const info = screen.getByRole("button", { name: "About Rename…" })
    const text = screen.getByTestId("tl-take-menu-rename-reason")
    info.focus()
    await userEvent.keyboard("{Enter}")
    expect(text).toHaveAttribute("data-open", "true")
    await userEvent.keyboard(" ")
    expect(text).toHaveAttribute("data-open", "false")
    expect(screen.getByTestId("tl-take-menu-rename")).toBeInTheDocument()
    expect(actions.rename).not.toHaveBeenCalled()
  })

  it("a refused Remove my approval keeps its name, with the reason behind its (i)", async () => {
    const reason = NEED_REVIEWER("Commenters")
    const actions = menuActions({ refusals: { vote: reason }, voteState: vi.fn(() => ({ canVote: true, voted: true })) })
    render(
      <TargetAudioLane {...base} items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]} onCutTarget={vi.fn()} takeMenu={actions} />,
    )
    rightClick("tl-target-c1", 80)
    await expectReasonBehindInfo("vote", "Remove my validation", reason)
    expect(actions.vote).not.toHaveBeenCalled()
  })

  // The role's own refusals, read off the real policy and the real English
  // catalog, as the workspace computes them.
  it.each([
    ["contributor", ROLE.CONTRIBUTOR],
    ["project lead", ROLE.PROJECT_LEAD],
  ] as const)("a %s, refused nothing, sees no (i) and uses every item as before", async (_role, level) => {
    const onCutTarget = vi.fn()
    const refusals = takeMenuRefusals((key, vars) => translate(undefined, key, vars), level)
    expect(refusals).toEqual({})
    const actions = menuActions({ refusals })
    render(
      <TargetAudioLane {...base} items={[{ cell: oneTake(), kind: "take", audioId: TAKE }]} onCutTarget={onCutTarget} takeMenu={actions} />,
    )
    for (const [id, , label] of ITEMS) {
      rightClick("tl-target-c1", 80)
      const item = await screen.findByTestId(`tl-take-menu-${id}`)
      expect(isDisabled(item), id).toBe(false)
      expect(item.textContent, id).toBe(label)
      expect(item.hasAttribute("aria-describedby"), id).toBe(false)
      expect(screen.queryByTestId(`tl-take-menu-${id}-info`), id).toBeNull()
      fireEvent.click(item)
    }
    expect(onCutTarget).toHaveBeenCalledTimes(1)
    expect(actions.reRecord).toHaveBeenCalledWith("c1")
    expect(actions.rename).toHaveBeenCalledWith("c1", TAKE, "Take 1")
    expect(actions.remove).toHaveBeenCalledWith("c1", TAKE)
    expect(actions.vote).toHaveBeenCalledWith("c1", TAKE, true)
  })
})
