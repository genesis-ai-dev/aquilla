// AQU-2265: a link carrying `?highlight=<id>` points one setting out on the
// page it opens. (This was covered through the "This setting moved" note until
// the notes expired; the highlight is general and stays.)
import { describe, it, expect } from "vitest"
import { render } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { SettingHighlighter } from "./useSettingHighlight"
import { settingHighlightHref } from "@/lib/settings/setting-highlight"

describe("useSettingHighlight", () => {
  it("highlights the setting a link asked for, on arrival", () => {
    const href = settingHighlightHref("/preferences", "pref-x")
    expect(href).toBe("/preferences?highlight=pref-x")
    render(
      <MemoryRouter initialEntries={[href]}>
        <SettingHighlighter />
        <div id="pref-x">the setting</div>
        <div id="pref-y">another setting</div>
      </MemoryRouter>,
    )
    expect(document.getElementById("pref-x")?.hasAttribute("data-setting-highlight")).toBe(true)
    expect(document.getElementById("pref-y")?.hasAttribute("data-setting-highlight")).toBe(false)
  })
})
