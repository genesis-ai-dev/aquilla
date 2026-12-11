// AQU-490: the recorder's take list is where a reviewer actually signs a take
// off, so the control has to be reachable there — and on the RIGHT take.
import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { AudioAttachmentOut } from "@/lib/sync/cell-audio-read-types"

const emitValidate = vi.fn().mockResolvedValue("evt")
const emitUnvalidate = vi.fn().mockResolvedValue("evt")
vi.mock("@/lib/sync/events-emit", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitCellAudioValidate: (...a: unknown[]) => emitValidate(...a),
  emitCellAudioUnvalidate: (...a: unknown[]) => emitUnvalidate(...a),
  emitCellAudioSelect: vi.fn().mockResolvedValue("evt"),
  emitCellAudioRemove: vi.fn().mockResolvedValue("evt"),
}))

const { TakesStrip } = await import("./TakesStrip")

const project = { id: "p1", name: "P", syncRole: { level: 600 } } as unknown as ProjectRecord

const take = (over: Partial<AudioAttachmentOut> & { audioId: string }): AudioAttachmentOut => ({
  url: `frontier-audio://${over.audioId}`,
  slot: "recording",
  mimeType: "audio/webm",
  voiceId: null,
  referenceAudioId: null,
  durationMs: 1000,
  label: null,
  trimStartMs: null,
  trimEndMs: null,
  ...over,
})

function draw(takes: AudioAttachmentOut[], selectedAudioId: string | null) {
  render(
    <I18nProvider>
      <TakesStrip
        projectId="p1"
        project={project}
        fileId="f1"
        cellId="c1"
        takes={takes}
        selectedAudioId={selectedAudioId}
        author="ana"
        session={null}
      />
    </I18nProvider>,
  )
}

beforeEach(() => { emitValidate.mockClear(); emitUnvalidate.mockClear() })

