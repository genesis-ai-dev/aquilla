import { useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import "@/test-utils/all-catalogs"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { LOCALE_STORAGE_KEY } from "@/lib/i18n/store"
import { DatePicker, dateToDeadlineString } from "./date-picker"

function Field({ onChange, initial }: { onChange: (iso: string | undefined) => void; initial?: Date }) {
  const [value, setValue] = useState<Date | undefined>(initial)
  return (
    <DatePicker
      id="due"
      value={value}
      onChange={(date) => {
        setValue(date)
        onChange(date && dateToDeadlineString(date))
      }}
    />
  )
}

const input = () => screen.getByRole<HTMLInputElement>("textbox")

describe("DatePicker", () => {
  afterEach(() => localStorage.clear())

  it("reports a numbers-only date instead of saving a guess, and keeps the old date", () => {
    const onChange = vi.fn()
    render(<Field onChange={onChange} initial={new Date(2026, 0, 5)} />)
    fireEvent.change(input(), { target: { value: "03/04/2026" } })
    expect(onChange).not.toHaveBeenCalled()
    expect(input()).toHaveAttribute("aria-invalid", "true")
    expect(screen.getByRole("alert")).toHaveTextContent(input().placeholder)
  })

  it("accepts its own example and does not rewrite the text while the user types", () => {
    const onChange = vi.fn()
    render(<Field onChange={onChange} />)
    fireEvent.change(input(), { target: { value: input().placeholder } })
    expect(onChange).toHaveBeenLastCalledWith("2025-06-01")

    fireEvent.change(input(), { target: { value: "jun 7 2025" } })
    expect(onChange).toHaveBeenLastCalledWith("2025-06-07")
    expect(input().value).toBe("jun 7 2025")
    fireEvent.blur(input())
    expect(input().value).toBe("June 07, 2025")
  })

  it("does not save the first digit of a day typed last", () => {
    const onChange = vi.fn()
    render(<Field onChange={onChange} />)
    fireEvent.change(input(), { target: { value: "2026-07-1" } })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(input(), { target: { value: "2026-07-15" } })
    expect(onChange).toHaveBeenCalledExactlyOnceWith("2026-07-15")
  })

  it("shows the example, the field and the calendar in the app language", async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, "fr")
    render(
      <I18nProvider>
        <Field onChange={() => {}} initial={new Date(2026, 6, 3)} />
      </I18nProvider>,
    )
    expect(input().value).toBe("03 juillet 2026")
    expect(input().placeholder).toBe("01 juin 2025")
    fireEvent.click(screen.getAllByRole("button")[0])
    expect(await screen.findByRole("button", { name: /vendredi 3 juillet 2026/ })).toBeInTheDocument()
  })
})
