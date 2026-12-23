import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { ReferenceBibles } from "./ReferenceBibles"
import {
  fetchHelloaoChapter,
  fetchHelloaoTranslations,
  HelloaoChapterNotFoundError,
} from "@/lib/parsers/helloao"

vi.mock("@/lib/parsers/helloao", async () => {
  // The not-found sentinel is plain data, so the real class is kept — only the
  // network entry points are stubbed.
  const actual = await vi.importActual<typeof import("@/lib/parsers/helloao")>(
    "@/lib/parsers/helloao",
  )
  return {
    HelloaoChapterNotFoundError: actual.HelloaoChapterNotFoundError,
    fetchHelloaoTranslations: vi.fn().mockResolvedValue([]),
    fetchHelloaoChapter: vi.fn().mockResolvedValue({
      chapter: { content: [] },
    }),
    flattenHelloaoContent: vi.fn(),
  }
})

const fetchChapter = vi.mocked(fetchHelloaoChapter)
const fetchTranslations = vi.mocked(fetchHelloaoTranslations)

type ChapterResponse = Awaited<ReturnType<typeof fetchHelloaoChapter>>

/** Minimal chapter payload — the sidebar reads only `chapter.content`. */
function chapterResponse(...nodes: ChapterResponse["chapter"]["content"]): ChapterResponse {
  return {
    translation: { id: "BSB" },
    book: { id: "GEN" },
    chapter: { number: 1, content: nodes },
  } as unknown as ChapterResponse
}

describe("ReferenceBibles missing references", () => {
  beforeEach(() => localStorage.clear())

  it.each([null, "GEN"])(
    "asks for a verse when the reference is %s and a version is pinned",
    (trackedRef) => {
      localStorage.setItem(
        "aquilla:parallel-bibles:versions", JSON.stringify(["BSB"]),
      )
      render(<ReferenceBibles trackedRef={trackedRef} />)
      expect(screen.getByText("Click a verse to read it in these versions.")).toBeInTheDocument()
      fireEvent.click(screen.getByRole("button", { name: "Add version" }))
      expect(screen.getByRole("textbox", {
        name: "Search Bible versions",
      })).toBeInTheDocument()
    },
  )

  // AQU-2996: the section is optional. With no version added it is one quiet
  // line and an Add button, whatever verse is open: nothing to set up first.
  it.each([null, "GEN 1:1"])("says it is optional when no version is added (reference %s)", (trackedRef) => {
    render(<ReferenceBibles trackedRef={trackedRef} />)
    expect(screen.getByText(
      "Optional. Add a published Bible to read it beside this verse.",
    )).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Add version" })).toBeInTheDocument()
    expect(fetchChapter).not.toHaveBeenCalled()
  })
})

