import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import {
  BlockingLoadingOverlay,
  LoadingOverlay,
  LoadingPanel,
  LoadingTemplate,
} from "@/components/ui/loading-overlay"

describe("LoadingOverlay", () => {
  // AQU-637: the route/chunk-transition loading state must be an accessible,
  // animated overlay — not bland "Loading…" text — so the wait reads clearly
  // and is discoverable in the accessibility tree.
  it("exposes an accessible, busy loading status", () => {
    render(<LoadingOverlay />)

    const status = screen.getByRole("status", { name: "Loading" })
    expect(status).toHaveAttribute("aria-busy", "true")
  })

  it("types its label with the shared blinking cursor after it (visible motion)", () => {
    const { container } = render(<LoadingOverlay />)

    // No pill and no spinner: the body's own cursor prints the label.
    expect(container.querySelector("[data-slot='spinner']")).toBeNull()
    const labelled = screen.getByText("Loading…").parentElement!
    const cursor = labelled.querySelector("[data-slot='loading-cursor']")
    expect(cursor).not.toBeNull()
    expect(cursor).toHaveClass("animate-cursor-blink")
    expect(cursor).toHaveClass("motion-reduce:animate-none")
    expect(screen.getByTestId("loading-neutral-template")).toBeInTheDocument()
  })

  it("supports a custom label", () => {
    render(<LoadingOverlay label="Opening project" />)

    expect(
      screen.getByRole("status", { name: "Opening project" }),
    ).toBeInTheDocument()
  })

  it("shows one loading line for the whole screen, with a quiet sidebar and header", () => {
    render(<LoadingOverlay label="Loading project" />)

    const frame = screen.getByTestId("loading-neutral-template")
    expect(frame.querySelectorAll("[data-slot='loading-cursor']")).toHaveLength(1)
    expect(frame.textContent).toBe("Loading project…")
  })

  it("puts the line at the same spot and size in every page-level state", () => {
    const lines = [<LoadingOverlay />, <LoadingPanel />, <LoadingTemplate />, <BlockingLoadingOverlay />].map((ui) => {
      const { baseElement, unmount } = render(ui)
      const line = baseElement.querySelector("[data-slot='loading-line']")!.className
      unmount()
      return line
    })
    expect(new Set(lines).size).toBe(1)
  })

  it("never doubles the dots of a label that already has them", () => {
    render(<LoadingPanel label="Loading…" />)

    expect(screen.getByRole("status", { name: "Loading" })).toHaveTextContent(/^Loading…$/)
  })

  it("provides a value-free fallback for major panels", () => {
    render(<LoadingPanel label="Loading terminology" />)

    expect(
      screen.getByRole("status", { name: "Loading terminology" }),
    ).toBeInTheDocument()
    expect(screen.getByText("Loading terminology…")).toBeInTheDocument()
  })
})

describe("BlockingLoadingOverlay (AQU-737)", () => {
  // WHY: while a route transition is in flight, the whole display area must be
  // covered so no other control can be activated — unlike LoadingTemplate's
  // scrim, which is pointer-transparent because its template is already inert.
  it("portals a viewport-covering, input-swallowing busy status to <body>", () => {
    const { container } = render(
      <div>
        <BlockingLoadingOverlay label="Opening project" />
      </div>,
    )

    const status = screen.getByRole("status", { name: "Opening project" })
    expect(status).toHaveAttribute("aria-busy", "true")
    // Portaled out of the render tree so no ancestor stacking context or
    // overflow clip can trap it below other controls.
    expect(container.contains(status)).toBe(false)
    expect(status.parentElement).toBe(document.body)
    // Fixed full-viewport layer with NO pointer-events-none: the layer itself
    // must swallow clicks aimed at controls beneath it. Loading is shown by
    // the labelled cursor, not a wait cursor.
    expect(status).toHaveClass("fixed", "inset-0")
    expect(status.className).not.toContain("pointer-events-none")
    expect(status.className).not.toContain("cursor-wait")
  })

  it("prints the label with the cursor after it, no pill", () => {
    render(<BlockingLoadingOverlay label="Opening project" />)

    const status = screen.getByRole("status", { name: "Opening project" })
    expect(status.querySelector("[data-slot='spinner']")).toBeNull()
    expect(status.querySelector("[data-slot='loading-cursor']")).not.toBeNull()
    expect(screen.getByText("Opening project…")).toBeInTheDocument()
  })

  // It used to print in the window's corner, over the page being left.
  it("empties the main card and draws the line there, not over the page", () => {
    const card = document.createElement("div")
    card.dataset.slot = "app-shell-main"
    card.getBoundingClientRect = () => ({ top: 52, left: 240, width: 900, height: 700 }) as DOMRect
    document.body.appendChild(card)
    try {
      render(<BlockingLoadingOverlay label="Opening project" />)
      const cover = screen.getByText("Opening project…").closest<HTMLElement>(".bg-background")!
      expect(cover.style).toMatchObject({ top: "52px", left: "240px", width: "900px", height: "700px" })
    } finally {
      card.remove()
    }
  })

  // AQU-1332: the scrim only blocks the pointer. React keeps the source screen
  // mounted during the transition, so without this its controls stayed reachable
  // by keyboard, screen readers, and DOM-driven agents — a page of live-looking
  // buttons that do nothing, which an agent reads as a dead end. Every input
  // path must see the same picture: one busy status, no reachable controls.
  it("makes everything else in <body> inert for its lifetime, then restores it", () => {
    const { container, unmount } = render(
      <div>
        <button type="button">Open project</button>
        <BlockingLoadingOverlay label="Opening project" />
      </div>,
    )

    const status = screen.getByRole("status", { name: "Opening project" })
    expect(container).toHaveAttribute("inert")
    expect(status).not.toHaveAttribute("inert")
    // Inert subtrees are excluded from the accessibility tree and from focus
    // (happy-dom's role queries don't model that, so assert the attribute the
    // browser acts on).
    expect(screen.getByRole("button", { name: "Open project" }).closest("[inert]")).toBe(container)

    unmount()
    expect(container).not.toHaveAttribute("inert")
  })

  it("leaves a sibling that was already inert alone on unmount", () => {
    const other = document.createElement("div")
    other.setAttribute("inert", "")
    document.body.appendChild(other)
    try {
      const { unmount } = render(<BlockingLoadingOverlay label="Opening project" />)
      unmount()
      expect(other).toHaveAttribute("inert")
    } finally {
      other.remove()
    }
  })
})
