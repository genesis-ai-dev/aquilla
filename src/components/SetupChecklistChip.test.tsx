import { describe, it, expect, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import { SetupChecklistChip } from "./SetupChecklistChip"

describe("SetupChecklistChip", () => {
  it("shows progress until dismissed, and reopens the checklist on click either way", () => {
    const onOpenChecklist = vi.fn()
    const props = { tooltipOpen: false, completedCount: 2, totalCount: 5, onTooltipClose: vi.fn(), onOpenChecklist }
    const { rerender } = render(<SetupChecklistChip {...props} dismissed={false} />)
    // The "n/N" run is wrapped in bidi isolates (AQU-511).
    const chip = screen.getByRole("button", { name: /Setup:/ })
    expect(chip.textContent).toContain("\u20682/5\u2069")
    fireEvent.click(chip)
    expect(onOpenChecklist).toHaveBeenCalledTimes(1)

    rerender(<SetupChecklistChip {...props} dismissed />)
    const dimmed = screen.getByRole("button", { name: "Setup" })
    expect(dimmed.textContent).not.toContain("2/5")
    fireEvent.click(dimmed)
    expect(onOpenChecklist).toHaveBeenCalledTimes(2)
  })
})
