import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { SuggestionBanner } from "./SuggestionBanner"

// The words around the counts used to be English beside a translated ending.
vi.mock("@/lib/i18n/I18nProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/i18n/I18nProvider")>()),
  useT: () => (key: string, vars?: Record<string, unknown>) =>
    `⟦${key}${vars ? ` ${Object.values(vars).join(" ")}` : ""}⟧`,
}))

describe("SuggestionBanner", () => {
  it("asks its question in one catalog message that holds the translated counts", () => {
    render(
      <SuggestionBanner
        suggestions={[
          { fileId: "a", currentName: "GEN", suggestedName: "Genesis", source: "bible-book" },
          { fileId: "b", currentName: "s1e1", suggestedName: "Season 1", source: "season-episode" },
        ]}
        onApply={() => {}}
        onDismiss={() => {}}
      />,
    )
    expect(screen.getByText(/^⟦agent\.rename\.banner ⟦agent\.rename\.bibleBooks 1⟧.*⟦agent\.rename\.episodes 1⟧⟧$/)).toBeInTheDocument()
  })
})
