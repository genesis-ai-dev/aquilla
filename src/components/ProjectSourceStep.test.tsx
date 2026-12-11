import { afterEach, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { ProjectSourceStep } from "./ProjectSourceStep"

afterEach(() => vi.unstubAllGlobals())

it("opens the desktop folder workspace without a session or an organization", () => {
  vi.stubGlobal("__TAURI__", {})
  const onLeave = vi.fn()
  render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<ProjectSourceStep onPick={vi.fn()} onLeave={onLeave} />} />
        <Route path="/this-computer" element={<h1>Local folders</h1>} />
      </Routes>
    </MemoryRouter>,
  )
  fireEvent.click(screen.getByRole("button", { name: /This computer/ }))
  expect(onLeave).toHaveBeenCalledOnce()
  expect(screen.getByRole("heading", { name: "Local folders" })).toBeVisible()
})
