// AQU-2434 (review, Nov 9): the mute button's tooltip was a translated verb
// with English words glued on after it, so in Arabic it read
// "كتم الصوت the film's own sound". The whole sentence is one catalog string
// now, for each of the two things the button can silence, in both states.
//
// The catalog here wraps every string it resolves in ⟦ ⟧, the way a
// translation replaces a whole string: anything left outside the brackets was
// never offered to a translator.
import { describe, it, expect, vi, beforeEach } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import { translate } from "@/lib/i18n/translate"
import { en, type MessageKey } from "@/lib/i18n/messages/en"
import type { CellData } from "@/hooks/useCells"

vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: null, loading: false }),
}))

vi.mock("@/lib/i18n/I18nProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/i18n/I18nProvider")>()
  return {
    ...actual,
    useT: () => (key: MessageKey, vars?: Record<string, string | number>) => `⟦${translate(en, key, vars, "en")}⟧`,
  }
})

// Who drives the clock: the queue (the recordings) or the film.
const transportSource = vi.hoisted(() => ({ value: "queue" as "queue" | "video" }))
vi.mock("@/lib/timeline/video-controller", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/timeline/video-controller")>()
  return { ...actual, useVideoController: () => ({ setRate: vi.fn(), setVolume: vi.fn() }) }
})
vi.mock("@/hooks/useTransportForFile", async (importActual) => {
  const actual = await importActual<typeof import("@/hooks/useTransportForFile")>()
  return {
    ...actual,
    useTransportForFile: (args: Parameters<typeof actual.useTransportForFile>[0]) => ({
      ...actual.useTransportForFile(args),
      source: transportSource.value,
    }),
  }
})

import { VoicePlaybackBar } from "./VoicePlaybackBar"

const cell = { id: "c1", fileId: "f1", cellLabel: "1", original: "", translated: "" } as unknown as CellData

/** The speaker button: the one that says whether the sound is on. */
const speaker = () => screen.getAllByRole("button").find((b) => b.hasAttribute("aria-pressed")) as HTMLElement

describe("the playback bar's mute tooltip is one translated sentence (AQU-2434)", () => {
  beforeEach(() => {
    transportSource.value = "queue"
  })

  it("names the recordings' playback in one string, muting and unmuting", () => {
    render(<VoicePlaybackBar cells={[cell]} projectId="p" session={null} settings={undefined} />)
    expect(speaker()).toHaveAttribute("aria-label", "⟦Mute playback⟧")
    fireEvent.click(speaker())
    expect(speaker()).toHaveAttribute("aria-label", "⟦Unmute playback⟧")
    fireEvent.click(speaker())
  })

  it("names the film's own sound in one string, muting and unmuting", () => {
    transportSource.value = "video"
    render(<VoicePlaybackBar cells={[cell]} projectId="p" session={null} settings={undefined} />)
    expect(speaker()).toHaveAttribute("aria-label", "⟦Mute the film's own sound⟧")
    fireEvent.click(speaker())
    expect(speaker()).toHaveAttribute("aria-label", "⟦Unmute the film's own sound⟧")
    fireEvent.click(speaker())
  })
})
