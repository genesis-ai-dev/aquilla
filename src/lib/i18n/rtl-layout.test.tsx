// AQU-3025. Arabic and Urdu mirror the page, but components that measure,
// answer arrow keys or draw a direction do not mirror by themselves. These
// are the shared pieces that went wrong: if one breaks, every screen does.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { useState } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import "@/test-utils/all-catalogs"
import { CellExpansion } from "@/components/CellExpansion"
import { ChatMarkdown } from "@/components/chat/ChatMarkdown"
import { ProductTour } from "@/components/onboarding/ProductTour"
import { Input } from "@/components/ui/input"
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { I18nProvider } from "./I18nProvider"
import { LOCALE_STORAGE_KEY } from "./store"

function renderIn(locale: "en" | "ar", ui: ReactNode) {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, locale)
  return render(<I18nProvider>{ui}</I18nProvider>)
}

function clear() {
  window.localStorage.clear()
  document.documentElement.removeAttribute("dir")
  document.documentElement.removeAttribute("lang")
}
beforeEach(clear)
afterEach(clear)

describe.each([
  { locale: "en", forward: "ArrowRight", start: "left", end: "right" },
  { locale: "ar", forward: "ArrowLeft", start: "right", end: "left" },
] as const)("shared components in $locale", ({ locale, forward, start, end }) => {
  it("moves to the next tab with the arrow key that points at it", async () => {
    renderIn(locale, (
      <Tabs defaultValue="one">
        <TabsList>
          <TabsTrigger value="one">one</TabsTrigger>
          <TabsTrigger value="two">two</TabsTrigger>
          <TabsTrigger value="three">three</TabsTrigger>
        </TabsList>
      </Tabs>
    ))
    act(() => screen.getByRole("tab", { name: "one" }).focus())
    fireEvent.keyDown(screen.getByRole("tab", { name: "one" }), { key: forward })
    await waitFor(() => expect(screen.getByRole("tab", { name: "two" })).toHaveFocus())
  })

  it("does the same in the cell detail tabs, which handle their own keys", () => {
    function Detail() {
      const [tab, setTab] = useState("one")
      const tabs = ["one", "two", "three"].map((value) => ({
        value, icon: null, label: value, renderContent: () => <p>{value} body</p>,
      }))
      return <CellExpansion open tab={tab} onTabChange={setTab} tabs={tabs} />
    }
    renderIn(locale, <Detail />)
    fireEvent.keyDown(screen.getByRole("tab", { name: /one/ }), { key: forward })
    expect(screen.getByText("two body")).toBeInTheDocument()
  })

  it("walks the product tour forward with the arrow key that points at Next", () => {
    const onClose = vi.fn()
    renderIn(locale, <ProductTour open onClose={onClose} />)
    const press = (key: string) => {
      for (let i = 0; i < 30; i++) fireEvent.keyDown(window, { key })
    }
    // Going back stops at the first step; only going forward reaches the end.
    press(forward === "ArrowRight" ? "ArrowLeft" : "ArrowRight")
    expect(onClose).not.toHaveBeenCalled()
    press(forward)
    expect(onClose).toHaveBeenCalled()
  })

  it.each([["start", start], ["end", end]] as const)("opens a %s sheet from the %s", (side, drawn) => {
    renderIn(locale, (
      <Sheet open>
        <SheetContent side={side}><SheetTitle>panel</SheetTitle></SheetContent>
      </Sheet>
    ))
    expect(screen.getByRole("dialog")).toHaveAttribute("data-side", drawn)
  })
})

describe("text that has its own direction", () => {
  it("types addresses left to right, and leaves other fields to the interface", () => {
    render(<><Input type="url" aria-label="url" /><Input type="email" aria-label="email" /><Input aria-label="name" /></>)
    expect(screen.getByLabelText("url")).toHaveAttribute("dir", "ltr")
    expect(screen.getByLabelText("email")).toHaveAttribute("dir", "ltr")
    expect(screen.getByLabelText("name")).not.toHaveAttribute("dir")
  })

  it("keeps a security code left to right, so 123456 never reads 654321", () => {
    const { container } = render(
      <InputOTP maxLength={2}><InputOTPGroup><InputOTPSlot index={0} /><InputOTPSlot index={1} /></InputOTPGroup></InputOTP>,
    )
    // On the box around the slots: it has to beat the direction of the page.
    const slots = container.querySelector('[data-slot="input-otp-group"]')
    expect(slots?.closest(".cn-input-otp")).toHaveClass("[direction:ltr]")
  })

  it("gives each block of a chat reply its own direction, once", () => {
    // A loose list wraps its items in paragraphs. "auto" ignores text in a
    // nested element that has a dir, so a dir on those would undo the list's.
    const { container } = render(<ChatMarkdown content={"Hello\n\n- مرحبا\n\n- سلام"} />)
    expect([...container.querySelectorAll("[dir]")].map((el) => el.tagName)).toEqual(["P", "UL"])
  })
})

describe("src/components/ui classes", () => {
  const sources = import.meta.glob<string>("../../components/ui/*.tsx", {
    query: "?raw", import: "default", eager: true,
  })
  const files = Object.keys(sources).filter((file) => !file.includes(".test."))

  it("uses logical spacing, so page titles and rows keep their inset when mirrored", () => {
    const physical = /(?<![\w-])-?(?:pl|pr|ml|mr)-[\w.[]+|(?<![\w-])text-(?:left|right)\b/g
    const found = files.flatMap((file) =>
      sources[file].split("\n")
        // A name with its own direction is lined up with the interface by hand.
        .filter((line) => !line.includes("[[dir=rtl]_&]:text-right"))
        .flatMap((line) => (line.match(physical) ?? []).map((cls) => `${file}: ${cls}`)))
    expect(files.length).toBeGreaterThan(0)
    expect(found).toEqual([])
  })

  it("slides the switch thumb toward the end of its track in both directions", () => {
    const source = sources["../../components/ui/switch.tsx"]
    for (const size of ["default", "sm"]) {
      const on = `group-data-[size=${size}]/switch:data-checked:`
      expect(source).toContain(` ${on}translate-x-`)
      expect(source).toContain(` rtl:${on}-translate-x-`)
    }
  })
})
