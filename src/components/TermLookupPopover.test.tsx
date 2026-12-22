import { describe, it, expect, vi } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import { TermLookupPopover } from "./TermLookupPopover"
import type { Concept } from "@/lib/terminology/types"
import { TermAudioContext } from "@/components/terminology/term-audio-context"

function makeConcept(overrides: Partial<Concept> = {}): Concept {
  return {
    id: "c1",
    sourceTerm: "spirit",
    renderings: [
      { rendering: "Holy Spirit", status: "preferred" },
      { rendering: "Spirit", status: "admitted" },
      { rendering: "spook", status: "forbidden" },
    ],
    notes: "Theological term",
    status: "active",
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  }
}

const CONCEPTS: Concept[] = [makeConcept()]

describe("TermLookupPopover", () => {
  // ── No match — no popover wrapper ─────────────────────────────────────────

  it("renders children directly when no concepts match", () => {
    render(
      <TermLookupPopover
        sourceTerm="unrelated"
        concepts={CONCEPTS}
        onViewConcept={vi.fn()}
      >
        <span>hover me</span>
      </TermLookupPopover>,
    )
    expect(screen.getByText("hover me")).toBeInTheDocument()
    // No popover trigger
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()
  })

  // ── Draft concepts excluded ────────────────────────────────────────────────

  it("does not show popover for draft concepts", () => {
    const draftConcept = makeConcept({ status: "draft" })
    render(
      <TermLookupPopover
        sourceTerm="spirit"
        concepts={[draftConcept]}
        onViewConcept={vi.fn()}
      >
        <span>hover me</span>
      </TermLookupPopover>,
    )
    // Draft concepts produce no popover (children rendered directly)
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()
  })

  // ── Preferred/admitted renderings shown ───────────────────────────────────

  it("renders preferred and admitted renderings", () => {
    render(
      <TermLookupPopover
        sourceTerm="spirit"
        concepts={CONCEPTS}
        onViewConcept={vi.fn()}
      >
        <span>spirit</span>
      </TermLookupPopover>,
    )
    // Open popover by clicking trigger
    const trigger = screen.getByText("spirit")
    fireEvent.click(trigger)

    expect(screen.getByText("Holy Spirit")).toBeInTheDocument()
    expect(screen.getByText("Spirit")).toBeInTheDocument()
    expect(screen.getByText("spook")).toBeInTheDocument()
  })

  it.each(["spirit;", "spirit,"])(
    "opens when the highlighted token includes punctuation: %s",
    (sourceTerm) => {
      render(
        <TermLookupPopover
          sourceTerm={sourceTerm}
          concepts={CONCEPTS}
          onViewConcept={vi.fn()}
        >
          <span>{sourceTerm}</span>
        </TermLookupPopover>,
      )

      fireEvent.click(screen.getByText(sourceTerm))
      expect(screen.getByText("Holy Spirit")).toBeInTheDocument()
    },
  )

  // ── Status labels ─────────────────────────────────────────────────────────

  it("shows correct status labels (required / alternate / forbidden)", () => {
    // Consolidated onto the shared terminology.status.* vocabulary (AQU-832,
    // WS-16): TermLookupPopover used to say "avoid" for forbidden while the
    // other five status-label call sites said "forbidden" — reconciled to the
    // 5-of-6 majority (also what the underlying RenderingStatus id itself is).
    render(
      <TermLookupPopover
        sourceTerm="spirit"
        concepts={CONCEPTS}
        onViewConcept={vi.fn()}
      >
        <span>spirit</span>
      </TermLookupPopover>,
    )
    fireEvent.click(screen.getByText("spirit"))

    expect(screen.getByText("required")).toBeInTheDocument()
    expect(screen.getByText("alternate")).toBeInTheDocument()
    expect(screen.getByText("forbidden")).toBeInTheDocument()
  })

  // ── Terminology entry navigation ─────────────────────────────────────────

  it("shows one terminology-entry action instead of rendering Apply buttons", () => {
    render(
      <TermLookupPopover
        sourceTerm="spirit"
        concepts={CONCEPTS}
        onViewConcept={vi.fn()}
      >
        <span>spirit</span>
      </TermLookupPopover>,
    )
    fireEvent.click(screen.getByText("spirit"))

    expect(screen.queryByRole("button", { name: /Apply rendering/i })).not.toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: /Go to Terminology page.*spirit/i }),
    ).toBeInTheDocument()
  })

  it("opens the matching concept when the terminology action is clicked", () => {
    const onViewConcept = vi.fn()
    render(
      <TermLookupPopover
        sourceTerm="spirit"
        concepts={CONCEPTS}
        onViewConcept={onViewConcept}
      >
        <span>spirit</span>
      </TermLookupPopover>,
    )
    fireEvent.click(screen.getByText("spirit"))

    fireEvent.click(
      screen.getByRole("button", { name: /Go to Terminology page.*spirit/i }),
    )
    expect(onViewConcept).toHaveBeenCalledWith("c1")
  })

  it("shows a subscribed termbase's concept without the terminology action (AQU-1721)", () => {
    // The concept belongs to another project's termbase. This project's
    // Terminology page neither lists nor edits it, so the action would lead
    // nowhere — and an edit made there would never reach the owner.
    const onViewConcept = vi.fn()
    const concepts: Concept[] = [
      makeConcept({ id: "own", notes: "Own note" }),
      makeConcept({ id: "upstream", notes: "Org note", termbaseProjectId: "org-termbase" }),
    ]
    render(
      <TermLookupPopover sourceTerm="spirit" concepts={concepts} onViewConcept={onViewConcept}>
        <span>spirit</span>
      </TermLookupPopover>,
    )
    fireEvent.click(screen.getByText("spirit"))

    expect(screen.getByText("Own note")).toBeInTheDocument()
    expect(screen.getByText("Org note")).toBeInTheDocument()
    const actions = screen.getAllByRole("button", { name: /Go to Terminology page/i })
    expect(actions).toHaveLength(1)
    fireEvent.click(actions[0]!)
    expect(onViewConcept).toHaveBeenCalledWith("own")
  })

  // ── Pronunciation ─────────────────────────────────────────────────────────

  it("offers the pronunciation where a voice actor meets the term, subscribed terms included", async () => {
    // AQU-2825: a subscribed termbase's clip lives in THAT project's storage,
    // so this project's token alone cannot name it. The read sends the
    // subscription alongside the token instead, and the voice actor hears the
    // Greek term either way — which is the whole point of the clip.
    const pronunciation = { phonetic: "SPIR-it", audioId: "0198abc1-2345-7def-89ab-0123456789ab.wav" }
    const concepts: Concept[] = [
      makeConcept({ id: "own", pronunciation }),
      makeConcept({ id: "upstream", termbaseProjectId: "org-termbase", pronunciation }),
    ]
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "audio/wav" } }),
    )
    vi.stubGlobal("fetch", fetchMock)
    try {
      render(
        <TermAudioContext.Provider value={{ projectId: "p1", getToken: async () => "jwt" }}>
          <TermLookupPopover sourceTerm="spirit" concepts={concepts}>
            <span>spirit</span>
          </TermLookupPopover>
        </TermAudioContext.Provider>,
      )
      fireEvent.click(screen.getByText("spirit"))

      expect(screen.getAllByText("SPIR-it")).toHaveLength(2)
      const play = screen.getAllByRole("button", { name: "Play the pronunciation of spirit" })
      expect(play).toHaveLength(2)

      // The project's own clip: its own project in the path, no subscription.
      fireEvent.click(play[0])
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
      expect(fetchMock.mock.calls[0][0]).toContain("/api/v1/projects/p1/term-audio/")
      expect(fetchMock.mock.calls[0][0]).not.toContain("subscriberProjectId")

      // The subscribed one: the TERMBASE in the path, this project named as the
      // subscriber, and still this project's token.
      fireEvent.click(play[1])
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
      expect(fetchMock.mock.calls[1][0]).toContain(
        "/api/v1/projects/org-termbase/term-audio/0198abc1-2345-7def-89ab-0123456789ab.wav",
      )
      expect(fetchMock.mock.calls[1][0]).toContain("subscriberProjectId=p1")
      expect(fetchMock.mock.calls[1][1]).toMatchObject({ headers: { Authorization: "Bearer jwt" } })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("shows no pronunciation row for a term that has none", () => {
    render(
      <TermLookupPopover sourceTerm="spirit" concepts={CONCEPTS}>
        <span>spirit</span>
      </TermLookupPopover>,
    )
    fireEvent.click(screen.getByText("spirit"))
    expect(screen.queryByTestId("term-lookup-pronunciation")).toBeNull()
  })

  // ── Notes displayed ────────────────────────────────────────────────────────

  it("shows concept notes when present", () => {
    render(
      <TermLookupPopover
        sourceTerm="spirit"
        concepts={CONCEPTS}
        onViewConcept={vi.fn()}
      >
        <span>spirit</span>
      </TermLookupPopover>,
    )
    fireEvent.click(screen.getByText("spirit"))
    expect(screen.getByText("Theological term")).toBeInTheDocument()
  })

  // ── Multiple matching concepts ────────────────────────────────────────────

  it("shows all matching active concepts for polysemous tokens", () => {
    const concepts: Concept[] = [
      makeConcept({ id: "c1", sourceTerm: "spirit", notes: "Note A" }),
      makeConcept({
        id: "c2",
        sourceTerm: "spirit of the law",
        renderings: [{ rendering: "tenor", status: "preferred" }],
        notes: "Note B",
      }),
    ]
    render(
      <TermLookupPopover
        sourceTerm="spirit"
        concepts={concepts}
        onViewConcept={vi.fn()}
      >
        <span>spirit</span>
      </TermLookupPopover>,
    )
    fireEvent.click(screen.getByText("spirit"))

    expect(screen.getByText("Note A")).toBeInTheDocument()
    expect(screen.getByText("Note B")).toBeInTheDocument()
    expect(
      screen.getAllByRole("button", { name: /Go to Terminology page/i }),
    ).toHaveLength(2)
  })
})
