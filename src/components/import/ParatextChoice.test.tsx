import { describe, expect, it, vi, beforeEach } from "vitest"
import { act, render, screen, waitFor } from "@testing-library/react"
import type { EBibleTranslation } from "@/lib/parsers/ebible"

const prepareParatextProject = vi.fn()
const importParatextAsTarget = vi.fn()
const fetchTranslationsList = vi.fn()
const fetchTranslationText = vi.fn()
const parseEBibleCorpus = vi.fn()

vi.mock("@/hooks/useAccountAnalytics", () => ({
  useAccountAnalytics: () => ({ capture: vi.fn(), captureException: vi.fn() }),
}))
vi.mock("@/lib/import", () => ({
  prepareParatextProject: (...a: unknown[]) => prepareParatextProject(...a),
  commitParatextProject: vi.fn(),
  importParatextAsTarget: (...a: unknown[]) => importParatextAsTarget(...a),
}))
vi.mock("@/lib/parsers/ebible", () => ({
  fetchTranslationsList: (...a: unknown[]) => fetchTranslationsList(...a),
  fetchTranslationText: (...a: unknown[]) => fetchTranslationText(...a),
  parseEBibleCorpus: (...a: unknown[]) => parseEBibleCorpus(...a),
}))

import { ParatextChoice } from "./ParatextChoice"

const BSB: EBibleTranslation = {
  id: "eng-engbsb",
  translationId: "engbsb",
  languageCode: "eng",
  languageName: "English",
  languageNameInEnglish: "English",
  title: "Berean Standard Bible",
  description: "",
  copyright: "",
  redistributable: true,
  downloadable: true,
  homeDomain: "",
  otBooks: 39,
  ntBooks: 27,
  textDirection: "ltr",
  updateDate: "",
}

const PLAN = {
  project: {
    settings: {
      name: "TPP1",
      fullName: "Test Project",
      language: "English",
      languageIsoCode: "en",
      versification: "4",
      encoding: "65001",
      rightToLeft: false,
      naming: { prePart: "", postPart: "TPP1.SFM", bookNameForm: "41MAT" },
    },
    bookNames: new Map(),
    books: [],
  },
  books: [
    {
      book: { fileName: "01GENTPP1.SFM", bookId: "GEN", displayName: "Genesis", corpusMarker: "OT", order: 0, rawSource: "", verseCount: 1 },
      strings: [],
      duplicateRefs: [],
      structureFindings: [],
      cellCount: 1,
    },
  ],
}

beforeEach(() => {
  prepareParatextProject.mockReset().mockResolvedValue(PLAN)
  importParatextAsTarget.mockReset().mockResolvedValue({
    refs: [{ id: "f-gen", name: "Genesis", type: "usfm", createdAt: "2026-12-09T00:00:00Z", cellCount: 1, bookCode: "GEN" }],
    settings: PLAN.project.settings,
    skipped: [],
  })
  fetchTranslationsList.mockReset().mockResolvedValue([BSB])
  fetchTranslationText.mockReset().mockResolvedValue("In the beginning")
  parseEBibleCorpus.mockReset().mockReturnValue([{ globalReferences: ["GEN 1:1"], context: "GEN 1:1", original: "In the beginning" }])
})

describe("ParatextChoice (AQU-2896)", () => {
  it("reports the picked source Bible via onSourceSelected and forwards skipped books to onImported", async () => {
    const onSourceSelected = vi.fn()
    const onImported = vi.fn()
    importParatextAsTarget.mockResolvedValueOnce({
      refs: [],
      settings: PLAN.project.settings,
      skipped: [{ book: "Genesis", reason: "Revision upload failed (HTTP 503)" }],
    })

    render(
      <ParatextChoice
        entries={[{ name: "Settings.xml", text: async () => "" }, { name: "01GENTPP1.SFM", text: async () => "" }]}
        bookCount={1}
        projectId="proj-1"
        username="daniel"
        sourceLanguage=""
        targetLanguage="English"
        targetLang="English"
        getToken={async () => "tok"}
        initialMode="pickSource"
        onSourceSelected={onSourceSelected}
        onImported={onImported}
        onCancel={vi.fn()}
      />,
    )

    const option = await screen.findByText("Berean Standard Bible")
    await act(async () => { option.click() })

    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1))
    expect(onSourceSelected).toHaveBeenCalledWith(BSB)
    expect(onImported).toHaveBeenCalledWith(
      [],
      { sourceLanguage: "eng", targetLanguage: "en" },
      [{ book: "Genesis", reason: "Revision upload failed (HTTP 503)" }],
    )
  })

  it("auto-starts target import against autoStartSource without re-fetching the catalog", async () => {
    const onImported = vi.fn()

    render(
      <ParatextChoice
        entries={[{ name: "Settings.xml", text: async () => "" }, { name: "01GENTPP1.SFM", text: async () => "" }]}
        bookCount={1}
        projectId="proj-1"
        username="daniel"
        sourceLanguage=""
        targetLanguage="English"
        targetLang="English"
        getToken={async () => "tok"}
        initialMode="pickSource"
        autoStartSource={BSB}
        onImported={onImported}
        onCancel={vi.fn()}
      />,
    )

    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1))
    expect(fetchTranslationsList).not.toHaveBeenCalled()
    expect(fetchTranslationText).toHaveBeenCalledWith("eng-engbsb", expect.any(Function))
    expect(importParatextAsTarget).toHaveBeenCalledTimes(1)
    expect(onImported.mock.calls[0][0]).toEqual([
      expect.objectContaining({ id: "f-gen", bookCode: "GEN" }),
    ])
  })
})
