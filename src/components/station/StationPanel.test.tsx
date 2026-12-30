// AQU-2327: the Station's heading, its empty state, and its Undo, Save and Approve.
import { useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { historyReady, recordStep, registerStepKinds, resetHistoryForTests, setHistoryScope, undoLast, type StepHandler } from "@/lib/history/history"
import { clearHistoryStoreForTests } from "@/lib/history/history-store"
import { __resetStationTargetForTests, getStationTarget, openInStation } from "@/lib/station/target"
import { getStationUi } from "@/lib/station/ui"
import { StationSave } from "./StationEdits"
import { StationHeader, StationPanel, approvalState, stationSaveReach, versionKinds, versionOf } from "./StationPanel"
import type { StationHost, StationTake } from "./station-host"

vi.mock("@/lib/station/load", async (orig) => ({
  // AQU-2835: every export the real loader has (its limits, its refusal), with
  // the loading itself replaced below.
  ...(await orig<typeof import("@/lib/station/load")>()),
  assertStationCanOpen: () => {},
  loadStationPcm: () => new Promise(() => {}),
  pcmKey: (u: string) => u,
}))

function makeTake(over: Partial<StationTake["att"]> = {}): StationTake {
  const att = { url: "frontier-audio://t2.webm", type: "audio", label: "Take 2", validators: [], validatorCount: 0, ...over }
  return {
    fileId: "f1",
    cell: { id: "c331", castName: "JESUS", attachments: { "t2.webm": att } } as unknown as StationTake["cell"],
    att: att as StationTake["att"],
  }
}

function makeHost(take: StationTake | null, over: Partial<StationHost> = {}): StationHost {
  return {
    project: { id: "p1" } as StationHost["project"],
    username: "ana",
    editable: true,
    getSyncToken: async () => "jwt",
    readTake: () => take,
    lineName: () => "line 331",
    trackVars: () => ({ "--tl-track-hue": "#2489eb" }),
    voteState: () => ({ canVote: true, voted: false }),
    vote: vi.fn(async () => {}),
    trim: vi.fn(async () => {}),
    approvalsNeeded: 1,
    pauseOtherPlayback: () => {},
    reportHistory: () => {},
    setLevel: vi.fn(async () => {}),
    selectedIn: () => null,
    fileName: () => null,
    insertChoices: () => [],
    placementsOf: () => (take ? [take] : []),
    removeNoise: async () => null,
    changeVoice: () => null,
    takeIsLayer: () => false,
    ...over,
  }
}

describe("the Station", () => {
  afterEach(() => __resetStationTargetForTests())

  it("with nothing open, says how to open something", () => {
    render(<StationPanel host={makeHost(null)} visible />)
    expect(screen.getByTestId("station-empty").textContent).toMatch(/Edit in the Station/)
  })

  it("names the take and its line, its character, where it is placed and that it waits", () => {
    const take = makeTake()
    render(<StationHeader host={makeHost(take)} take={take} target={{ fileId: "f1", cellId: "c331", audioId: "t2.webm" }} />)
    expect(screen.getByText("Take 2 · line 331")).toBeTruthy()
    const sub = screen.getByTestId("station-subline").textContent ?? ""
    expect(sub).toContain("JESUS")
    expect(sub).toContain("Placed on line 331")
    expect(sub).toContain("◷ Waiting")
  })

  it("Approve votes on the take, and an approved take shows no button", () => {
    const take = makeTake()
    const host = makeHost(take)
    const target = { fileId: "f1", cellId: "c331", audioId: "t2.webm" }
    const { unmount } = render(<StationHeader host={host} take={take} target={target} />)
    fireEvent.click(screen.getByTestId("station-approve"))
    expect(host.vote).toHaveBeenCalledWith("c331", "t2.webm", true)
    unmount()
    const done = makeTake({ validators: ["rita"], validatorCount: 1 })
    render(<StationHeader host={makeHost(done)} take={done} target={target} />)
    expect(screen.queryByTestId("station-approve")).toBeNull()
    expect(screen.getByTestId("station-status").textContent).toContain("Validated")
  })

  // AQU-2733 review 5: the app's automatic vote on your own fresh take is not
  // your verdict, so the Station still offers Approve, worded to approve it
  // yourself, and the status does not read "Approved".
  it("a take whose only vote by you is automatic still offers Approve, to approve it yourself", () => {
    const take = makeTake({ validators: ["ana"], validatorCount: 1, autoValidators: ["ana"] } as never)
    const host = makeHost(take, { voteState: () => ({ canVote: true, voted: false, auto: true }) })
    render(<StationHeader host={host} take={take} target={{ fileId: "f1", cellId: "c331", audioId: "t2.webm" }} />)
    expect(screen.getByTestId("station-status").textContent).not.toContain("✓")
    expect(screen.getByTestId("station-status").textContent).toContain("Validated automatically")
    expect(screen.getByTestId("station-approve").textContent).toBe("Validate it yourself")
    fireEvent.click(screen.getByTestId("station-approve"))
    expect(host.vote).toHaveBeenCalledWith("c331", "t2.webm", true)
    expect(approvalState(take.att, 1)).toEqual({ approved: false, count: 0 })
  })

  it("Undo is greyed with nothing of this recording's to undo", () => {
    const take = makeTake()
    render(<StationHeader host={makeHost(take)} take={take} target={{ fileId: "f1", cellId: "c331", audioId: "t2.webm" }} />)
    expect(screen.getByTestId("station-undo").getAttribute("aria-disabled")).toBe("true")
  })

  // AQU-2493 (review, Nov 9; Sam, Oct 30: the Station's Undo undoes only the
  // Station's last change). It lit up for, and took back, any step on the
  // same line that named no take: a translation edit, a text approval, a
  // retime, a hide.
  describe("its own Undo acts only on changes to the open recording", () => {
    const target = { fileId: "f1", cellId: "c331", audioId: "t2.webm" }
    const undone: string[] = []
    const handler = { undo: async (d: { name: string }) => (undone.push(d.name), { kind: "done" }), redo: async () => ({ kind: "done" }) } as unknown as StepHandler<never>
    const KINDS = ["text.commit", "vote.text", "row.retime", "row.hidden", "take.select", "take.gain", "take.window", "take.add", "vote.audio"]
    async function history() {
      resetHistoryForTests()
      await clearHistoryStoreForTests()
      undone.length = 0
      registerStepKinds(Object.fromEntries(KINDS.map((k) => [k, handler])))
      setHistoryScope("p1", "ana")
      await historyReady()
    }
    const step = (kind: string, data: Record<string, unknown>) => recordStep({ kind, data: { name: kind, ...data }, labelKey: "x", lane: null })
    const greyed = () => screen.getByTestId("station-undo").getAttribute("aria-disabled") === "true"
    afterEach(() => resetHistoryForTests())

    it("stays greyed after a translation edit, a text approval, a retime, a hide or a take choice on the same line", async () => {
      await history()
      step("text.commit", { cellId: "c331", side: "target", lane: "" })
      step("vote.text", { cellId: "c331", lane: "", voted: true })
      step("row.retime", { cellId: "c331" })
      step("row.hidden", { cellId: "c331", hidden: true })
      step("take.select", { cellId: "c331", slot: "recording", before: "t1.webm", after: "t2.webm" })
      const take = makeTake()
      render(<StationHeader host={makeHost(take)} take={take} target={target} />)
      expect(greyed()).toBe(true)
      fireEvent.click(screen.getByTestId("station-undo"))
      await act(async () => {})
      expect(undone).toEqual([])
    })

    it("stays greyed for a change to another take of the line", async () => {
      await history()
      step("take.gain", { cellId: "c331", audioId: "t1.webm" })
      const take = makeTake()
      render(<StationHeader host={makeHost(take)} take={take} target={target} />)
      expect(greyed()).toBe(true)
    })

    it("takes back this recording's last change, past newer changes to the line's text", async () => {
      await history()
      step("take.gain", { cellId: "c331", audioId: "t2.webm" })
      step("text.commit", { cellId: "c331", side: "target", lane: "" })
      step("row.hidden", { cellId: "c331", hidden: true })
      const take = makeTake()
      render(<StationHeader host={makeHost(take)} take={take} target={target} />)
      expect(greyed()).toBe(false)
      fireEvent.click(screen.getByTestId("station-undo"))
      await waitFor(() => expect(undone).toEqual(["take.gain"]))
    })

    // AQU-2493 (review, Nov 9), finding 12 (a call the owner can overrule): a
    // cut made on the timeline is not the Station's to undo, so its Undo went
    // past it to the Station's own earlier trim, found the take changed by the
    // cut, and dropped that trim for good without a word. Now it says so, in
    // one sentence, and leaves the trim where it is.
    it("after a cut made on the timeline, says the take was cut since and that the cut is undone first, and throws nothing away", async () => {
      await history()
      registerStepKinds({ "take.cut": handler })
      step("take.window", { cellId: "c331", audioId: "t2.webm" })
      recordStep({ kind: "take.cut", data: { name: "take.cut", cuts: [{ cellId: "c331", audioId: "t2.webm", atMs: 1500, newAudioId: "t2-2.webm" }] }, labelKey: "x", lane: null })
      const said: string[] = []
      const take = makeTake()
      render(<StationHeader host={makeHost(take)} take={take} target={target} onMessage={(m) => said.push(m)} />)
      const undo = screen.getByTestId("station-undo")
      expect(greyed()).toBe(false)
      expect(undo.getAttribute("aria-label")).toMatch(/cut on the timeline/)
      fireEvent.click(undo)
      await act(async () => {})
      expect(undone).toEqual([])
      expect(said).toHaveLength(1)
      expect(said[0]).toMatch(/cut on the timeline since/)
      expect(said[0]).toMatch(/Z/)
      // ⌘Z takes the cut back; then the Station's Undo reaches its trim.
      await act(async () => { await undoLast() })
      expect(undone).toEqual(["take.cut"])
      fireEvent.click(screen.getByTestId("station-undo"))
      await waitFor(() => expect(undone).toEqual(["take.cut", "take.window"]))
    })

    // Review of 152db3f40: Save v2, drag v2 on the timeline, the Station's Undo. Undoing the save under the move
    // lost the move without a word (⌘Z then found v2 gone). As with a cut: it says so and undoes nothing.
    it("after the saved take is moved on the timeline, says ⌘Z takes the move back first, and throws nothing away", async () => {
      await history()
      registerStepKinds({ "take.place": handler })
      step("take.add", { cellId: "c331", audioId: "t2.webm", slot: "recording" })
      step("take.place", { cellId: "c331", audioId: "t2.webm", before: null, after: 600, recordingsBefore: null, recordingsAfter: null })
      const said: string[] = []
      const take = makeTake()
      render(<StationHeader host={makeHost(take)} take={take} target={target} onMessage={(m) => said.push(m)} />)
      const undo = screen.getByTestId("station-undo")
      expect(greyed()).toBe(false)
      expect(undo.getAttribute("aria-label")).toMatch(/moved on the timeline/)
      fireEvent.click(undo)
      await act(async () => {})
      expect(undone).toEqual([])
      expect(said).toHaveLength(1)
      expect(said[0]).toMatch(/moved on the timeline since/)
      expect(said[0]).toMatch(/Z/)
      // ⌘Z takes the move back; then the Station's Undo reaches its save.
      await act(async () => { await undoLast() })
      expect(undone).toEqual(["take.place"])
      fireEvent.click(screen.getByTestId("station-undo"))
      await waitFor(() => expect(undone).toEqual(["take.place", "take.add"]))
    })

    it("counts a trim, a save and an approval of this recording as its own", async () => {
      for (const kind of ["take.window", "take.add", "vote.audio"]) {
        await history()
        step(kind, { cellId: "c331", audioId: "t2.webm" })
        const take = makeTake()
        const { unmount } = render(<StationHeader host={makeHost(take)} take={take} target={target} />)
        expect(greyed()).toBe(false)
        unmount()
      }
    })
  })

  it("an unsaved change shows as text under the name and Save sits between Undo and Approve, with no banner (Nov 2)", () => {
    const take = makeTake()
    const onSave = vi.fn()
    render(
      <StationHeader
        host={makeHost(take)}
        take={take}
        target={{ fileId: "f1", cellId: "c331", audioId: "t2.webm" }}
        unsaved
        notSaved="a part deleted, audio inserted"
        save={<StationSave places={["line 331"]} openLine="line 331" saving={false} onSave={onSave} menuOpen={false} onMenuOpen={() => {}} />}
      />,
    )
    expect(screen.getByTestId("station-not-saved").textContent).toBe("Not saved: a part deleted, audio inserted")
    expect(screen.queryByTestId("station-notice")).toBeNull()
    const order = [...screen.getByTestId("station-header").querySelectorAll("[data-testid]")].map((el) => el.getAttribute("data-testid"))
    expect(order.filter((id) => ["station-undo", "station-save", "station-approve"].includes(id ?? ""))).toEqual(["station-undo", "station-save", "station-approve"])
    // One click saves over the take (Nov 2).
    fireEvent.click(screen.getByTestId("station-save"))
    expect(onSave).toHaveBeenCalledWith({ mode: "over", scope: "all" })
  })

  it("Save's ▾ saves a new version instead; placed on two lines, on this clip only or everywhere", async () => {
    const onSave = vi.fn()
    function Harness() {
      const [open, setOpen] = useState(false)
      return <StationSave places={["line 9", "line 12"]} openLine="line 9" saving={false} onSave={onSave} menuOpen={open} onMenuOpen={setOpen} />
    }
    render(<Harness />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId("station-save-more"))
    expect((await screen.findByTestId("station-save-over")).textContent).toContain("Save over this take")
    expect(screen.getByText("Save as new version")).toBeTruthy()
    expect(screen.getByTestId("station-scope-clip").textContent).toBe("For this clip only · line 9")
    expect(screen.getByTestId("station-scope-all").textContent).toBe("Everywhere · 2 places")
    await user.click(screen.getByTestId("station-scope-all"))
    expect(onSave).toHaveBeenCalledWith({ mode: "new", scope: "all" })
  })

  it("an (i) beside the name opens how the controls work, in place, and closes it again (Nov 2)", () => {
    const take = makeTake()
    render(<StationHeader host={makeHost(take)} take={take} target={{ fileId: "f1", cellId: "c331", audioId: "t2.webm" }} controlsInfo />)
    const info = screen.getByTestId("station-info")
    const help = screen.getByTestId("station-controls-info")
    expect(help.getAttribute("data-open")).toBe("false")
    fireEvent.click(info)
    expect(help.getAttribute("data-open")).toBe("true")
    expect(help.textContent).toContain("Drag the round knob at a top corner inward")
    expect(help.textContent).toContain("Space plays")
    // Saving says what Save does now (found in the Nov 2 browser check: it
    // still said edits wait for Save as new version, and the original is
    // always kept).
    expect(help.textContent).toContain("Save saves over the take")
    expect(help.textContent).toContain("Save's ▾ saves a new version")
    expect(help.textContent).not.toContain("always kept")
    fireEvent.click(info)
    expect(help.getAttribute("data-open")).toBe("false")
  })

  it("keeps its keys from the timeline, and leaves Space to a focused button (Nov 2 shortcut review)", () => {
    const take = makeTake()
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    render(<StationPanel host={makeHost(take)} visible />)
    const onWindow = vi.fn()
    window.addEventListener("keydown", onWindow)
    try {
      // S and B are the timeline's split and blade: they stop at the Station.
      expect(fireEvent.keyDown(screen.getByTestId("station"), { key: "s", code: "KeyS" })).toBe(false)
      expect(fireEvent.keyDown(screen.getByTestId("station"), { key: "b", code: "KeyB" })).toBe(false)
      expect(onWindow).not.toHaveBeenCalled()
      // Space on a focused button is the button's.
      expect(fireEvent.keyDown(screen.getByTestId("station-undo"), { key: " ", code: "Space" })).toBe(true)
      // A Russian layout types "л" on the L key: it still loops.
      expect(fireEvent.keyDown(screen.getByTestId("station"), { key: "л", code: "KeyL" })).toBe(false)
      // AltGr+S (Polish ś) arrives as Ctrl+Alt+S: it isn't Save, and stays the page's.
      expect(fireEvent.keyDown(screen.getByTestId("station"), { key: "ś", code: "KeyS", ctrlKey: true, altKey: true })).toBe(true)
      // ⌘Enter stops at the Station: the timeline would rewind.
      expect(fireEvent.keyDown(screen.getByTestId("station"), { key: "Enter", code: "Enter", metaKey: true })).toBe(false)
    } finally {
      window.removeEventListener("keydown", onWindow)
    }
  })

  // Found in the Nov 2 browser check: Undo of a Save took the saved take away
  // and brought back the one it was made from, but the Station said "This
  // recording is no longer here."
  it("when Undo takes a saved take away, it opens the take it was made from again", () => {
    const orig = makeTake()
    const savedAtt = { url: "frontier-audio://v.wav", type: "audio", label: "Take 2", validators: [], validatorCount: 0, referenceAudioId: "t2.webm" }
    const cell = { id: "c331", castName: "JESUS", attachments: { "t2.webm": orig.att, "v.wav": savedAtt } } as unknown as StationTake["cell"]
    let savedGone = false
    let origGone = true
    const readTake = (_cellId: string, audioId: string): StationTake | null =>
      audioId === "v.wav" && !savedGone
        ? { fileId: "f1", cell, att: savedAtt as StationTake["att"] }
        : audioId === "t2.webm" && !origGone
          ? { fileId: "f1", cell, att: orig.att }
          : null
    openInStation({ fileId: "f1", cellId: "c331", audioId: "v.wav" })
    const { rerender } = render(<StationPanel host={makeHost(null, { readTake })} visible />)
    expect(screen.getByText("Take 2 · line 331")).toBeTruthy()
    // Undo: the saved take goes, and the take it was saved over comes back.
    savedGone = true
    origGone = false
    act(() => rerender(<StationPanel host={makeHost(null, { readTake })} visible />))
    expect(getStationTarget()?.audioId).toBe("t2.webm")
    expect(screen.queryByTestId("station-note")).toBeNull()
    expect(screen.getByText("Take 2 · line 331")).toBeTruthy()
  })

  it("when a take and the one it was made from are both gone, it says so", () => {
    const savedAtt = { url: "frontier-audio://v.wav", type: "audio", label: "Take 2", validators: [], validatorCount: 0, referenceAudioId: "t2.webm" }
    const cell = { id: "c331", attachments: { "v.wav": savedAtt } } as unknown as StationTake["cell"]
    let gone = false
    const readTake = (_c: string, audioId: string): StationTake | null => (audioId === "v.wav" && !gone ? { fileId: "f1", cell, att: savedAtt as StationTake["att"] } : null)
    openInStation({ fileId: "f1", cellId: "c331", audioId: "v.wav" })
    const { rerender } = render(<StationPanel host={makeHost(null, { readTake })} visible />)
    gone = true
    act(() => rerender(<StationPanel host={makeHost(null, { readTake })} visible />))
    expect(getStationTarget()?.audioId).toBe("v.wav")
    expect(screen.getByTestId("station-note").textContent).toMatch(/no longer here/)
  })

  // Found in the Nov 2 browser check: after Insert › Record now (or Stop,
  // Keep, Record again) the button pressed went away and the focus with it,
  // so Space and Esc no longer stopped the recording.
  it("keeps the focus in the Station when a button pressed in it goes away", () => {
    const take = makeTake()
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" }, { message: "Saved over Take 2 on line 331." })
    render(<StationPanel host={makeHost(take)} visible />)
    const close = within(screen.getByTestId("station-message")).getByRole("button")
    close.focus()
    fireEvent.click(close)
    expect(screen.queryByTestId("station-message")).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId("station"))
  })

  // Found in the Nov 2 browser re-check: Stop is disabled while the recording
  // finishes, which drops the focus without removing the button (React then
  // reuses it as Keep), so Enter didn't keep the new recording.
  it("takes the focus back when a control in it loses the focus to nothing, though it is still there", () => {
    const take = makeTake()
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    const { rerender } = render(<StationPanel host={makeHost(take)} visible />)
    const undo = screen.getByTestId("station-undo")
    undo.focus()
    undo.blur()
    expect(document.activeElement).toBe(document.body)
    rerender(<StationPanel host={makeHost(take)} visible />)
    expect(document.activeElement).toBe(screen.getByTestId("station"))
  })

  it("leaves the focus alone after a press outside the Station", () => {
    const take = makeTake()
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    const { rerender } = render(<StationPanel host={makeHost(take)} visible />)
    const undo = screen.getByTestId("station-undo")
    undo.focus()
    fireEvent.pointerDown(document.body)
    undo.blur()
    rerender(<StationPanel host={makeHost(take)} visible />)
    expect(document.activeElement).toBe(document.body)
  })

  // In the Station, Play, then Space twice: with the keyboard on nothing the
  // first Space is the page's (it plays the timeline, which stops the
  // Station). The Station must not take the keyboard back when it redraws,
  // or the second Space, meant to pause the timeline, starts it again.
  it("leaves the focus alone after a key pressed with the keyboard on nothing", () => {
    const take = makeTake()
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    const { rerender } = render(<StationPanel host={makeHost(take)} visible />)
    const undo = screen.getByTestId("station-undo")
    undo.focus()
    undo.blur()
    fireEvent.keyDown(document.body, { key: " ", code: "Space" })
    rerender(<StationPanel host={makeHost(take)} visible />)
    expect(document.activeElement).toBe(document.body)
  })

  // Review: the Station's own menus are drawn elsewhere on the page; a key
  // pressed in one is still the Station's, so it keeps the keyboard.
  it("takes the focus back after a key in one of its menus, drawn elsewhere on the page", () => {
    const take = makeTake()
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    const menu = document.createElement("div")
    menu.setAttribute("role", "menu")
    document.body.appendChild(menu)
    try {
      const { rerender } = render(<StationPanel host={makeHost(take)} visible />)
      const undo = screen.getByTestId("station-undo")
      undo.focus()
      fireEvent.keyDown(menu, { key: "ArrowDown" })
      undo.blur()
      rerender(<StationPanel host={makeHost(take)} visible />)
      expect(document.activeElement).toBe(screen.getByTestId("station"))
    } finally {
      menu.remove()
    }
  })

  it("leaves the focus alone when you move it out of the Station", () => {
    const take = makeTake()
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    const outside = document.createElement("button")
    document.body.appendChild(outside)
    try {
      render(<StationPanel host={makeHost(take)} visible />)
      screen.getByTestId("station-undo").focus()
      outside.focus()
      fireEvent.click(screen.getByTestId("station-info"))
      expect(document.activeElement).toBe(outside)
    } finally {
      outside.remove()
    }
  })

  // AQU-2499 (review, Nov 9): the ⋯ menu's Change voice re-voiced the main
  // track's take; it now names the take open here.
  it("Change voice acts on the take open in the Station", () => {
    const take = makeTake()
    const changeVoice = vi.fn(() => null)
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    render(<StationPanel host={makeHost(take, { changeVoice })} visible />)
    act(() => getStationUi().changeVoice?.())
    expect(changeVoice).toHaveBeenCalledWith("c331", "t2.webm")
  })

  it("opens on the take the store names, and shows its heading", () => {
    const take = makeTake()
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    render(<StationPanel host={makeHost(take)} visible />)
    expect(screen.getByTestId("station-header")).toBeTruthy()
  })

  it("keeps the hint's row laid out while the pointer is over the lane, so the lane never changes height (Nov 2)", () => {
    const take = makeTake()
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    render(<StationPanel host={makeHost(take)} visible />)
    const row = screen.getByTestId("station-status-row")
    const hint = within(row).getByText(/Drag across the waveform/)
    expect(hint.className).toContain("opacity-100")
    fireEvent.pointerEnter(screen.getByTestId("station-lane"))
    expect(within(row).getByText(/Drag across the waveform/)).toBe(hint)
    expect(hint.className).toContain("opacity-0")
  })

  // Found in the Nov 2 browser check: the row was 28 px at rest and 30 px
  // with Record now's line or the typing help in it (their 24 px buttons and
  // the row's 6 px under them), so the lane lost 2 px each time they showed.
  it("sizes the hint's row for the tallest line it holds, so the lane keeps its height when Record now's line shows", () => {
    const take = makeTake()
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    render(<StationPanel host={makeHost(take)} visible />)
    const row = screen.getByTestId("station-status-row")
    expect(row.className).toMatch(/(^|\s)min-h-\[30px\](\s|$)/)
    // Sam, Nov 30: the space under the help line is a little more than the band over the lane.
    expect(row.className).toMatch(/(^|\s)pb-5(\s|$)/)
  })

  it("opens the source recording to listen only, and says why (Q10)", () => {
    const src = makeTake({ role: "source" } as never)
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    render(<StationPanel host={makeHost(src)} visible />)
    expect(screen.getByTestId("station-source-note").textContent).toMatch(/source recording/)
    // Named as the source, never "Take", and with no approval status (it is
    // never approved): found in the browser walk.
    expect(screen.getByText("Source recording · line 331")).toBeTruthy()
    expect(screen.queryByTestId("station-status")).toBeNull()
    expect(screen.queryByTestId("station-approve")).toBeNull()
  })

  it("picking a listening speed closes its menu", async () => {
    const take = makeTake()
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    render(<StationPanel host={makeHost(take)} visible />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId("station-speed"))
    await user.click(await screen.findByRole("menuitemradio", { name: "1.5×" }))
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    expect(screen.getByTestId("station-speed").textContent).toBe("1.5× ▾")
  })

  it("names a version's kinds of change each once, in the order they happened (item 30)", () => {
    expect(versionKinds([{ kind: "ins", at: 1, src: "x", len: 0.5, label: "p" }, { kind: "del", a: 0, b: 0.2 }, { kind: "ins", at: 2, src: "y", len: 0.5, label: "q" }])).toEqual(["inserted", "deleted"])
  })

  it("counts approvals against the project's need, and versions by the chain", () => {
    expect(approvalState(makeTake({ validatorCount: 1 }).att, 2)).toEqual({ approved: false, count: 1 })
    const v2 = makeTake({ referenceAudioId: "t1.webm" })
    ;(v2.cell.attachments as Record<string, unknown>)["t1.webm"] = { url: "x", type: "audio" }
    expect(versionOf(v2)).toBe(2)
  })
})

