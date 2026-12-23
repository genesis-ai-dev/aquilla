import { afterEach, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import "@/test-utils/all-catalogs"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { LOCALE_STORAGE_KEY } from "@/lib/i18n/store"
import { ImportResultPanel } from "./ImportResultPanel"

afterEach(() => {
  window.localStorage.clear()
  vi.unstubAllGlobals()
})

// AQU-3025: Arabic sentences carry invisible bidi isolates around their values.
// The copied report is pasted into other tools, which must not receive them.
it("copies the Arabic report without bidi isolates", async () => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, "ar")
  const writeText = vi.fn(async (_text: string) => {})
  vi.stubGlobal("navigator", { language: "ar", clipboard: { writeText } })
  render(
    <I18nProvider>
      <ImportResultPanel importedCount={3} skipped={[{ book: "GEN", reason: "\u206801_GEN.usfm\u2069 فارغ." }]} onDismiss={() => {}} />
    </I18nProvider>,
  )
  fireEvent.click(screen.getAllByRole("button")[0])
  await waitFor(() => expect(writeText).toHaveBeenCalled())
  const text = writeText.mock.calls[0][0]
  expect(text).toContain("اكتمل الاستيراد")
  expect(text).toContain("01_GEN.usfm")
  expect(text).not.toMatch(/[\u2068\u2069]/)
})
