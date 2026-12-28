import { describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import { useTakeDeselected } from "./useTakeDeselected"

describe("useTakeDeselected (AQU-2811)", () => {
  it("fires once when the selected take is dropped, not on mount or on select", () => {
    const cb = vi.fn()
    const { rerender } = renderHook(({ has }) => useTakeDeselected(has, cb), { initialProps: { has: false } })
    expect(cb).not.toHaveBeenCalled()
    rerender({ has: true })
    expect(cb).not.toHaveBeenCalled()
    rerender({ has: false })
    expect(cb).toHaveBeenCalledTimes(1)
    rerender({ has: false })
    expect(cb).toHaveBeenCalledTimes(1)
  })
  it("does not fire when it mounts with a take already selected", () => {
    const cb = vi.fn()
    renderHook(() => useTakeDeselected(true, cb))
    expect(cb).not.toHaveBeenCalled()
  })
})
