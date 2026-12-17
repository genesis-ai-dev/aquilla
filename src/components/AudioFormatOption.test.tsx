// AQU-2489 (Sam, Nov 9, q13 and q22): the formats the Export window offers.
// AQU-2489 (Sam, Dec 16): shown as a Format menu and its settings' menus.
import { describe, expect, it, vi } from "vitest"
import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { AudioFormatOption, offeredAudioFormats, shownAudioFormat, useOfferedAudioFormats } from "./AudioFormatOption"
import { normalizeExportMemory } from "@/lib/export/export-dialog-memory"

describe("the Export window's formats", () => {
  it("offers WAV at 16 or 24-bit, 44.1 or 48 kHz, mono or stereo, and MP3 at 64/96 mono and 128/192 stereo, each at 48 or 44.1 kHz; today's WAV first", async () => {
    const ids = (await offeredAudioFormats()).map((f) => f.id)
    expect(ids[0]).toBe("wav-16-48k-mono")
    expect(ids.filter((id) => id.startsWith("wav-")).sort()).toEqual([
      "wav-16-44k-mono", "wav-16-44k-stereo", "wav-16-48k-mono", "wav-16-48k-stereo",
      "wav-24-44k-mono", "wav-24-44k-stereo", "wav-24-48k-mono", "wav-24-48k-stereo",
    ])
    expect(ids.filter((id) => id.startsWith("mp3-")).sort()).toEqual([
      "mp3-128-44k-stereo", "mp3-128-48k-stereo", "mp3-192-44k-stereo", "mp3-192-48k-stereo",
      "mp3-64-44k-mono", "mp3-64-48k-mono", "mp3-96-44k-mono", "mp3-96-48k-mono",
    ])
  })

  it("offers M4A only where this browser can write it (none here: no AAC encoder)", async () => {
    expect((await offeredAudioFormats()).some((f) => f.container === "m4a")).toBe(false)
  })

  it("remembers the chosen format (an M4A too), and falls back to today's WAV for anything else", () => {
    expect(normalizeExportMemory({ audioFormat: "mp3-64-48k-mono" }).audioFormat).toBe("mp3-64-48k-mono")
    expect(normalizeExportMemory({ audioFormat: "m4a-48k-stereo" }).audioFormat).toBe("m4a-48k-stereo")
    // The right shape, but no such format.
    expect(normalizeExportMemory({ audioFormat: "wav-32-96k-mono" }).audioFormat).toBe("wav-16-48k-mono")
    expect(normalizeExportMemory({ audioFormat: 7 }).audioFormat).toBe("wav-16-48k-mono")
    expect(normalizeExportMemory({}).audioFormat).toBe("wav-16-48k-mono")
  })
})

function Harness({ initial, onChange }: { initial: string; onChange?: (id: string) => void }) {
  const [v, setV] = useState(initial)
  const formats = useOfferedAudioFormats(true)
  return <AudioFormatOption formats={formats} value={v} onChange={(n) => { setV(n); onChange?.(n) }} />
}

const triggerText = (testId: string) => screen.getByTestId(testId).textContent ?? ""

async function loaded(id: string) {
  await waitFor(() => expect(screen.getByTestId("export-audio-format").dataset.format).toBe(id))
  // The list loads after the first paint; wait for the settings' menus.
  await waitFor(() => expect(screen.queryByTestId("export-audio-format-channels-select")).not.toBeNull())
}

