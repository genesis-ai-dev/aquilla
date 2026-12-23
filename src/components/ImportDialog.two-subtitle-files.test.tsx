// Two subtitle files dropped together are two ordinary files (Sam, Dec 7 and
// Dec 8, Work Review questions 247, 249, 265, 266): no special episode
// import, no renaming. They get the ordinary import preview, each under its own
// name, and a cue file's speakers come in as characters the ordinary way.

import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"

vi.mock("@/lib/import", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/import")>(),
  importFile: vi.fn(),
}))

import { ImportDialog } from "./ImportDialog"
import { importFile } from "@/lib/import"

const SUBTITLES_VTT = `WEBVTT

1
00:00:10.000 --> 00:00:11.500
Where are you going?

2
00:00:11.600 --> 00:00:14.500
To the market, before the rain.
`

const CUES_VTT = `WEBVTT

10
00:00:10.010 --> 00:00:11.510
<v NAOMI>Where are you going?

11
00:00:11.712 --> 00:00:14.514
<v TOBIAS>To the market, before the rain.
`

beforeEach(() => { vi.clearAllMocks() })

describe("two subtitle files dropped together", () => {
  it("get the ordinary preview, each under its own name, with nothing imported yet", async () => {
    render(<ImportDialog open onOpenChange={() => {}}
      projectId="p1" username="dev" sourceLanguage="en" targetLanguage="ar"
      getToken={async () => "token"} onImported={vi.fn()} />)
    fireEvent.click(screen.getByRole("button", { name: /^Upload files/ }))
    const input = document.querySelector('input[type="file"][multiple]')!
    fireEvent.change(input, { target: { files: [
      new File([CUES_VTT], "900_audio_timestamps.vtt", { type: "text/vtt" }),
      new File([SUBTITLES_VTT], "Sample_900_en.vtt", { type: "text/vtt" }),
    ] } })

    await waitFor(() => expect(screen.getByText(/900_audio_timestamps/)).toBeInTheDocument())
    expect(screen.getByText(/Sample_900_en/)).toBeInTheDocument()
    expect(screen.queryByText(/· Subtitles|· Dub/)).toBeNull()
    expect(screen.queryByRole("button", { name: "Import 2 files" })).toBeNull()
    expect(importFile).not.toHaveBeenCalled()
  })
})