describe("TakesStrip — audio validation", () => {
  // The vote belongs to the take that will be HEARD. Offering it on a take
  // nobody has chosen would collect sign-off on audio that never plays.
  // Sam, 2026-09-22: on EVERY take, not only the circled one. Validation is a
  // property of the take — a vote stays on a take you switch away from — and
  // this list is where you compare takes to pick the keeper.
  it("offers the control on every take, circled or not", () => {
    draw([
      take({ audioId: "a", validatorCount: 0, validators: [] }),
      take({ audioId: "b", validatorCount: 0, validators: [] }),
    ], "b")
    expect(screen.getAllByTestId("audio-validation-button")).toHaveLength(2)
  })

  // Sam, 2026-09-29 and -30: a vote is cast only on the take that plays,
  // where it can be heard. In the recorder that is the CIRCLED take; the
  // others show their validation read-only.
  it("takes a vote on the circled take only", async () => {
    draw([
      take({ audioId: "a", validatorCount: 0, validators: [] }),
      take({ audioId: "b", validatorCount: 0, validators: [] }),
    ], "b")
    for (const mark of screen.getAllByTestId("audio-validation-button")) await userEvent.click(mark)
    expect(emitValidate).toHaveBeenCalledTimes(1)
    expect(emitValidate.mock.calls[0][0]).toMatchObject({ audioId: "b" })
  })

  // The imported programme audio is selected in the recording slot on every
  // cell of a media file. Nobody validates the film's own soundtrack.
  it("never offers a vote on the imported source clip", () => {
    draw([take({ audioId: "src", role: "source", validatorCount: 0, validators: [] })], "src")
    expect(screen.queryByTestId("audio-validation-button")).toBeNull()
  })

  it("shows a vote already cast on a take not circled, with no way to withdraw it", async () => {
    draw([
      take({ audioId: "a", validatorCount: 0, validators: [] }),
      take({ audioId: "b", validatorCount: 1, validators: ["ana"] }),
    ], "a")
    const marks = screen.getAllByTestId("audio-validation-button")
    // AQU-2260: the list opens on a click of the check, never on hover; on a
    // take that is not circled that click does not vote.
    await userEvent.click(marks[1])
    // Scoped to the popover: AppTooltip mirrors the label into a portal.
    const list = await screen.findByRole("dialog")
    expect(within(list).getByText(/ana/)).toBeInTheDocument()
    expect(within(list).queryByRole("button", { name: /remove your validation/i })).toBeNull()
    await userEvent.click(marks[1])
    expect(emitUnvalidate).not.toHaveBeenCalled()
  })

  // Decision 7 (Sam, 2026-10-22): a split take's own row takes no vote; each
  // piece is voted on from its own row under it (TakesStrip.pieces.test.tsx).
  it("takes no vote for every piece at once on a split take's row", async () => {
    draw([
      take({ audioId: "p1", label: "Take 2 · 1", trimEndMs: 1000, validatorCount: 0, validators: [] }),
      take({ audioId: "p2", label: "Take 2 · 2", trimStartMs: 1000, pieceOf: "p1", validatorCount: 0, validators: [] }),
    ], "p1")
    expect(within(screen.getByTestId("take-row-p1")).queryByTestId("audio-validation-button")).toBeNull()
    const marks = screen.getAllByTestId("audio-validation-button")
    expect(marks).toHaveLength(2)
    await userEvent.click(marks[0])
    expect(emitValidate).toHaveBeenCalledTimes(1)
    expect(emitValidate.mock.calls[0][0]).toMatchObject({ audioId: "p1" })
  })

  // The role guard is defensive rather than decorative: a keyboard or
  // programmatic trigger reaches the emit too, and a guaranteed 403 must not
  // enter the outbox.
  it("does not emit for a role below the reviewer floor", async () => {
    render(
      <I18nProvider>
        <TakesStrip
          projectId="p1"
          project={{ id: "p1", name: "P", syncRole: { level: 200 } } as unknown as ProjectRecord}
          fileId="f1" cellId="c1"
          takes={[take({ audioId: "b", validatorCount: 0, validators: [] })]}
          selectedAudioId="b" author="ana" session={null}
        />
      </I18nProvider>,
    )
    await userEvent.click(screen.getByTestId("audio-validation-button"))
    expect(emitValidate).not.toHaveBeenCalled()
  })

  // AQU-2588: a Viewer on a project that sets no minimum role is below the
  // server's fixed Reviewer floor. The circled take used to say "Click to
  // validate" and take the press, which then did nothing. It now reads as it
  // does for anyone below a project's own minimum: no vote to give, and the
  // list says why, naming the Reviewer floor (AQU-2585 names the rule; joined
  // branch, Nov 27: it used to say "Audio validation unavailable" here).
  it("offers a Viewer no vote on a project that sets no minimum", async () => {
    render(
      <I18nProvider>
        <TakesStrip
          projectId="p1"
          project={{ id: "p1", name: "P", syncRole: { level: 100 } } as unknown as ProjectRecord}
          fileId="f1" cellId="c1"
          takes={[take({ audioId: "b", validatorCount: 0, validators: [] })]}
          selectedAudioId="b" author="ana" session={null}
        />
      </I18nProvider>,
    )
    const mark = screen.getByTestId("audio-validation-button")
    expect(mark).toHaveAttribute("aria-label", "Audio not validated — c1.")
    await userEvent.click(mark)
    const list = await screen.findByRole("dialog")
    expect(within(list).getByText("Only Reviewers and above can validate recordings in this project.")).toBeInTheDocument()
    expect(emitValidate).not.toHaveBeenCalled()
  })

  // AQU-2588 (review question 2): taking back your own vote needs only the
  // server's Reviewer floor for cell.audio.unvalidate.
  it("offers a demoted Viewer no way to take back the vote they still hold", async () => {
    render(
      <I18nProvider>
        <TakesStrip
          projectId="p1"
          project={{ id: "p1", name: "P", syncRole: { level: 100 } } as unknown as ProjectRecord}
          fileId="f1" cellId="c1"
          takes={[take({ audioId: "b", validatorCount: 1, validators: ["ana"] })]}
          selectedAudioId="b" author="ana" session={null}
        />
      </I18nProvider>,
    )
    const mark = screen.getByTestId("audio-validation-button")
    expect(mark).toHaveAttribute("aria-label", "Audio validated — c1.")
    await userEvent.click(mark)
    const list = await screen.findByRole("dialog")
    expect(within(list).getByText(/ana/)).toBeInTheDocument()
    expect(within(list).queryByRole("button", { name: /remove your validation/i })).toBeNull()
  })

  it("lets a Reviewer below a higher project minimum take back their own vote", async () => {
    render(
      <I18nProvider>
        <TakesStrip
          projectId="p1"
          project={{
            id: "p1", name: "P", syncRole: { level: 300 },
            validationRoleFloorAudio: "maintainer", allowSelfValidationAudio: false,
          } as unknown as ProjectRecord}
          fileId="f1" cellId="c1"
          takes={[take({ audioId: "b", validatorCount: 1, validators: ["ana"], recordedBy: "ana" })]}
          selectedAudioId="b" author="ana" session={null}
        />
      </I18nProvider>,
    )
    const mark = screen.getByTestId("audio-validation-button")
    expect(mark).toHaveAttribute("aria-label", "Audio validated — c1. Click to remove your validation.")
    await userEvent.click(mark)
    const list = await screen.findByRole("dialog")
    await userEvent.click(within(list).getByRole("button", { name: /remove your validation/i }))
    expect(emitUnvalidate).toHaveBeenCalledTimes(1)
    expect(emitUnvalidate.mock.calls[0][0]).toMatchObject({ audioId: "b" })
  })
})