// AQU-849 — a partner's parallel-resource pane went dead mid-demo and only a
// full page refresh brought it back. Every failure the pane can latch must be
// recoverable from inside the pane.
describe("ReferenceBibles failure recovery (AQU-849)", () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem("aquilla:parallel-bibles:versions", JSON.stringify(["BSB"]))
    fetchChapter.mockReset()
    fetchTranslations.mockReset().mockResolvedValue([])
  })

  it("retries a failed chapter lookup in place, without a reload", async () => {
    const { flattenHelloaoContent } = await import("@/lib/parsers/helloao")
    vi.mocked(flattenHelloaoContent).mockReturnValue("In the beginning")
    fetchChapter
      .mockRejectedValueOnce(new Error("Failed to fetch BSB/GEN/1 (503)"))
      .mockResolvedValueOnce(chapterResponse({ type: "verse", number: 1, content: [] }))

    render(<ReferenceBibles trackedRef="GEN 1:1" />)

    const retry = await screen.findByRole("button", { name: "Retry BSB" })
    expect(screen.getByText(/couldn.t reach the server/i)).toBeInTheDocument()

    fireEvent.click(retry)

    expect(await screen.findByText("In the beginning")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Retry BSB" })).not.toBeInTheDocument()
    expect(fetchChapter).toHaveBeenCalledTimes(2)
  })

  it("renders a version without that chapter as 'no text', not as an error", async () => {
    fetchChapter.mockRejectedValue(new HelloaoChapterNotFoundError("BSB/GEN/1"))

    render(<ReferenceBibles trackedRef="GEN 1:1" />)

    expect(
      await screen.findByText("No text for GEN 1:1 in this version."),
    ).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Retry BSB" })).not.toBeInTheDocument()
  })

  it("retries the translations list from the picker", async () => {
    fetchChapter.mockResolvedValue(chapterResponse())
    fetchTranslations
      .mockReset()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce([
        {
          id: "WEB",
          name: "World English Bible",
          englishName: "World English Bible",
          shortName: "WEB",
          language: "eng",
          languageName: "English",
          languageEnglishName: "English",
          textDirection: "ltr",
          licenseUrl: "",
          website: "",
          numberOfBooks: 66,
          totalNumberOfChapters: 1189,
          totalNumberOfVerses: 31102,
        },
      ])

    render(<ReferenceBibles trackedRef="GEN 1:1" />)
    fireEvent.click(screen.getByRole("button", { name: "Add version" }))

    const retry = await screen.findByRole("button", { name: "Retry loading versions" })
    expect(screen.getByText(/Failed to load: Couldn.t reach the server/)).toBeInTheDocument()

    fireEvent.click(retry)

    expect(await screen.findByText("World English Bible")).toBeInTheDocument()
  })

  it("keeps a render throw inside the pane and recovers on retry", async () => {
    // A malformed upstream payload is the class of bug that took the whole
    // workspace down: before AQU-849 the nearest boundary was AppShell's.
    fetchChapter.mockImplementation(() => {
      throw new Error("boom")
    })

    render(<ReferenceBibles trackedRef="GEN 1:1" />)

    expect(
      await screen.findByText(
        "This panel stopped responding. Retry to reload it — your work is untouched.",
      ),
    ).toBeInTheDocument()

    fetchChapter.mockReset().mockResolvedValue(chapterResponse())
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))

    await waitFor(() => expect(screen.getByText("Reference Bibles")).toBeInTheDocument())
  })
})

function translation(id: string, over: Partial<Awaited<ReturnType<typeof fetchHelloaoTranslations>>[number]>) {
  return {
    id, name: id, englishName: id, shortName: id, language: "eng", languageName: "English",
    languageEnglishName: "English", textDirection: "ltr", licenseUrl: "", website: "",
    numberOfBooks: 66, totalNumberOfChapters: 1189, totalNumberOfVerses: 31102, ...over,
  }
}

const CATALOGUE = [
  translation("BSB", { shortName: "BSB", englishName: "Berean Standard Bible", licenseUrl: "https://berean.bible/", website: "https://berean.bible/" }),
  translation("hbo_wlc", {
    shortName: "WLC", englishName: "Westminster Leningrad Codex Hebrew OT", language: "hbo", textDirection: "rtl",
    licenseUrl: "https://ebible.org/Scriptures/details.php?id=hboWLC", website: "https://ebible.org/Scriptures/details.php?id=hboWLC",
  }),
]

function verses(from: number, to: number, label: string) {
  return Array.from({ length: to - from + 1 }, (_, i) => ({
    type: "verse" as const, number: from + i, content: [`${label} ${from + i}`],
  }))
}

