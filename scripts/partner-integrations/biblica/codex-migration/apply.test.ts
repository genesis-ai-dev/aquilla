import path from "node:path"
import { describe, expect, it } from "vitest"
import { isInside } from "./apply"

describe("isInside", () => {
  const dir = path.resolve("/tmp/codex-project")

  it("accepts a file under the project folder", () => {
    expect(isInside(dir, path.resolve(dir, ".project/attachments/files/GEN/a.webm"))).toBe(true)
  })

  it("refuses a notebook audio path that climbs out of the project folder", () => {
    expect(isInside(dir, path.resolve(dir, "../../home/op/.ssh/id_ed25519"))).toBe(false)
    expect(isInside(dir, path.resolve(dir, ".project/../../sibling/file"))).toBe(false)
  })

  it("refuses an absolute path elsewhere, a sibling with a shared prefix, and the folder itself", () => {
    expect(isInside(dir, path.resolve(dir, "/etc/passwd"))).toBe(false)
    expect(isInside(dir, path.resolve("/tmp/codex-project-evil/a.webm"))).toBe(false)
    expect(isInside(dir, dir)).toBe(false)
  })
})
