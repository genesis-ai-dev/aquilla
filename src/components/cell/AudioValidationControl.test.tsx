// AQU-490: the audio validation control.
//
// Its job is one sentence — "how validated is this line's recording, and what
// can I do about it?" — and almost every test here is about the multi-track
// case, because that is where audio stops behaving like text. A line's takes
// all sound at once, so the line is only as validated as its weakest track.
import { describe, it, expect, vi } from "vitest"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import {
  AudioValidationControl,
  type AudioValidationTake,
} from "./AudioValidationControl"
import { TargetValidationControl } from "./TargetValidationControl"
import { lineState, takeState } from "./audio-validation-state"
import { fmtShortCalendarDate, fmtShortCalendarDateTime } from "@/lib/format-date"
import { STALL_WATCHDOG_MS } from "@/test-utils/timeouts"
import { expectClickNote, expectDisabledNote } from "@/test-utils/tooltip"

const take = (over: Partial<AudioValidationTake> & { audioId: string }): AudioValidationTake => ({
  label: null,
  slot: "recording",
  validatorCount: 0,
  validators: [],
  isGenerated: false,
  canValidate: true,
  canWithdraw: true,
  ...over,
})

function draw(
  takes: AudioValidationTake[],
  over: Partial<React.ComponentProps<typeof AudioValidationControl>> = {},
) {
  const onValidationChange = vi.fn().mockResolvedValue(undefined)
  const view = render(
    <I18nProvider>
      <AudioValidationControl
        cellRef="GEN 1:1"
        takes={takes}
        currentUsername="ana"
        validationRequirement={1}
        canValidate
        onValidationChange={onValidationChange}
        {...over}
      />
    </I18nProvider>,
  )
  return { onValidationChange, rerender: view.rerender }
}

const button = () => screen.queryByTestId("audio-validation-button")
const listInfo = () => screen.getByRole("button", { name: "About Audio validated by" })
const fraction = () => screen.queryByTestId("audio-validation-fraction")

// ── The arithmetic, on its own ────────────────────────────────────────────

describe("takeState / lineState", () => {
  it("reads one take the way the text control reads a cell", () => {
    expect(takeState(take({ audioId: "a" }), "ana", 1)).toBe("none")
    expect(takeState(take({ audioId: "a", validatorCount: 1, validators: ["bo"] }), "ana", 2)).toBe("others")
    expect(takeState(take({ audioId: "a", validatorCount: 1, validators: ["ana"] }), "ana", 2)).toBe("self")
    expect(takeState(take({ audioId: "a", validatorCount: 2, validators: ["ana", "bo"] }), "ana", 2)).toBe("full")
  })

  // THE RULE. Not the maximum — a line whose second track nobody has heard is
  // not a validated line, however thoroughly the first was signed off.
  it("takes the WEAKEST track, not the strongest", () => {
    const strong = take({ audioId: "a", validatorCount: 5, validators: ["ana", "bo"] })
    const weak = take({ audioId: "b", slot: "track-2", validatorCount: 0, validators: [] })
    expect(lineState([strong, weak], "ana", 1)).toBe("none")
    expect(lineState([strong], "ana", 1)).toBe("full")
  })

  it("calls a line with no takes empty, which is not the same as unvalidated", () => {
    expect(lineState([], "ana", 1)).toBe("empty")
  })

  // A blank viewer — signed out, or not yet resolved — must not match the
  // empty string a legacy validator row could carry.
  it("never treats a blank username as a validator", () => {
    expect(takeState(take({ audioId: "a", validatorCount: 1, validators: [""] }), "", 2)).toBe("others")
  })
})

// ── What the line draws ───────────────────────────────────────────────────

