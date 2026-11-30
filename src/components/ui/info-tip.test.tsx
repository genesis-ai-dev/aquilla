// AQU-2585: inside a menu the (i) keeps Enter and Space, so the menu's own
// keys cannot cancel them; anywhere else the keys go on as before (Space still
// stops a Station recording wherever the focus is).
import { describe, expect, it, vi } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { InfoToggle } from "./info-tip"

function wrapped(role?: string) {
  const parentKey = vi.fn()
  render(
    <div role={role} onKeyDown={parentKey}>
      <InfoToggle open={false} onToggle={() => {}} label="About it" controls="about-it" />
    </div>,
  )
  return parentKey
}

describe("InfoToggle keys", () => {
  it("keeps Enter and Space from a menu", () => {
    const parentKey = wrapped("menu")
    const info = screen.getByRole("button", { name: "About it" })
    fireEvent.keyDown(info, { key: "Enter" })
    fireEvent.keyDown(info, { key: " " })
    expect(parentKey).not.toHaveBeenCalled()
  })

  it("lets Enter and Space go on outside a menu", () => {
    const parentKey = wrapped()
    const info = screen.getByRole("button", { name: "About it" })
    fireEvent.keyDown(info, { key: "Enter" })
    fireEvent.keyDown(info, { key: " " })
    expect(parentKey).toHaveBeenCalledTimes(2)
  })
})
