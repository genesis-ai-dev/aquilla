/**
 * AQU-2874: the formatting menu a focused cell carries in its action rail.
 *
 * Bold and italic used to live only in the selection bubble, so they existed
 * only while text was selected — and never at all in an InDesign file, where
 * the bubble is not mounted. The contract here: the menu's buttons apply a
 * mark at a collapsed caret (for what is typed next) as well as over a
 * selection, they draw the marks that are actually live, and an IDML cell gets
 * an explanation in their place rather than an empty menu.
 *
 * The AQU-2654 half of the contract — no per-keystroke render — is structural:
 * nothing in here subscribes to the editor until the menu is opened
 * ("closed is unmounted", decision 0013), which the last test pins.
 *
 * UI-only: covered here in RTL, no smoke spec (AGENTS.md testing rule 3).
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { Editor } from "@tiptap/core"
import StarterKit from "@tiptap/starter-kit"
import Underline from "@tiptap/extension-underline"
import { CellFormattingMenu } from "./CellFormattingMenu"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { TooltipProvider } from "@/components/ui/tooltip"

let editor: Editor | null = null

function makeEditor() {
  editor = new Editor({
    element: document.body.appendChild(document.createElement("div")),
    extensions: [StarterKit, Underline],
    content: "<p>hello</p>",
  })
  return editor
}

function mount(options?: {
  editor?: Editor | null
  styleSegmentsOnly?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const instance = options && "editor" in options ? options.editor ?? null : makeEditor()
  render(
    <I18nProvider>
      <TooltipProvider>
        <CellFormattingMenu
          getEditor={() => instance}
          styleSegmentsOnly={options?.styleSegmentsOnly}
          open={options?.open ?? true}
          onOpenChange={options?.onOpenChange ?? (() => {})}
        />
      </TooltipProvider>
    </I18nProvider>,
  )
  return instance
}

afterEach(() => {
  cleanup()
  editor?.destroy()
  editor = null
})

const menu = () => screen.getByTestId("cell-formatting-menu")
const button = (name: string) =>
  menu().querySelector(`button[aria-label='${name}']`) as HTMLElement

describe("CellFormattingMenu (AQU-2874)", () => {
  it("names itself for a screen reader and opens on click", async () => {
    const onOpenChange = vi.fn()
    mount({ open: false, onOpenChange })
    const trigger = screen.getByRole("button", { name: "Formatting" })
    act(() => { fireEvent.click(trigger) })
    expect(onOpenChange).toHaveBeenCalled()
    expect(onOpenChange.mock.calls[0]?.[0]).toBe(true)
  })

  it("applies bold at a collapsed caret, for what is typed next", async () => {
    const instance = mount() as Editor
    await screen.findByTestId("cell-formatting-menu")
    act(() => { instance.commands.setTextSelection(3) })
    expect(button("Bold").getAttribute("aria-pressed")).toBe("false")

    act(() => { fireEvent.click(button("Bold")) })
    // The regression this fixes: with no selection there was no way to turn
    // bold ON at all — the bubble that held the button was not mounted.
    expect(instance.isActive("bold")).toBe(true)
    expect(button("Bold").getAttribute("aria-pressed")).toBe("true")

    act(() => { instance.commands.insertContent("gras") })
    expect(instance.getHTML()).toContain("<strong>gras</strong>")
  })

  it("marks a selection and follows the marks that are live on it", async () => {
    const instance = mount() as Editor
    await screen.findByTestId("cell-formatting-menu")
    act(() => { instance.commands.setTextSelection({ from: 1, to: 6 }) })

    act(() => { fireEvent.click(button("Italic")) })
    expect(instance.getHTML()).toContain("<em>hello</em>")
    expect(button("Italic").getAttribute("aria-pressed")).toBe("true")
    expect(button("Bold").getAttribute("aria-pressed")).toBe("false")

    // A mark toggled from the keyboard reaches the buttons too.
    act(() => { instance.chain().toggleUnderline().run() })
    expect(button("Underline").getAttribute("aria-pressed")).toBe("true")
  })

  it("explains an IDML cell instead of offering marks it could not apply", async () => {
    mount({ styleSegmentsOnly: true })
    const content = (await screen.findByTestId("cell-formatting-menu")).textContent ?? ""
    expect(content).toContain("style segments")
    // The exact name of the view option the user has to switch on.
    expect(content).toContain("Visible style segments")
    expect(menu().querySelector("button[aria-label='Bold']")).toBeNull()
  })

  it("says what to do when there is no live editor to format", async () => {
    mount({ editor: null })
    const content = (await screen.findByTestId("cell-formatting-menu")).textContent ?? ""
    expect(content).toContain("Click into the text first.")
  })

  it("subscribes to the editor only while it is open", async () => {
    const instance = makeEditor()
    const getEditor = vi.fn(() => instance)
    render(
      <I18nProvider>
        <TooltipProvider>
          <CellFormattingMenu getEditor={getEditor} open={false} onOpenChange={() => {}} />
        </TooltipProvider>
      </I18nProvider>,
    )
    act(() => { instance.commands.insertContent("typing") })
    // Closed is unmounted (decision 0013): nothing read the editor, so typing
    // in the cell cannot render the rail.
    expect(getEditor).not.toHaveBeenCalled()
    expect(screen.queryByTestId("cell-formatting-menu")).toBeNull()
  })
})
