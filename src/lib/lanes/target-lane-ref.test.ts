import { describe, expect, it } from "vitest"
import { resolveStagedTargetLane, resolveTargetLaneRef, targetLanePayload } from "./target-lane-ref"

const TAGGED = [
  { id: "lane-es", legacyTag: "Spanish" },
  { id: "lane-fr", legacyTag: "French" },
]
const LEGACY = [
  { id: "lane-default", legacyTag: "" },
  { id: "lane-fr", legacyTag: "French" },
]

describe("resolveTargetLaneRef (AQU-1902)", () => {
  it("stamps the lane id for a tag that is a lane of the project", () => {
    expect(resolveTargetLaneRef(TAGGED, { targetLang: "Spanish" })).toEqual({
      ok: true,
      lane: { targetLang: "Spanish", laneId: "lane-es" },
    })
  })

  it("refuses a lane-less write on a project whose lanes are all tagged", () => {
    expect(resolveTargetLaneRef(TAGGED, {})).toEqual({ ok: false, reason: "no-such-lane" })
    expect(resolveTargetLaneRef(TAGGED, { targetLang: "" })).toEqual({ ok: false, reason: "no-such-lane" })
  })

  it("matches the tag exactly — a near neighbour is not the lane", () => {
    expect(resolveTargetLaneRef(TAGGED, { targetLang: "spanish" })).toEqual({ ok: false, reason: "no-such-lane" })
  })

  it("resolves '' to a legacy project's default lane row", () => {
    expect(resolveTargetLaneRef(LEGACY, { targetLang: "" })).toEqual({
      ok: true,
      lane: { targetLang: "", laneId: "lane-default" },
    })
  })

  it("keeps a lane-less write lane-less on a project with no target lane (the server mints the bridge)", () => {
    expect(resolveTargetLaneRef([], {})).toEqual({ ok: true, lane: { targetLang: "", laneId: null } })
    expect(resolveTargetLaneRef([], { targetLang: "Spanish" })).toEqual({ ok: false, reason: "no-such-lane" })
  })

  it("takes the tag from the row when an id is given, so the two forms cannot disagree", () => {
    expect(resolveTargetLaneRef(TAGGED, { laneId: "lane-fr", targetLang: "Spanish" })).toEqual({
      ok: true,
      lane: { targetLang: "French", laneId: "lane-fr" },
    })
    expect(resolveTargetLaneRef(TAGGED, { laneId: "lane-ghost" })).toEqual({ ok: false, reason: "no-such-lane" })
  })

  it("while the rows load, honours an explicit id or a matching hint, and waits otherwise", () => {
    expect(resolveTargetLaneRef(null, { laneId: "lane-es", targetLang: "Spanish" })).toEqual({
      ok: true,
      lane: { targetLang: "Spanish", laneId: "lane-es" },
    })
    const hint = { laneId: "lane-es", targetLang: "Spanish" }
    expect(resolveTargetLaneRef(null, { targetLang: "Spanish" }, hint)).toEqual({
      ok: true,
      lane: { targetLang: "Spanish", laneId: "lane-es" },
    })
    // The hint only stands in for the lane it names.
    expect(resolveTargetLaneRef(null, { targetLang: "" }, hint)).toEqual({ ok: false, reason: "lanes-loading" })
    expect(resolveTargetLaneRef(null, { targetLang: "Spanish" })).toEqual({ ok: false, reason: "lanes-loading" })
  })

  it("omits '' and a null id from the payload", () => {
    expect(targetLanePayload({ targetLang: "", laneId: null })).toEqual({})
    expect(targetLanePayload({ targetLang: "", laneId: "lane-default" })).toEqual({ laneId: "lane-default" })
    expect(targetLanePayload({ targetLang: "Spanish", laneId: "lane-es" })).toEqual({
      targetLang: "Spanish",
      laneId: "lane-es",
    })
  })
})

// AQU-2865: Accept on the agent's Review drafts tab threw
// TargetLaneUnresolvedError on every row, because the drafts were staged with
// no lane at all and a lane-less write resolves to nothing on a project whose
// lanes all carry a real tag. Those payloads still sit in users' sessions.
describe("resolveStagedTargetLane (AQU-2865)", () => {
  const hint = { laneId: "lane-fr", targetLang: "French" }

  it("resolves a lane-less draft to the project's only target lane", () => {
    expect(resolveStagedTargetLane([{ id: "lane-fr", legacyTag: "French" }], {})).toEqual({
      ok: true,
      lane: { targetLang: "French", laneId: "lane-fr" },
    })
  })

  it("resolves a lane-less draft to the lane the person is working in", () => {
    expect(resolveStagedTargetLane(TAGGED, {}, hint)).toEqual({
      ok: true,
      lane: { targetLang: "French", laneId: "lane-fr" },
    })
  })

  it("refuses a lane-less draft on several lanes with no active lane — never guesses a language", () => {
    expect(resolveStagedTargetLane(TAGGED, {})).toEqual({ ok: false, reason: "no-such-lane" })
    // A hint for a lane this project does not have is not an answer either.
    expect(
      resolveStagedTargetLane(TAGGED, {}, { laneId: "lane-ghost", targetLang: "Ghost" }),
    ).toEqual({ ok: false, reason: "no-such-lane" })
  })

  it("prefers a legacy default ('') lane row, which is what an omitted lane always meant", () => {
    expect(resolveStagedTargetLane(LEGACY, {}, hint)).toEqual({
      ok: true,
      lane: { targetLang: "", laneId: "lane-default" },
    })
  })

  it("keeps a lane-less draft lane-less when the project has no target lane", () => {
    expect(resolveStagedTargetLane([], {})).toEqual({ ok: true, lane: { targetLang: "", laneId: null } })
  })

  it("never redirects a draft that NAMES a lane — it defers to the AQU-1902 rule", () => {
    expect(resolveStagedTargetLane(TAGGED, { targetLang: "Spanish" }, hint)).toEqual({
      ok: true,
      lane: { targetLang: "Spanish", laneId: "lane-es" },
    })
    // A named lane the project does not have stays refused, rather than
    // silently landing in the single/active lane.
    expect(resolveStagedTargetLane(TAGGED, { laneId: "lane-ghost" }, hint)).toEqual({
      ok: false,
      reason: "no-such-lane",
    })
    expect(resolveStagedTargetLane([{ id: "lane-fr", legacyTag: "French" }], { targetLang: "Spanish" })).toEqual({
      ok: false,
      reason: "no-such-lane",
    })
  })

  it("stands in with the active lane while the rows load, and waits with nothing to go on", () => {
    expect(resolveStagedTargetLane(null, {}, hint)).toEqual({
      ok: true,
      lane: { targetLang: "French", laneId: "lane-fr" },
    })
    expect(resolveStagedTargetLane(null, {})).toEqual({ ok: false, reason: "lanes-loading" })
  })
})