// AQU-2503 (Sam's call, review Nov 10, finding 11): a hidden line that plays the
// same recording follows a save that reaches every line the person can see —
// so, shown again, it never plays an old version — but it is never listed or
// counted to them as a hidden line.
describe("a save's reach, with a hidden line on the same recording (AQU-2503)", () => {
  const on = (cellId: string, hidden = false): StationTake => ({ ...makeTake(), cell: { id: cellId, attachments: {} } as unknown as StationTake["cell"], ...(hidden ? { hidden: true } : {}) })
  const ids = (takes: readonly StationTake[]) => takes.map((t) => t.cell.id)
  const open = on("l2")

  it("Save everywhere reaches the hidden line too, and names only the lines you can see", () => {
    const reach = stationSaveReach({ placements: [open, on("l3", true), on("l5")], take: open, scope: "all" })
    expect(ids(reach.targets)).toEqual(["l2", "l5", "l3"])
    expect(ids(reach.shown)).toEqual(["l2", "l5"])
  })

  it("used on one line you can see: a save there reaches the hidden line, which is not named", () => {
    const reach = stationSaveReach({ placements: [open, on("l3", true)], take: open, scope: "clip" })
    expect(ids(reach.targets)).toEqual(["l2", "l3"])
    expect(ids(reach.shown)).toEqual(["l2"])
  })

  it("for this clip only, of several you can see: the hidden line keeps what it has", () => {
    const reach = stationSaveReach({ placements: [open, on("l3", true), on("l5")], take: open, scope: "clip" })
    expect(ids(reach.targets)).toEqual(["l2"])
  })

  // Second review (Nov 10), finding 7: the open take's own line hidden while
  // the Station is open on it. It is on screen there, so it is one of the
  // lines the person sees: Save everywhere saves on it too, and names it.
  it("the open take's line hidden meanwhile: Save everywhere saves on it too", () => {
    const openHidden = on("l3", true)
    const reach = stationSaveReach({ placements: [on("l2"), openHidden, on("l5")], take: openHidden, scope: "all" })
    expect(ids(reach.targets)).toEqual(["l2", "l3", "l5"])
    expect(ids(reach.shown)).toEqual(["l2", "l3", "l5"])
  })
})
