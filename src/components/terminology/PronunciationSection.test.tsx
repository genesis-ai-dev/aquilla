// The "Pronunciation" section of the term detail page, and the Play button the
// term popover shares with it.
//
// Why: a voice actor has to hear a Greek or Hebrew term before saying it. So
// the clip must be stored BEFORE the concept is told its name (a failed upload
// must not leave a term pointing at nothing), every save must hand over the
// WHOLE pronunciation (term.update replaces it, so a partial save would drop
// the other half), and someone below the termbase floor must be able to play
// but not change it.
import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import type { Concept, ConceptPronunciation } from "@/lib/terminology/types"
import { MAX_PRONUNCIATION_AUDIO_BYTES } from "@/lib/terminology/pronunciation"

const recorder = vi.hoisted(() => ({
  state: { kind: "idle" } as { kind: "idle" } | { kind: "stopped"; blob: Blob },
  reset: vi.fn(),
}))
vi.mock("@/hooks/useAudioRecorder", () => ({
  useAudioRecorder: () => ({ state: recorder.state, start: vi.fn(), stop: vi.fn(), reset: recorder.reset }),
}))
vi.mock("@/lib/sync/sync-worker-url", () => ({ syncWorkerHttpOrigin: () => "https://sync.test" }))

import { PronunciationSection } from "./PronunciationSection"
import { TermAudioContext } from "./term-audio-context"

const CLIP = "0198abc1-2345-7def-89ab-0123456789ab.wav"
const exegesis: Concept = {
  id: "c1",
  sourceTerm: "ἐξήγησις",
  renderings: [{ rendering: "exegesis", status: "preferred" }],
  status: "active",
  createdAt: "2026-10-06T00:00:00.000Z",
}

const fetchMock = vi.fn()
const onChange = vi.fn<(conceptId: string, pronunciation: ConceptPronunciation | undefined) => void>()

function renderSection(concept: Concept, canEdit: boolean, withAccess = true) {
  const access = withAccess ? { projectId: "p1", getToken: async () => "jwt-1" } : null
  return render(
    <I18nProvider>
      <TermAudioContext.Provider value={access}>
        <PronunciationSection concept={concept} canEdit={canEdit} onChange={onChange} />
      </TermAudioContext.Provider>
    </I18nProvider>,
  )
}

const choose = (file: File) => fireEvent.change(screen.getByTestId("term-pronunciation-file"), { target: { files: [file] } })

beforeEach(() => {
  recorder.state = { kind: "idle" }
  recorder.reset.mockReset()
  onChange.mockReset()
  fetchMock.mockReset().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }))
  vi.stubGlobal("fetch", fetchMock)
})