describe("the readout", () => {
  // Sam, 2026-09-23: a line with nothing recorded draws a FADED mark that
  // casts no vote, so the gutter column is full on every row. (Replaces the
  // empty slot of 2026-09-21.) AQU-2260 (Oct 29): why it is faded opens on a
  // click, never a hover. AQU-2401: the mark is a circle, not a microphone.
  it("draws a faded circle on a line with no recording, which says why on a click", async () => {
    const { onValidationChange } = draw([])
    expect(button()).toBeNull()
    const faded = screen.getByTestId("audio-validation-unavailable")
    expect(faded.tagName).toBe("SPAN")
    expect(faded).toHaveAccessibleName(/no audio to validate/i)
    expect(faded.className).toContain("opacity-40")
    // AQU-2401: a circle, and specifically NOT a microphone — the header's
    // mic (AQU-2139) is what names the column, once.
    expect(faded.querySelector("svg.lucide-circle")).not.toBeNull()
    expect(faded.querySelector("svg.lucide-mic")).toBeNull()
    await expectClickNote(faded, "No audio to validate")
    expect(onValidationChange).not.toHaveBeenCalled()
  })

  it("draws nothing inline for a line with no recording", () => {
    draw([], { variant: "inline" })
    expect(button()).toBeNull()
    expect(screen.queryByTestId("audio-validation-gutter")).toBeNull()
  })

  // Sam, 2026-10-01 (the 3G pass): while the line's recordings are still
  // being read, an empty set is not "no audio". The slot pulses in the app's
  // skeleton style instead — not a button, and saying what it waits for.
  it("holds a placeholder, not the faded circle, while the recordings are being read", () => {
    draw([], { checking: true })
    expect(button()).toBeNull()
    expect(screen.queryByTestId("audio-validation-unavailable")).toBeNull()
    const placeholder = screen.getByTestId("audio-validation-checking")
    expect(placeholder.tagName).toBe("SPAN")
    expect(placeholder).toHaveAccessibleName(/checking for audio/i)
    expect(placeholder.querySelector("[data-slot=skeleton]")).not.toBeNull()
  })

  it("says what the placeholder waits for on a click, never a hover (AQU-2260)", async () => {
    draw([], { checking: true })
    await expectClickNote(screen.getByTestId("audio-validation-checking"), "Checking for audio")
  })

  it("holds the placeholder even over takes it already knows, so no count changes under it", () => {
    draw([take({ audioId: "a" })], { checking: true })
    expect(button()).toBeNull()
    expect(screen.getByTestId("audio-validation-checking")).toBeInTheDocument()
  })

  it("ignores it inline, where it only ever stands beside a take", () => {
    draw([take({ audioId: "a" })], { checking: true, variant: "inline" })
    expect(button()).not.toBeNull()
    expect(screen.queryByTestId("audio-validation-checking")).toBeNull()
  })

  // Sam, 2026-09-21: on a second account, a line somebody else had already
  // validated looked exactly like one nobody had touched. The text control
  // fills its circle for that state; this one only stepped the grey, which is
  // invisible at 14px. It filled the mic's CAPSULE for a while (the stand is
  // an open path that fills as a blob) — AQU-2401 made the glyph a circle, so
  // it is now the text control's own whole-glyph fill.
  it("fills the circle when someone else has validated but I have not", () => {
    draw([take({ audioId: "a", validatorCount: 1, validators: ["bo"] })], { validationRequirement: 2 })
    const icon = button()!.querySelector("svg")!
    expect(icon.getAttribute("class")).toContain("lucide-circle")
    expect(icon.getAttribute("fill")).toBe("currentColor")
    // The capsule-only workaround is gone with the microphone it was for.
    expect(icon.getAttribute("class")).not.toContain("[&_rect]:fill-current")
  })

  it("leaves the circle hollow when nobody has validated", () => {
    draw([take({ audioId: "a" })], { validationRequirement: 2 })
    const icon = button()!.querySelector("svg")!
    expect(icon.getAttribute("class")).toContain("lucide-circle")
    expect(icon.getAttribute("fill")).not.toBe("currentColor")
  })

  // Once the viewer has voted the icon is a CHECK, not a circle, so the fill
  // would have nothing to act on — and must not be asked to.
  it("does not fill once I have validated", () => {
    draw([take({ audioId: "a", validatorCount: 1, validators: ["ana"] })], { validationRequirement: 2 })
    const icon = button()!.querySelector("svg")!
    expect(icon.getAttribute("class")).toContain("lucide-check")
    expect(icon.getAttribute("fill")).not.toBe("currentColor")
  })

  // AQU-2401, the whole point of the change: the two checks beside each other
  // now draw the SAME glyph for the same state, so a reviewer reads one shape
  // vocabulary down the gutter. The microphone that used to be here repeated
  // on every row what the header's mic (AQU-2139) says once.
  it.each([
    ["none", [] as string[], 2, "lucide-circle"],
    ["others", ["bo"], 2, "lucide-circle"],
    ["self", ["ana"], 2, "lucide-check"],
    ["full", ["ana"], 1, "lucide-check-check"],
  ])("draws the text control's own glyph for %s, and never a microphone", (_state, validators, requirement, expected) => {
    draw(
      [take({ audioId: "a", validatorCount: validators.length, validators })],
      { validationRequirement: requirement },
    )
    const icon = button()!.querySelector("svg")!
    expect(icon.getAttribute("class")).toContain(expected)
    expect(button()!.querySelector("svg.lucide-mic")).toBeNull()
  })

  // Every surface that draws the audio vote shares this component, so the
  // inline one (the Recording tab's take block, the timeline's takes strip)
  // must show the same circle — a vote looks the same wherever it is shown.
  it("draws the same circle inline, in the take block and the takes strip", () => {
    draw([take({ audioId: "a" })], { validationRequirement: 2, variant: "inline" })
    const icon = button()!.querySelector("svg")!
    expect(icon.getAttribute("class")).toContain("lucide-circle")
    expect(button()!.querySelector("svg.lucide-mic")).toBeNull()
  })

  it("shows no fraction on an ordinary one-take line", () => {
    draw([take({ audioId: "a", validatorCount: 1, validators: ["ana"] })])
    expect(button()).not.toBeNull()
    expect(fraction()).toBeNull()
  })

  // Sam, 2026-09-22: THE FRACTION IS YOUR PROGRESS ACROSS THE TRACKS. It used
  // to count takes that had reached the threshold, so at a threshold of two it
  // sat at "0/2" beside a single check on a line you had fully signed off. It
  // counts the takes carrying YOUR vote now, and shows only while a track
  // still needs you.
  it("counts the takes I have signed off while another still needs me", () => {
    draw([
      take({ audioId: "a", validatorCount: 1, validators: ["ana"] }),
      take({ audioId: "b", slot: "track-2" }),
    ])
    expect(fraction()).toHaveTextContent("1/2")
  })

  // The reported case: threshold two, both tracks carrying my vote, neither
  // finished. The icon (a single check) already says "yours, waiting on
  // others"; a "0/2" beside it read as if nothing had happened.
  it("drops the fraction once I have done every track, even below the threshold", () => {
    draw([
      take({ audioId: "a", validatorCount: 1, validators: ["ana"] }),
      take({ audioId: "b", slot: "track-2", validatorCount: 1, validators: ["ana"] }),
    ], { validationRequirement: 2 })
    expect(fraction()).toBeNull()
  })

  it("drops the fraction once every track is validated", () => {
    draw([
      take({ audioId: "a", validatorCount: 1, validators: ["ana"] }),
      take({ audioId: "b", slot: "track-2", validatorCount: 1, validators: ["ana"] }),
    ])
    expect(fraction()).toBeNull()
  })

  // Somebody else has done one track and nobody the other: I have done
  // neither, and the number says so honestly.
  it("reads 0/2 when the votes on the line are all somebody else's", () => {
    draw([
      take({ audioId: "a", validatorCount: 1, validators: ["bo"] }),
      take({ audioId: "b", slot: "track-2" }),
    ], { validationRequirement: 2 })
    expect(fraction()).toHaveTextContent("0/2")
  })

  // Found in the browser at a threshold of two: the button announced
  // "Audio validated" on a line whose icon was still a single check. The
  // label and the picture have to agree.
  it("says how many more are needed when the viewer has validated but the line has not", () => {
    draw([take({ audioId: "a", validatorCount: 1, validators: ["ana"] })], { validationRequirement: 3 })
    expect(button()).toHaveAccessibleName(/you have validated.*GEN 1:1.*2 more validators needed/i)
  })

  it("says plainly validated once the threshold is met", () => {
    draw([take({ audioId: "a", validatorCount: 2, validators: ["ana", "bo"] })], { validationRequirement: 2 })
    expect(button()).toHaveAccessibleName(/^Audio validated/i)
  })

  it("names its state for a screen reader, with the line's reference", () => {
    draw([
      take({ audioId: "a", validatorCount: 1, validators: ["ana"] }),
      take({ audioId: "b", slot: "track-2" }),
    ])
    expect(button()).toHaveAccessibleName(/you have validated 1 of 2 takes.*GEN 1:1/i)
  })
})