describe("ReferenceBibles — credits, right to left, numbering, defaults", () => {
  it("searches a catalogue whose entries leave out the language name", async () => {
    const { languageName: _a, languageEnglishName: _b, ...bare } = translation("XYZ", { englishName: "Bare entry" })
    fetchTranslations.mockReset().mockResolvedValue([bare, ...CATALOGUE])
    render(<ReferenceBibles trackedRef="GEN 1:1" />)
    fireEvent.click(screen.getByRole("button", { name: "Add version" }))
    fireEvent.change(await screen.findByRole("textbox", { name: "Search Bible versions" }), { target: { value: "hbo" } })
    expect(await screen.findByText("Westminster Leningrad Codex Hebrew OT")).toBeInTheDocument()
  })


  beforeEach(async () => {
    localStorage.clear()
    const { flattenHelloaoContent } = await import("@/lib/parsers/helloao")
    vi.mocked(flattenHelloaoContent).mockImplementation((content) => content.filter((c) => typeof c === "string").join(" "))
    fetchTranslations.mockReset().mockResolvedValue(CATALOGUE)
    fetchChapter.mockReset().mockImplementation(async (id, _book, chapter) =>
      id === "BSB" ? chapterResponse(...verses(1, 6, `BSB ${chapter}`)) : chapterResponse(...verses(1, 24, `WLC ${chapter}`)),
    )
  })

  it("lines English MAL 4:1 up with Hebrew MAL 3:19, right to left, with a credit under each version", async () => {
    render(<ReferenceBibles projectId="p1" projectDefaults={["BSB", "hbo_wlc"]} trackedRef="MAL 4:1" />)

    const hebrew = await screen.findByText("WLC 3 19")
    expect(fetchChapter).toHaveBeenCalledWith("hbo_wlc", "MAL", 3)
    expect(hebrew.getAttribute("dir")).toBe("rtl")
    expect(hebrew.getAttribute("lang")).toBe("hbo")
    expect(screen.getByText("Numbered MAL 3:19 in this version (MAL 4:1 in English).")).toBeInTheDocument()
    expect(await screen.findByText("BSB 4 1")).toBeInTheDocument()
    const credits = screen.getAllByTestId("version-credit").map((el) => el.textContent)
    expect(credits).toEqual(["Berean Standard Bible · License", "Westminster Leningrad Codex Hebrew OT · License"])
    expect(screen.getAllByTestId("version-credit")[1].querySelector("a")?.getAttribute("rel")).toBe("noopener noreferrer")
    expect(screen.getByText("Showing this project's default versions.")).toBeInTheDocument()
  })

  it("offsets a Hebrew psalm by its numbered title, read against the first version that has the psalm", async () => {
    fetchTranslations.mockReset().mockResolvedValue([translation("grc_sbl", { language: "grc" }), ...CATALOGUE])
    fetchChapter.mockReset().mockImplementation(async (id) => {
      if (id === "grc_sbl") throw new HelloaoChapterNotFoundError("grc_sbl/PSA/3")
      return id === "BSB"
        ? chapterResponse({ type: "hebrew_subtitle", content: ["A Psalm of David"] }, ...verses(1, 8, "BSB"))
        : chapterResponse(...verses(1, 9, "WLC"))
    })
    render(<ReferenceBibles projectDefaults={["grc_sbl", "BSB", "hbo_wlc"]} trackedRef="PSA 3:4" />)

    expect(await screen.findByText("WLC 5")).toBeInTheDocument()
    expect(screen.getByText("This version counts the psalm title as a verse, so its numbers run 1 ahead.")).toBeInTheDocument()
  })

  it("lets a lead save their own pins as the project defaults, and hides that from everyone else", async () => {
    localStorage.setItem("aquilla:parallel-bibles:p1:versions", JSON.stringify(["hbo_wlc", "BSB"]))
    const onSet = vi.fn().mockResolvedValue(true)
    const { rerender } = render(
      <ReferenceBibles projectId="p1" projectDefaults={["BSB"]} trackedRef="GEN 1:1" onSetProjectDefaults={onSet} />,
    )
    expect(screen.queryByRole("button", { name: "Make these the project defaults" })).toBeNull()
    expect(screen.getByRole("button", { name: "Use the project defaults" })).toBeInTheDocument()

    rerender(
      <ReferenceBibles projectId="p1" projectDefaults={["BSB"]} trackedRef="GEN 1:1" onSetProjectDefaults={onSet} canSetProjectDefaults />,
    )
    fireEvent.click(screen.getByRole("button", { name: "Make these the project defaults" }))
    await waitFor(() => expect(onSet).toHaveBeenCalledWith(["hbo_wlc", "BSB"]))
    // Saved: the lead now follows the defaults like everyone else.
    await waitFor(() => expect(localStorage.getItem("aquilla:parallel-bibles:p1:versions")).toBeNull())
  })
})