describe("the Format menu and its settings' menus (AQU-2489, Dec 16)", () => {
  it("loads a saved WAV into Format, Bit depth, Sample rate and Channels, with no visible line or (i)", async () => {
    render(<Harness initial="wav-24-44k-stereo" />)
    await loaded("wav-24-44k-stereo")
    expect(triggerText("export-audio-format-select")).toContain("WAV")
    expect(triggerText("export-audio-format-bitDepth-select")).toContain("24-bit")
    expect(triggerText("export-audio-format-sampleRate-select")).toContain("44.1 kHz")
    expect(triggerText("export-audio-format-channels-select")).toContain("Stereo")
    expect(screen.queryByTestId("export-audio-format-bitrate-select")).toBeNull()
    expect(screen.queryByTestId("export-audio-format-line")).toBeNull()
    expect(screen.queryByTestId("export-audio-format-info-toggle")).toBeNull()
  })

  it("loads a saved MP3 into Format, Channels, Quality and Sample rate, with one short line and the notes behind the (i)", async () => {
    render(<Harness initial="mp3-96-48k-mono" />)
    await loaded("mp3-96-48k-mono")
    expect(triggerText("export-audio-format-select")).toContain("MP3")
    expect(triggerText("export-audio-format-channels-select")).toContain("Mono")
    expect(triggerText("export-audio-format-bitrate-select")).toContain("96 kbit/s")
    expect(triggerText("export-audio-format-sampleRate-select")).toContain("48 kHz")
    expect(screen.queryByTestId("export-audio-format-bitDepth-select")).toBeNull()
    expect(screen.getByTestId("export-audio-format-line").textContent).toBe("For a mix under picture, use WAV.")
    const toggle = screen.getByTestId("export-audio-format-info-toggle")
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    await userEvent.click(toggle)
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(screen.getByTestId("export-audio-format-info").textContent).toContain("very slightly quieter")
  })

  // What you see is what you get: the dialog exports shownAudioFormat too.
  it("shows AND exports a remembered M4A this browser cannot write as today's WAV, and leaves the memory alone", async () => {
    const offered = await offeredAudioFormats()
    expect(shownAudioFormat(offered, "m4a-48k-stereo").id).toBe("wav-16-48k-mono")
    expect(shownAudioFormat(offered, "mp3-64-48k-mono").id).toBe("mp3-64-48k-mono")
    const onChange = vi.fn()
    render(<Harness initial="m4a-48k-stereo" onChange={onChange} />)
    await loaded("wav-16-48k-mono")
    expect(triggerText("export-audio-format-select")).toContain("WAV")
    expect(onChange).not.toHaveBeenCalled()
  })

  it("switching MP3 to stereo snaps Quality to 128 kbit/s and hands back the stored id", async () => {
    const onChange = vi.fn()
    render(<Harness initial="mp3-96-44k-mono" onChange={onChange} />)
    await loaded("mp3-96-44k-mono")
    await userEvent.click(screen.getByTestId("export-audio-format-channels-select"))
    await act(async () => { await userEvent.click(await screen.findByTestId("export-audio-format-channels-2")) })
    expect(onChange).toHaveBeenLastCalledWith("mp3-128-44k-stereo")
    await waitFor(() => expect(triggerText("export-audio-format-bitrate-select")).toContain("128 kbit/s"))
  })

  it("MP3 64 kbit/s mono, made stereo and mono again, is 64 kbit/s again", async () => {
    const onChange = vi.fn()
    render(<Harness initial="mp3-64-48k-mono" onChange={onChange} />)
    await loaded("mp3-64-48k-mono")
    for (const n of [2, 1]) {
      await userEvent.click(screen.getByTestId("export-audio-format-channels-select"))
      await act(async () => { await userEvent.click(await screen.findByTestId(`export-audio-format-channels-${n}`)) })
    }
    expect(onChange.mock.calls.map((c) => c[0])).toEqual(["mp3-128-48k-stereo", "mp3-64-48k-mono"])
  })

  it("switching Format from WAV to MP3 keeps the sample rate and channels", async () => {
    const onChange = vi.fn()
    render(<Harness initial="wav-24-44k-stereo" onChange={onChange} />)
    await loaded("wav-24-44k-stereo")
    await userEvent.click(screen.getByTestId("export-audio-format-select"))
    const listbox = await screen.findByRole("listbox")
    expect(within(listbox).getAllByRole("option").map((o) => o.textContent)).toEqual(["WAV", "MP3"])
    await act(async () => { await userEvent.click(screen.getByTestId("export-audio-format-mp3")) })
    expect(onChange).toHaveBeenLastCalledWith("mp3-128-44k-stereo")
  })
})