// ── Voting ────────────────────────────────────────────────────────────────

describe("casting a vote", () => {
  it("validates the take on a plain one-take line", async () => {
    const { onValidationChange } = draw([take({ audioId: "a" })])
    await userEvent.click(button()!)
    expect(onValidationChange).toHaveBeenCalledExactlyOnceWith("a", true)
  })

  // One gesture for the line, because every take on it belongs to this line
  // alone. (A DUBBING row, where heard lines are shared between cells, does
  // not get this — that surface passes canValidate false and sends the user
  // to the Recording tab instead.)
  it("gives every track still missing my vote, in one click", async () => {
    const { onValidationChange } = draw([
      take({ audioId: "a", validatorCount: 1, validators: ["ana"] }),
      take({ audioId: "b", slot: "track-2" }),
      take({ audioId: "c", slot: "track-3" }),
    ])
    await userEvent.click(button()!)
    expect(onValidationChange).toHaveBeenCalledTimes(2)
    expect(onValidationChange).toHaveBeenCalledWith("b", true)
    expect(onValidationChange).toHaveBeenCalledWith("c", true)
    expect(onValidationChange).not.toHaveBeenCalledWith("a", true)
  })

  // Slice 3A (decision 7): a cut take's pieces are approved one by one, each
  // where it can be heard. The line's control used to approve every piece in
  // one click and call them "takes" — the whole-take approve decision 7 took
  // out. A press now opens the pieces, each with its own button.
  it("opens the pieces of a cut take instead of approving them all at once", async () => {
    const { onValidationChange } = draw([
      take({ audioId: "p1", pieceOf: "t2", label: "Take 2 · 1", validatorCount: 1, validators: ["ana"] }),
      take({ audioId: "p2", pieceOf: "t2", label: "Take 2 · 2" }),
      take({ audioId: "p3", pieceOf: "t2", label: "Take 2 · 3" }),
    ])
    expect(button()).toHaveAccessibleName(/validated 1 of 3 pieces/i)
    expect(button()).not.toHaveAccessibleName(/takes/i)
    await userEvent.click(button()!)
    expect(onValidationChange).not.toHaveBeenCalled()
    const list = await screen.findByRole("dialog")
    const perPiece = within(list).getAllByRole("button", { name: "Validate this piece" })
    expect(perPiece).toHaveLength(2)
    await userEvent.click(perPiece[0])
    expect(onValidationChange).toHaveBeenCalledExactlyOnceWith("p2", true)
  })

  // Slice 3A evidence (Oct 27): with one piece left the label fell back to
  // "You have validated 2 of 3 takes", and in the list every piece's row read
  // "“I'm scared.” · Target aud…" with its own name cut off, and "Nobody has
  // validated this take". jsdom has no layout, so the row's title is pinned to
  // wrap rather than truncate.
  it("calls a cut take's pieces pieces, and names each one whole in the list", async () => {
    const { onValidationChange } = draw([
      take({ audioId: "p1", pieceOf: "t2", label: "“I'm scared.” · Target audio · Take 2 · 1", validatorCount: 1, validators: ["ana"] }),
      take({ audioId: "p2", pieceOf: "t2", label: "“I'm scared.” · Target audio · Take 2 · 2", validatorCount: 1, validators: ["ana"] }),
      take({ audioId: "p3", pieceOf: "t2", label: "“I'm scared.” · Target audio · Take 2 · 3", validatorCount: 1, validators: ["bo"] }),
    ], { validationRequirement: 2 })
    expect(button()).toHaveAccessibleName(/validated 2 of 3 pieces/i)
    expect(button()).not.toHaveAccessibleName(/takes/i)
    // One piece left to give, so a press on the check votes on it; the list
    // is on the (i) under it (AQU-2260, third pass), never a hover.
    await userEvent.hover(button()!)
    expect(screen.queryByRole("dialog")).toBeNull()
    await userEvent.click(listInfo())
    const list = await screen.findByRole("dialog")
    const labels = within(list).getAllByTestId("audio-validation-take-label")
    expect(labels.map((l) => l.textContent)).toEqual([
      "“I'm scared.” · Target audio · Take 2 · 1",
      "“I'm scared.” · Target audio · Take 2 · 2",
      "“I'm scared.” · Target audio · Take 2 · 3",
    ])
    for (const l of labels) {
      expect(l.className).not.toMatch(/\btruncate\b/)
      expect(l.className).toMatch(/\bbreak-words\b/)
    }
    await userEvent.click(listInfo())
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await userEvent.click(button()!)
    expect(onValidationChange).toHaveBeenCalledExactlyOnceWith("p3", true)
  })

  it("says nobody has validated this piece, not this take", async () => {
    draw([
      take({ audioId: "p1", pieceOf: "t2", label: "Take 2 · 1", validatorCount: 1, validators: ["bo"] }),
      take({ audioId: "p2", pieceOf: "t2", label: "Take 2 · 2" }),
    ])
    // Two pieces still lack ana's vote, so a press on the check opens the list
    // of pieces (slice 3A); nothing opens on hover (AQU-2260).
    await userEvent.hover(button()!)
    expect(screen.queryByRole("dialog")).toBeNull()
    await userEvent.click(button()!)
    expect(await screen.findByText("Nobody has validated this piece")).toBeInTheDocument()
    expect(screen.queryByText(/nobody has validated this take/i)).not.toBeInTheDocument()
  })

  it("still votes in one press on a surface showing a single piece", async () => {
    const { onValidationChange } = draw([take({ audioId: "p2", pieceOf: "t2", label: "Take 2 · 2" })])
    await userEvent.click(button()!)
    expect(onValidationChange).toHaveBeenCalledExactlyOnceWith("p2", true)
  })

  it("skips a take the viewer may not vote on", async () => {
    const { onValidationChange } = draw([
      take({ audioId: "a" }),
      take({ audioId: "b", slot: "track-2", canValidate: false, blockedReason: "You recorded this" }),
    ])
    await userEvent.click(button()!)
    expect(onValidationChange).toHaveBeenCalledExactlyOnceWith("a", true)
  })

  // The optimistic vote shows immediately and is NOT rolled back while the
  // server is still catching up — the whole point of carrying the
  // authoritative value from the moment we asked.
  it("shows my vote before the server has confirmed it", async () => {
    draw([take({ audioId: "a" })])
    await userEvent.click(button()!)
    expect(button()).toHaveAccessibleName(/Audio validated/i)
  })

  it("rolls the vote back when the write is refused", async () => {
    const onValidationChange = vi.fn().mockResolvedValue(false)
    render(
      <I18nProvider>
        <AudioValidationControl
          cellRef="GEN 1:1"
          takes={[take({ audioId: "a" })]}
          currentUsername="ana"
          validationRequirement={1}
          canValidate
          onValidationChange={onValidationChange}
        />
      </I18nProvider>,
    )
    await userEvent.click(button()!)
    expect(button()).toHaveAccessibleName(/not validated/i)
  })
})

