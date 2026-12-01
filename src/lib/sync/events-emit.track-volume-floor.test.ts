// AQU-2798 (Dec 1): the app's role mirror for a track's volume.
//
// The server holds a `file.track.set` whose patch sets ONLY `volumeDb` to a
// take's volume floor (Contributor; AQU-2664, trackPatchRoleFloor) and every
// other track setting to a maintainer's. The app's pre-check held every
// `file.track.set` to a maintainer's, so a contributor's fader drag was
// refused before it was sent ("role 500 below required 600"), and the level
// snapped back.

import { describe, it, expect, beforeEach } from "vitest"
import "fake-indexeddb/auto"
import { emitFileTrackSet, InsufficientRoleError } from "./events-emit"
import { peekOutboxBatch, resetOutboxConnectionForTests } from "./outbox"
import { setCqrsOutboxBridge } from "./cqrs-bridge"
import { floorKindFor, ROLE } from "./role-policy"

const base = { projectId: "p", fileId: "f", trackId: "source-audio", author: "u" }

describe("a track's volume, below a maintainer", () => {
  beforeEach(async () => {
    setCqrsOutboxBridge(null)
    await resetOutboxConnectionForTests()
    await new Promise<void>((resolve, reject) => {
      const d = indexedDB.deleteDatabase("aquilla-cqrs-outbox")
      d.onblocked = () => resolve()
      d.onsuccess = () => resolve()
      d.onerror = () => reject(d.error)
    })
  })

  it("lets a contributor move only the volume, as the server does", async () => {
    setCqrsOutboxBridge({ projectId: "p", activeFileId: "f", username: "u", roleLevel: ROLE.CONTRIBUTOR })
    await emitFileTrackSet({ ...base, patch: { volumeDb: "-inf" } })
    await emitFileTrackSet({ ...base, patch: { volumeDb: null } })
    expect(await peekOutboxBatch(10)).toHaveLength(2)
  })

  it("still refuses a contributor any other track setting, or volume with one", async () => {
    setCqrsOutboxBridge({ projectId: "p", activeFileId: "f", username: "u", roleLevel: ROLE.CONTRIBUTOR })
    await expect(emitFileTrackSet({ ...base, patch: { name: "Film" } })).rejects.toBeInstanceOf(InsufficientRoleError)
    await expect(emitFileTrackSet({ ...base, patch: { volumeDb: -6, color: "plum" } })).rejects.toBeInstanceOf(InsufficientRoleError)
    await expect(emitFileTrackSet({ ...base, patch: null })).rejects.toBeInstanceOf(InsufficientRoleError)
    expect(await peekOutboxBatch(10)).toHaveLength(0)
  })

  it("names the floor it is held to", () => {
    expect(floorKindFor("file.track.set", { trackId: "t", patch: { volumeDb: -3 } })).toBe("cell.audio.gain")
    expect(floorKindFor("file.track.set", { trackId: "t", patch: {} })).toBe("file.track.set")
    expect(floorKindFor("file.track.set", { trackId: "t", patch: { volumeDb: -3, order: 1 } })).toBe("file.track.set")
    expect(floorKindFor("cell.audio.gain", { patch: { volumeDb: -3 } })).toBe("cell.audio.gain")
  })
})
