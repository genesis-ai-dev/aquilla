// AQU-2940: the voice and cast edits this device still owes the server.
import { beforeEach, describe, expect, it } from "vitest"
import {
  MAX_UNSENT_TTS_OPS,
  loadUnsentTtsOps,
  queueUnsentTtsOps,
  settleUnsentTtsOps,
} from "./project-tts-store"
import type { TtsOp } from "../../../db/shared/tts-ops"

const P = "proj-unsent"
const cast = (key: string, value: string): TtsOp => ({ op: "entry.put", map: "castAssignments", key, value })
const rename = (name: string): TtsOp => ({ op: "voice.put", voice: { id: "v1", name } })

describe("unsent voice and cast edits", () => {
  beforeEach(() => localStorage.clear())

  it("starts empty, and hands back what there is to send", () => {
    expect(loadUnsentTtsOps(P)).toEqual([])
    expect(queueUnsentTtsOps(P, [cast("c1", "v1")])).toEqual([cast("c1", "v1")])
    expect(loadUnsentTtsOps(P)).toEqual([cast("c1", "v1")])
  })

  it("an edit that did not arrive rides along with the next one", () => {
    // Offline: the first edit is queued and never settled.
    queueUnsentTtsOps(P, [rename("Maria")])
    // The next edit sends both. Without the queue it would send only itself,
    // and the rename would exist on this device and nowhere else.
    const toSend = queueUnsentTtsOps(P, [cast("c1", "v1")])
    expect(toSend).toEqual([rename("Maria"), cast("c1", "v1")])
    settleUnsentTtsOps(P, toSend)
    expect(loadUnsentTtsOps(P)).toEqual([])
  })

  it("keeps only the last edit to one voice or one line", () => {
    queueUnsentTtsOps(P, [rename("Maria"), cast("c1", "v1")])
    expect(queueUnsentTtsOps(P, [rename("Miriam")])).toEqual([cast("c1", "v1"), rename("Miriam")])
  })

  it("settling leaves a newer edit to the same line where it is", () => {
    const first = queueUnsentTtsOps(P, [cast("c1", "v1")])
    // Edited again while the first request was on its way.
    queueUnsentTtsOps(P, [cast("c1", "v2")])
    settleUnsentTtsOps(P, first)
    expect(loadUnsentTtsOps(P)).toEqual([cast("c1", "v2")])
  })

  it("an edit only the whole value can say is owed as the whole value, until that is delivered", () => {
    queueUnsentTtsOps(P, [cast("c1", "v1")])
    expect(queueUnsentTtsOps(P, null)).toBeNull()
    // Ops queued after it are carried by the whole value too.
    expect(queueUnsentTtsOps(P, [cast("c2", "v1")])).toBeNull()
    // Delivering some earlier ops does not pay it off.
    settleUnsentTtsOps(P, [cast("c1", "v1")])
    expect(loadUnsentTtsOps(P)).toBeNull()
    settleUnsentTtsOps(P, null)
    expect(loadUnsentTtsOps(P)).toEqual([])
  })

  it("a list longer than the value it describes becomes the whole value", () => {
    const many = Array.from({ length: MAX_UNSENT_TTS_OPS + 1 }, (_, i) => cast(`c${i}`, "v1"))
    expect(queueUnsentTtsOps(P, many)).toBeNull()
    expect(loadUnsentTtsOps(P)).toBeNull()
  })

  it("drops anything stored that is not an op, and is kept per project", () => {
    queueUnsentTtsOps(P, [cast("c1", "v1")])
    expect(loadUnsentTtsOps("another-project")).toEqual([])
    const key = Object.keys(localStorage).find((name) => name.includes("project-tts-unsent"))!
    localStorage.setItem(key, JSON.stringify([cast("c1", "v1"), { op: "doc.set", key: "apiKey", value: "secret" }, "junk"]))
    expect(loadUnsentTtsOps(P)).toEqual([cast("c1", "v1")])
    localStorage.setItem(key, "{not json")
    expect(loadUnsentTtsOps(P)).toEqual([])
  })
})