describe("PronunciationSection", () => {
  it("stores an uploaded clip, then saves its name together with the existing spelling", async () => {
    renderSection({ ...exegesis, pronunciation: { phonetic: "eks-AY-gay-sis" } }, true)
    choose(new File([new Uint8Array([1, 2, 3])], "say.wav", { type: "audio/wav" }))

    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.method).toBe("PUT")
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer jwt-1")
    const stored = url.split("/term-audio/")[1]
    expect(url).toBe(`https://sync.test/api/v1/projects/p1/term-audio/${stored}`)
    expect(stored).toMatch(/\.wav$/)
    // The concept names exactly the clip that was stored, and keeps its spelling.
    expect(onChange).toHaveBeenCalledWith("c1", { phonetic: "eks-AY-gay-sis", audioId: stored })
  })

  it("stores a finished recording once and hands the recorder back", async () => {
    // The take is the recorder's until saved; storing it twice would leave an
    // unnamed copy in storage on every re-render.
    recorder.state = { kind: "stopped", blob: new Blob([new Uint8Array([7, 7])], { type: "audio/wav" }) }
    const view = renderSection(exegesis, true)
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1))
    view.rerender(
      <I18nProvider>
        <TermAudioContext.Provider value={{ projectId: "p1", getToken: async () => "jwt-1" }}>
          <PronunciationSection concept={{ ...exegesis, notes: "x" }} canEdit onChange={onChange} />
        </TermAudioContext.Provider>
      </I18nProvider>,
    )
    expect(recorder.reset).toHaveBeenCalled()
    expect(fetchMock.mock.calls.filter(([, init]) => (init as RequestInit).method === "PUT")).toHaveLength(1)
    const stored = (fetchMock.mock.calls[0][0] as string).split("/term-audio/")[1]
    expect(onChange).toHaveBeenCalledWith("c1", { audioId: stored })
  })

  it("leaves the concept alone when the upload fails, and says so", async () => {
    fetchMock.mockResolvedValue(new Response("nope", { status: 500 }))
    renderSection(exegesis, true)
    choose(new File([new Uint8Array([1])], "say.wav", { type: "audio/wav" }))

    expect(await screen.findByText("The recording was not saved. Try again.")).toBeInTheDocument()
    expect(onChange).not.toHaveBeenCalled()
  })

  it("refuses a file that is too large or not audio before sending anything", async () => {
    renderSection(exegesis, true)
    choose(new File([new Uint8Array(MAX_PRONUNCIATION_AUDIO_BYTES + 1)], "long.wav", { type: "audio/wav" }))
    expect(await screen.findByText(/too large/)).toBeInTheDocument()
    choose(new File(["<html>"], "page.html", { type: "text/html" }))
    expect(await screen.findByText("This file is not audio. Choose a sound file.")).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()
  })

  it("saves a typed spelling without dropping the clip", () => {
    renderSection({ ...exegesis, pronunciation: { audioId: CLIP } }, true)
    const input = screen.getByRole("textbox", { name: "Phonetic spelling" })
    fireEvent.change(input, { target: { value: " eks-AY-gay-sis " } })
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledWith("c1", { phonetic: "eks-AY-gay-sis", audioId: CLIP })
  })

  it("does not save when the spelling is left as it was", () => {
    renderSection({ ...exegesis, pronunciation: { phonetic: "eks-AY-gay-sis" } }, true)
    fireEvent.blur(screen.getByRole("textbox", { name: "Phonetic spelling" }))
    expect(onChange).not.toHaveBeenCalled()
  })

  it("removing the recording keeps the spelling; removing the last part clears the pronunciation", () => {
    const { unmount } = renderSection({ ...exegesis, pronunciation: { phonetic: "eks-AY-gay-sis", audioId: CLIP } }, true)
    fireEvent.click(screen.getByRole("button", { name: "Remove recording" }))
    expect(onChange).toHaveBeenLastCalledWith("c1", { phonetic: "eks-AY-gay-sis" })
    unmount()

    renderSection({ ...exegesis, pronunciation: { audioId: CLIP } }, true)
    fireEvent.click(screen.getByRole("button", { name: "Remove recording" }))
    expect(onChange).toHaveBeenLastCalledWith("c1", undefined)
  })

  it("lets someone below the termbase floor play and read it, with no way to change it", () => {
    renderSection({ ...exegesis, pronunciation: { phonetic: "eks-AY-gay-sis", audioId: CLIP } }, false)
    expect(screen.getByText("eks-AY-gay-sis")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Play the pronunciation of ἐξήγησις" })).toBeInTheDocument()
    expect(screen.queryByRole("textbox")).toBeNull()
    expect(screen.queryByRole("button", { name: "Record again" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Remove recording" })).toBeNull()
  })

  it("shows nothing to someone below the floor when the term has no pronunciation", () => {
    const { container } = renderSection(exegesis, false)
    expect(container).toBeEmptyDOMElement()
  })

  it("fetches the clip only when Play is pressed, with the project's token in a header", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:clip", revokeObjectURL: () => {} }))
    fetchMock.mockResolvedValue(new Response(new Uint8Array([1, 2]), { status: 200, headers: { "Content-Type": "audio/wav" } }))
    renderSection({ ...exegesis, pronunciation: { audioId: CLIP } }, false)
    expect(fetchMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole("button", { name: "Play the pronunciation of ἐξήγησις" }))
    expect(await screen.findByRole("button", { name: "Stop the pronunciation of ἐξήγησις" })).toBeInTheDocument()
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`https://sync.test/api/v1/projects/p1/term-audio/${CLIP}`)
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer jwt-1")
    expect(play).toHaveBeenCalledTimes(1)
    play.mockRestore()
  })

  it("says the recording did not play when the clip cannot be read", async () => {
    fetchMock.mockResolvedValue(new Response("gone", { status: 404 }))
    renderSection({ ...exegesis, pronunciation: { audioId: CLIP } }, false)
    fireEvent.click(screen.getByRole("button", { name: "Play the pronunciation of ἐξήγησις" }))
    expect(await screen.findByText("The recording did not play. Try again.")).toBeInTheDocument()
  })

  it("offers no Play button where nothing can supply the project's token", () => {
    renderSection({ ...exegesis, pronunciation: { phonetic: "eks-AY-gay-sis", audioId: CLIP } }, false, false)
    expect(screen.getByText("eks-AY-gay-sis")).toBeInTheDocument()
    expect(screen.queryByTestId("term-pronunciation-play")).toBeNull()
  })
})
