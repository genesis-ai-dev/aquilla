import { describe, expect, it } from "vitest"
import { eventPageSql, livePageSql } from "./scan"

describe("scan SQL", () => {
  it("binds a project id and does not interpolate it", () => {
    const nasty = "'; drop table cells; --"
    const live = livePageSql(nasty)
    const events = eventPageSql(nasty)
    expect(live.sql.includes(nasty)).toBe(false)
    expect(events.sql.includes(nasty)).toBe(false)
    expect(live.binds).toEqual([nasty])
    expect(events.binds).toEqual([nasty])
    expect(live.sql).toContain("c.project_id = ?")
    expect(events.sql).toContain("project_id = ?")
  })

  it("has no project filter when the caller did not pass one", () => {
    expect(livePageSql(null).binds).toEqual([])
    expect(livePageSql(null).sql.includes("project_id = ?")).toBe(false)
  })
})