// ── The popover ───────────────────────────────────────────────────────────

describe("the validator list", () => {
  it("lists each track with its own validators once there is nothing left to give", async () => {
    draw([
      take({ audioId: "a", label: "Take 2", validatorCount: 1, validators: ["ana"] }),
      take({ audioId: "b", slot: "track-2", label: "Narration", validatorCount: 1, validators: ["bo"] }),
    ], { currentUsername: "ana", validationRequirement: 1 })
    // ana has validated 'a'; 'b' already meets the threshold via bo, but ana
    // has not voted on it, so a click on the check would still give it — the
    // list is on the (i) under it (AQU-2260, Oct 29, third pass).
    await userEvent.hover(button()!)
    expect(screen.queryByRole("dialog")).toBeNull()
    await userEvent.click(listInfo())
    const list = await screen.findByRole("dialog")
    expect(within(list).getByText("Take 2")).toBeInTheDocument()
    expect(within(list).getByText("Narration")).toBeInTheDocument()
    expect(within(list).getByText(/bo/)).toBeInTheDocument()
  })

  it("lets me withdraw my own vote from the list", async () => {
    const { onValidationChange } = draw([
      take({ audioId: "a", validatorCount: 1, validators: ["ana"] }),
    ])
    await userEvent.click(button()!)
    // Scoped to the popover: AppTooltip mirrors the control's own label into a
    // portal, so an unscoped query matches two buttons.
    const list = await screen.findByRole("dialog")
    await userEvent.click(within(list).getByRole("button", { name: /remove your validation/i }))
    expect(onValidationChange).toHaveBeenCalledExactlyOnceWith("a", false)
  })

  // The text control's PR 1 area 5 step 6 bug, here too (2026-10-03): the
  // trash button closed a click-opened list behind Base UI's back, and Base
  // UI ignores hover while it thinks a click opened the list, so the check
  // never opened the list on hover again.
  it("opens again from its (i) after Remove your validation closed a click-opened list", async () => {
    const { onValidationChange, rerender } = draw([
      take({ audioId: "a", validatorCount: 2, validators: ["ana", "bo"] }),
    ], { validationRequirement: 2 })
    await userEvent.click(button()!)
    const list = await screen.findByRole("dialog")
    await userEvent.click(within(list).getByRole("button", { name: /remove your validation/i }))
    expect(onValidationChange).toHaveBeenCalledExactlyOnceWith("a", false)
    rerender(
      <I18nProvider>
        <AudioValidationControl
          cellRef="GEN 1:1"
          takes={[take({ audioId: "a", validatorCount: 1, validators: ["bo"] })]}
          currentUsername="ana"
          validationRequirement={2}
          canValidate
          onValidationChange={onValidationChange}
        />
      </I18nProvider>,
    )
    await vi.waitFor(() => expect(screen.queryByText("Audio validated by")).toBeNull(), { timeout: STALL_WATCHDOG_MS })
    await userEvent.click(listInfo())
    expect(await screen.findByText("Audio validated by")).toBeInTheDocument()
    expect(screen.getByText("bo")).toBeInTheDocument()
  })

  it("says plainly when nobody has validated one of several takes", async () => {
    draw([
      take({ audioId: "a", validatorCount: 1, validators: ["bo"] }),
      take({ audioId: "b", slot: "track-2" }),
    ])
    await userEvent.click(listInfo())
    expect(await screen.findByText(/nobody has validated this take/i)).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// One hover rule for text and audio (Sam, 2026-09-23)
// ---------------------------------------------------------------------------

describe("the hover matches the text control", () => {
  // Nobody has voted: a TOOLTIP saying what a click does, and no list. This
  // opened an empty popover, which also swallowed the tooltip.
  it("an untouched line shows the click-to-validate tooltip, not a list", async () => {
    draw([take({ audioId: "a" })])
    await userEvent.hover(button()!)
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/audio not validated — click to validate/i)
    expect(screen.queryByText(/validated by/i)).toBeNull()
  })

  // The why-not was unreachable before: the popover always won.
  // AQU-2260 (Oct 29): on a click, in a note anchored to it — never a hover.
  it("an untouched line I recorded says why I cannot validate it", async () => {
    const { onValidationChange } = draw([take({ audioId: "a", canValidate: false, blockedReason: "You recorded this" })])
    await expectDisabledNote(button()!, "You recorded this")
    expect(onValidationChange).not.toHaveBeenCalled()
  })

  // AQU-2260 (Oct 29, third pass): the list never opens on hover. Where a
  // click on the check would vote, the (i) under it opens the list.
  it("once somebody has voted, the (i) opens the Audio validated by list, and hover shows nothing", async () => {
    const { onValidationChange } = draw([take({ audioId: "a", validatorCount: 1, validators: ["bo"] })], { validationRequirement: 2 })
    await userEvent.hover(button()!)
    await new Promise((r) => setTimeout(r, 500))
    expect(screen.queryByText("Audio validated by")).toBeNull()
    await userEvent.click(listInfo())
    expect(onValidationChange).not.toHaveBeenCalled()
    expect(await screen.findByText("Audio validated by")).toBeInTheDocument()
    expect(screen.getByText("bo")).toBeInTheDocument()
    expect(screen.queryByTestId("audio-validation-blocked-note")).toBeNull()
  })

  it("closes the list from a second click on its (i)", async () => {
    draw([take({ audioId: "a", validatorCount: 1, validators: ["bo"] })], { validationRequirement: 2 })
    await userEvent.click(listInfo())
    expect(await screen.findByText("Audio validated by")).toBeInTheDocument()
    await userEvent.click(listInfo())
    await waitFor(() => expect(screen.queryByText("Audio validated by")).toBeNull())
  })

  // …and a reason I cannot join them rides at the foot of that list rather
  // than vanishing because somebody voted first.
  it("puts the why-not at the foot of the list", async () => {
    draw([take({
      audioId: "a", validatorCount: 1, validators: ["bo"],
      canValidate: false, blockedReason: "You recorded this",
    })], { validationRequirement: 2 })
    // A click cannot vote here, so the check itself opens the list.
    await userEvent.click(button()!)
    expect(await screen.findByTestId("audio-validation-blocked-note")).toHaveTextContent("You recorded this")
  })

  // Every line draws once BEFORE its audio loads (the faded mic), then again
  // with its take. React reused the faded mic's tooltip for the real button,
  // and Base UI's hover listeners stayed on the discarded span — so in the
  // app the tooltip never opened on hover at all.
  it("the tooltip still opens once the take arrives after the first draw", async () => {
    const view = draw([])
    view.rerender(
      <I18nProvider>
        <AudioValidationControl
          cellRef="GEN 1:1" takes={[take({ audioId: "a" })]} currentUsername="ana"
          validationRequirement={1} canValidate onValidationChange={vi.fn()}
        />
      </I18nProvider>,
    )
    await userEvent.hover(button()!)
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/audio not validated — click to validate/i)
  })

  // Found hovering as alice: a line two others finished told her to "remove
  // your validation" — she had none.
  it("a line others finished never offers to remove a vote I do not have", () => {
    draw([take({ audioId: "a", validatorCount: 2, validators: ["bo", "cy"] })], { validationRequirement: 2 })
    expect(button()!.getAttribute("aria-label")).toMatch(/validated by others.*add your validation/i)
    expect(button()!.getAttribute("aria-label")).not.toMatch(/remove/i)
  })

  it("a line others finished that I may not join just says validated", () => {
    draw([take({
      audioId: "a", validatorCount: 2, validators: ["bo", "cy"],
      canValidate: false, blockedReason: "You recorded this",
    })], { validationRequirement: 2 })
    expect(button()!.getAttribute("aria-label")).toMatch(/^audio validated — /i)
    expect(button()!.getAttribute("aria-label")).not.toMatch(/click/i)
  })
})

// ---------------------------------------------------------------------------
// What an adversarial review found (2026-09-22)
// ---------------------------------------------------------------------------

describe("the picture and the words agree in every state", () => {
  // The icon answers "how validated is this LINE"; the label used to answer
  // "what have I done", a different question. So a line two other people had
  // finished drew a green double check and announced "not validated".
  it("a line others have fully validated reads as validated, not as untouched", () => {
    draw([take({ audioId: "a", validatorCount: 2, validators: ["bo", "cy"] })], { validationRequirement: 2 })
    expect(button()).toHaveAccessibleName(/^Audio validated/i)
  })

  it("a line one other person has validated says so, rather than nothing", () => {
    draw([take({ audioId: "a", validatorCount: 1, validators: ["bo"] })], { validationRequirement: 2 })
    expect(button()).toHaveAccessibleName(/someone else has validated/i)
  })

  // I have given every vote I am allowed to give; one take is blocked for me.
  // The old label fell through to "not validated — click to validate" and
  // pointed a screen reader at a button with nothing left to do.
  it("states the line is unvalidated but does not invite a click it cannot honour", () => {
    draw([
      take({ audioId: "a", validatorCount: 1, validators: ["ana"] }),
      take({ audioId: "b", slot: "track-2", canValidate: false, blockedReason: "You recorded this" }),
    ], { validationRequirement: 2 })
    // The line IS unvalidated — that much is true and worth saying. What must
    // not appear is "Click to validate" over a button with nothing to give.
    expect(button()).toHaveAccessibleName(/not validated/i)
    expect(button()).not.toHaveAccessibleName(/click to validate/i)
  })
})

describe("the optimistic vote retires when the server answers", () => {
  // THE BUG: the guess was never deleted, only ignored while the server
  // disagreed. Validate here, withdraw somewhere else, and the moment the
  // server came back to where it started the guess re-armed and painted the
  // vote back on — permanently, until the row recycled.
  it("does not resurrect a vote that was withdrawn from another surface", async () => {
    const onValidationChange = vi.fn().mockResolvedValue(undefined)
    const takes = [take({ audioId: "a" })]
    const { rerender } = render(
      <I18nProvider>
        <AudioValidationControl cellRef="GEN 1:1" takes={takes} currentUsername="ana"
          validationRequirement={1} canValidate onValidationChange={onValidationChange} />
      </I18nProvider>,
    )
    await userEvent.click(button()!)
    expect(button()).toHaveAccessibleName(/Audio validated/i)

    const withMine = [take({ audioId: "a", validatorCount: 1, validators: ["ana"] })]
    const draw2 = (list: AudioValidationTake[]) => rerender(
      <I18nProvider>
        <AudioValidationControl cellRef="GEN 1:1" takes={list} currentUsername="ana"
          validationRequirement={1} canValidate onValidationChange={onValidationChange} />
      </I18nProvider>,
    )
    // the server confirms my vote…
    draw2(withMine)
    expect(button()).toHaveAccessibleName(/Audio validated/i)
    // …then somewhere else I withdraw it, and the server says so.
    draw2([take({ audioId: "a" })])
    expect(button()).toHaveAccessibleName(/not validated/i)
  })
})

// ---------------------------------------------------------------------------
// Read-only in lists of takes (Sam, 2026-09-29): a vote is cast only on the
// take that plays, from the line's audio check, because that is the take you
// can hear. Every other list shows the votes and takes none.
// ---------------------------------------------------------------------------

describe("read-only", () => {
  it("draws the same state, and a press casts nothing", async () => {
    const { onValidationChange } = draw([take({ audioId: "a" })], { readOnly: true })
    expect(button()).toHaveAccessibleName("Audio not validated — GEN 1:1.")
    await userEvent.click(button()!)
    expect(onValidationChange).not.toHaveBeenCalled()
  })

  it("says why there is nothing to vote on a take nobody has validated, on a click", async () => {
    draw([take({ audioId: "a" })], { readOnly: true })
    await expectDisabledNote(
      button()!,
      "Nobody has validated this take. Only the take that plays for the line can be validated.",
    )
  })

  it("lists who validated, with no way to withdraw, and says why at the foot", async () => {
    const { onValidationChange } = draw(
      [take({ audioId: "a", validatorCount: 2, validators: ["ana", "bo"] })],
      { readOnly: true, validationRequirement: 2 },
    )
    expect(button()).toHaveAccessibleName("Audio validated — GEN 1:1.")
    expect(button()).not.toHaveAttribute("aria-pressed")
    // Read-only: a click cannot vote, so it opens the list (AQU-2260).
    await userEvent.click(button()!)
    const list = await screen.findByRole("dialog")
    expect(within(list).getByText("bo")).toBeInTheDocument()
    expect(within(list).queryByRole("button", { name: /remove your validation/i })).toBeNull()
    expect(within(list).getByTestId("audio-validation-blocked-note"))
      .toHaveTextContent("Only the take that plays for the line can be validated")
    await userEvent.click(button()!)
    expect(onValidationChange).not.toHaveBeenCalled()
  })

  it("never offers to validate a take from the list", async () => {
    draw([
      take({ audioId: "a", validatorCount: 1, validators: ["bo"] }),
      take({ audioId: "b", slot: "track-2", validatorCount: 1, validators: ["bo"] }),
    ], { readOnly: true, validationRequirement: 2 })
    await userEvent.click(button()!)
    const list = await screen.findByRole("dialog")
    expect(within(list).queryByRole("button", { name: /validate this take/i })).toBeNull()
  })
})

// Sam, 2026-09-30: a line split across heard lines, one recorded and one not.
// The unrecorded part is in the set but is not a take.
describe("AudioValidationControl — a part of the line not yet recorded", () => {
  const missing = take({
    audioId: "unrecorded:cue-b",
    label: "“and some milk too.”",
    canValidate: false,
    blockedReason: "Part of this line is not recorded yet",
    unrecorded: true,
  })

  it("never reads fully validated while a part is silent", () => {
    draw([take({ audioId: "a", validatorCount: 1, validators: ["ana"] }), missing])
    // Validated by me at a threshold of one would be the double check; with a
    // part missing it is the single one, and the label says why.
    expect(button()).toHaveAttribute("aria-label", "Part of this line is not recorded yet — GEN 1:1.")
    expect(fraction()).toBeNull()
  })

  it("votes on the recorded part only, and counts only it", async () => {
    const user = userEvent.setup()
    const { onValidationChange } = draw([
      take({ audioId: "a" }),
      take({ audioId: "b" }),
      missing,
    ])
    expect(fraction()).toHaveTextContent("0/2")
    await user.click(button()!)
    expect(onValidationChange.mock.calls.map((c) => c[0]).sort()).toEqual(["a", "b"])
  })

  it("names the missing part in the list", async () => {
    const user = userEvent.setup()
    draw([take({ audioId: "a", validatorCount: 1, validators: ["bo"], label: "“Bring back some bread,”" }), missing])
    // A click on the check would vote on the recorded part, so the list is on its (i).
    await user.click(listInfo())
    const list = await screen.findByText("“and some milk too.”")
    expect(within(list.closest("li")!).getByTestId("audio-validation-unrecorded")).toHaveTextContent("Not recorded yet")
  })
})

// ---------------------------------------------------------------------------
// AQU-2296: the date under each name, and the spacing the two lists share.
//
// "Text validated by" and "Audio validated by" open from checks that sit side
// by side on the same line, and a reader opens one straight after the other.
// They were built as twins but drifted: each audio name sat inside TWO padded
// rows (one for the take, one for the name) where text had one, so the audio
// list started lower and its names were indented a step further.
// ---------------------------------------------------------------------------

const validatorRow = (list: HTMLElement, name: string) =>
  within(list).getByText(new RegExp(`^${name}`)).closest("li")!

/** The classes that decide where a row sits — what the two lists must share. */
const boxClasses = (el: Element) =>
  [...el.classList].filter((c) => /^-?(p|m)[xytrbles]?-/.test(c)).sort().join(" ")

describe("the date under each validator", () => {
  it("dates each name from that person's vote on THAT take, and leaves an unknown one bare", async () => {
    const boVoted = Date.now() - 3 * 24 * 60 * 60 * 1000
    draw([
      take({
        audioId: "a",
        validatorCount: 2,
        validators: ["bo", "cy"],
        validatorDecidedTs: { bo: boVoted },
      }),
    ], { validationRequirement: 2, readOnly: true })
    await userEvent.click(button()!)
    const list = await screen.findByRole("dialog")

    // The day and the clock time, not the day alone (Matthew, 2026-10-30).
    expect(validatorRow(list, "bo")).toHaveTextContent(fmtShortCalendarDateTime(boVoted, undefined, "en"))
    // No stamp for cy: the name alone, never a blank line or "Invalid Date".
    expect(validatorRow(list, "cy").textContent).toBe("cy")
  })

  it("keeps each take's own dates when a line has several", async () => {
    const onFirst = Date.now() - 10 * 24 * 60 * 60 * 1000
    const onSecond = Date.now() - 2 * 24 * 60 * 60 * 1000
    draw([
      take({ audioId: "a", label: "Take 1", validatorCount: 1, validators: ["bo"], validatorDecidedTs: { bo: onFirst } }),
      take({ audioId: "b", slot: "track-2", label: "Take 2", validatorCount: 1, validators: ["bo"], validatorDecidedTs: { bo: onSecond } }),
    ], { validationRequirement: 1, readOnly: true })
    await userEvent.click(button()!)
    const list = await screen.findByRole("dialog")

    const [first, second] = within(list).getAllByText(/^bo/).map((el) => el.closest("li")!)
    expect(first).toHaveTextContent(fmtShortCalendarDateTime(onFirst, undefined, "en"))
    expect(second).toHaveTextContent(fmtShortCalendarDateTime(onSecond, undefined, "en"))
    // The sub-headings still name their takes above their own lists.
    expect(within(list).getByText("Take 1")).toBeInTheDocument()
    expect(within(list).getByText("Take 2")).toBeInTheDocument()
  })

  it("dates my own row from the click, before the server has answered", async () => {
    draw([take({ audioId: "a" })])
    await userEvent.click(button()!)   // the press is the VOTE
    await userEvent.click(button()!)   // now it opens the list
    const list = await screen.findByRole("dialog")
    // The day only: the click and this line can straddle a minute boundary.
    expect(validatorRow(list, "ana")).toHaveTextContent(fmtShortCalendarDate(Date.now(), undefined, "en"))
  })
})

describe("the two validated-by lists are spaced alike", () => {
  it("indents and spaces a name exactly as the text list does", async () => {
    draw([take({ audioId: "a", validatorCount: 1, validators: ["bo"], validatorDecidedTs: { bo: Date.now() } })], {
      validationRequirement: 1,
      readOnly: true,
    })
    await userEvent.click(button()!)
    const audioList = await screen.findByRole("dialog")
    const audioRow = validatorRow(audioList, "bo")
    // The take wrapper the row sits in must add nothing of its own: its own
    // padding on top of the row's is what pushed the audio names down and in.
    expect(boxClasses(audioRow.parentElement!.closest("li")!)).toBe("")

    render(
      <I18nProvider>
        <TargetValidationControl
          cellRef="GEN 1:1"
          hasContent
          validationStatus="others"
          activeValidators={["bo"]}
          validatorDecidedTs={{ bo: Date.now() }}
          validationHistory={[]}
          currentUsername="ana"
          validationRequirement={1}
          canValidate
          canValidateThisCell={false}
          onValidationChange={vi.fn()}
        />
      </I18nProvider>,
    )
    await userEvent.click(screen.getByRole("button", { name: /Text validated by others/ }))
    const textList = (await screen.findAllByRole("dialog")).find((el) => el !== audioList)!

    expect(boxClasses(audioRow)).toBe(boxClasses(validatorRow(textList, "bo")))

    // The heading is the list's own first row, as the text list keeps it —
    // not a sibling above the list. The popover shell is a flex column with a
    // gap between its children, so a heading of its own opened a gap between
    // the title and the first name that the text popover does not have.
    const headingOf = (list: HTMLElement) => within(list).getByText(/validated by$/)
    expect(headingOf(audioList).tagName).toBe("LI")
    expect(headingOf(audioList).parentElement!.parentElement).toBe(audioList)
    expect(headingOf(audioList).parentElement!.contains(audioRow)).toBe(true)
    expect(headingOf(audioList).className).toBe(headingOf(textList).className)
  })
})

// AQU-2733 review: the recorder's automatic vote on their own fresh take shows
// as their approval, but it is the app's, not their verdict. A press turns it
// into their own (the vote is sent again, without the automatic mark) instead
// of doing nothing or taking it away; once it is theirs, a press opens the list
// and the trash there withdraws it, as for any vote.
describe("your automatic vote on your own fresh take", () => {
  const fresh = () => take({ audioId: "a", validatorCount: 1, validators: ["ana"], autoValidators: ["ana"] })

  it("still draws as your approval", () => {
    draw([fresh()])
    expect(button()).toHaveAccessibleName(/validated automatically/i)
    expect(button()).toHaveAttribute("aria-pressed", "false")
  })

  it("a press makes it your own approval, not a withdrawal", async () => {
    const { onValidationChange } = draw([fresh()])
    await userEvent.click(button()!)
    expect(onValidationChange).toHaveBeenCalledExactlyOnceWith("a", true)
    expect(screen.queryByRole("dialog")).toBeNull()
    // Shown as yours straight away, before the server answers; still one vote.
    expect(button()).toHaveAttribute("aria-pressed", "true")
    expect(button()).toHaveAccessibleName(/Audio validated — GEN 1:1/i)
  })

  // A hover only names the button (AQU-2260): the name says so, and so does
  // the foot of the list its (i) opens.
  it("says so in its name and at the foot of its list", async () => {
    draw([fresh()])
    expect(button()).toHaveAccessibleName("Audio validated automatically — GEN 1:1. Click to validate it yourself.")
    await userEvent.click(listInfo())
    expect(await screen.findByTestId("audio-validation-blocked-note")).toHaveTextContent(
      "Validated automatically when you recorded it — click to validate it yourself",
    )
  })

  it("once it is yours, a press opens the list and the trash withdraws it as normal", async () => {
    const { onValidationChange } = draw([take({ audioId: "a", validatorCount: 1, validators: ["ana"] })])
    await userEvent.click(button()!)
    const list = await screen.findByRole("dialog")
    await userEvent.click(within(list).getByRole("button", { name: /remove your validation/i }))
    expect(onValidationChange).toHaveBeenCalledExactlyOnceWith("a", false)
  })

  // AQU-2733 review 5: no "Validate this take" beside your automatic vote, and
  // the progress count does not count it as done. Sam, Nov 30 (question 189):
  // the bin shows beside "Validate it yourself", so removing it is one click.
  it("in the list your automatic vote reads 'Validated automatically' with Validate it yourself and the bin beside it", async () => {
    const { onValidationChange } = draw([fresh(), take({ audioId: "b", label: "Second" })])
    await userEvent.click(listInfo())
    const list = await screen.findByRole("dialog")
    expect(within(list).getByTestId("audio-validation-auto-a")).toHaveTextContent("Validated automatically")
    expect(within(list).getByRole("button", { name: /remove your validation/i })).toBeInTheDocument()
    // The only "Validate this take" left is the other take's.
    expect(within(list).getAllByRole("button", { name: "Validate this take" })).toHaveLength(1)
    await userEvent.click(within(list).getByRole("button", { name: "Validate it yourself" }))
    expect(onValidationChange).toHaveBeenCalledExactlyOnceWith("a", true)
  })

  it("the bin beside your automatic vote removes it in one click (question 189)", async () => {
    const { onValidationChange } = draw([fresh(), take({ audioId: "b", label: "Second" })])
    await userEvent.click(listInfo())
    const list = await screen.findByRole("dialog")
    await userEvent.click(within(list).getByRole("button", { name: /remove your validation/i }))
    expect(onValidationChange).toHaveBeenCalledExactlyOnceWith("a", false)
  })

  it("where you cannot validate it yourself, the one action takes the automatic vote away", async () => {
    const { onValidationChange } = draw([take({ ...fresh(), canValidate: false })])
    // Nothing to give, so a press opens the list.
    await userEvent.click(button()!)
    const list = await screen.findByRole("dialog")
    expect(within(list).queryByRole("button", { name: "Validate it yourself" })).toBeNull()
    await userEvent.click(within(list).getByRole("button", { name: /remove your validation/i }))
    expect(onValidationChange).toHaveBeenCalledExactlyOnceWith("a", false)
  })

  it("the progress count does not count your automatic vote as done", () => {
    draw([fresh(), take({ audioId: "b", validatorCount: 1, validators: ["ana"] })], { validationRequirement: 2 })
    expect(fraction()).toHaveTextContent("1/2")
  })

  // AQU-2733, Sam Nov 27 (Work Review question 115/116): everyone sees which
  // vote is the app's, not only the recorder — a lead checking a line must not
  // read the app's vote as the recorder's verdict.
  it("shows 'Validated automatically' under the recorder's name to everyone else too", async () => {
    draw([take({ audioId: "a", validatorCount: 2, validators: ["bo", "cy"], autoValidators: ["bo"] })])
    await userEvent.click(listInfo())
    const list = await screen.findByRole("dialog")
    const line = within(list).getByTestId("audio-validation-auto-a")
    expect(line).toHaveTextContent("Validated automatically")
    // Under bo's name, and only there: cy's vote is a person's.
    expect(line.closest("li")).toHaveTextContent(/^bo/)
    expect(within(list).getAllByText("Validated automatically")).toHaveLength(1)
    // Nothing to press on somebody else's vote.
    expect(within(list).queryByRole("button", { name: "Validate it yourself" })).toBeNull()
  })

  it("someone else's automatic vote does not change what a press does for you", async () => {
    const { onValidationChange } = draw([take({ audioId: "a", validatorCount: 1, validators: ["bo"], autoValidators: ["bo"] })])
    await userEvent.click(button()!)
    expect(onValidationChange).toHaveBeenCalledExactlyOnceWith("a", true)
  })
})
