import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { CellHealthTab } from "./CellHealthTab"

describe("CellHealthTab", () => {
  it("renders project-based consistency and naturalness sub-scores and plain-language signals", () => {
    render(
      <CellHealthTab
        point={{
          id: "c1",
          stage: "automatic",
          rawScore: 54,
          smoothedScore: 62,
          evidenceWeight: 1,
        }}
        healthValue={54}
        smoothedHealthValue={62}
        cellNeedsAttention
        infractionCount={0}
        breakdown={{
          overall: 54,
          consistency: 48,
          naturalness: 76,
          baseline: "validated",
          corpusCount: 412,
          signals: [
            { ruleId: "fastnat:typos", name: "Possible typo", reason: "“disicples” → “disciples”" },
            { ruleId: "fastiso:missing", name: "Missing project term", reason: "shepherd → pastor" },
          ],
        }}
      />,
    )

    expect(screen.getByText(/Project estimate/i)).toBeInTheDocument()
    expect(screen.getByText("54%")).toBeInTheDocument()
    expect(screen.getByText("Estimated from 412 validated lines in this project.")).toBeInTheDocument()
    expect(screen.getByText("Project consistency")).toBeInTheDocument()
    expect(screen.getByText("48%")).toBeInTheDocument()
    expect(screen.getByText("Project naturalness")).toBeInTheDocument()
    expect(screen.getByText("76%")).toBeInTheDocument()
    expect(screen.getByText("What stood out")).toBeInTheDocument()
    expect(screen.getByText(/disicples.*disciples/)).toBeInTheDocument()
  })
})
