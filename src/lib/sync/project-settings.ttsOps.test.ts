// AQU-2940: the request that carries one voice or cast edit.
import { afterEach, describe, expect, it, vi } from "vitest"
import { postProjectTtsOps } from "./project-settings"
import type { TtsOp } from "../../../db/shared/tts-ops"

const API = "https://api.example.com"
const OPS: TtsOp[] = [{ op: "voice.put", voice: { id: "v1", name: "Maria" } }]

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

afterEach(() => vi.restoreAllMocks())

describe("postProjectTtsOps", () => {
  it("posts the ops, and only the ops, to the project's per-item route", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json(200, { version: 8, changed: true }))
    expect(await postProjectTtsOps("jwt", "p 1", OPS, API)).toEqual({ kind: "ok", version: 8, changed: true })
    const [url, init] = fetchSpy.mock.calls[0]!
    expect(url).toBe(`${API}/api/v2/projects/p%201/settings/tts`)
    expect(init?.method).toBe("POST")
    // No version and no settings value travel with it.
    expect(JSON.parse(String(init?.body))).toEqual({ ops: OPS })
  })

  it("reports an edit that changed nothing as stored at the same version", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json(200, { version: 8, changed: false }))
    expect(await postProjectTtsOps("jwt", "p1", OPS, API)).toEqual({ kind: "ok", version: 8, changed: false })
  })

  it.each([404, 405, 501])("says the server cannot take ops on a %i, so the caller saves the whole value", async (status) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json(status, { error: "nope" }))
    expect(await postProjectTtsOps("jwt", "p1", OPS, API)).toEqual({ kind: "unsupported" })
  })

  it("sends the ops once more on a 409, and gives up after that", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json(409, { error: "settings changed while saving; try again" }))
      .mockResolvedValueOnce(json(200, { version: 9, changed: true }))
    expect(await postProjectTtsOps("jwt", "p1", OPS, API)).toEqual({ kind: "ok", version: 9, changed: true })
    expect(fetchSpy).toHaveBeenCalledTimes(2)

    fetchSpy.mockReset()
    fetchSpy.mockImplementation(async () => json(409, { error: "settings changed while saving; try again" }))
    const result = await postProjectTtsOps("jwt", "p1", OPS, API)
    expect(result.kind).toBe("error")
    if (result.kind === "error") expect(result.status).toBe(409)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it("passes a refusal through: the role, the limit, a dropped connection", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json(403, { error: "role", required: 600, role: 400 }))
    expect(await postProjectTtsOps("jwt", "p1", OPS, API)).toEqual({ kind: "forbidden", required: 600, role: 400 })

    fetchSpy.mockResolvedValue(json(422, { error: "ttsSettings.voices holds 2001 voices, over the limit of 2000." }))
    const refused = await postProjectTtsOps("jwt", "p1", OPS, API)
    expect(refused.kind).toBe("error")
    if (refused.kind === "error") {
      expect(refused.status).toBe(422)
      expect(refused.message).toContain("2000")
    }

    fetchSpy.mockRejectedValue(new TypeError("Failed to fetch"))
    expect(await postProjectTtsOps("jwt", "p1", OPS, API)).toEqual({ kind: "error", status: 0, message: "Failed to fetch" })
  })
})
