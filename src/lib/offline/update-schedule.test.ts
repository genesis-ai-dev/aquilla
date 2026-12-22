// AQU-2988: a desktop left running overnight used to pull a complete bundle for every
// hourly release. These lock the schedule that stops it: a check every five minutes while someone
// is using the app, nothing new started once every window has been away 15 minutes
// (across sleep and reloads), one window polling at a time, and no automatic payload
// while the platform asks for reduced data use.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  ACTIVE_CHECK_MS,
  awayForMs,
  AWAY_DEADLINE_MS,
  AWAY_FINAL_CHECK_MS,
  markPresence,
  planUpdateCheck,
  PRESENCE_KEY,
  readLastFocusAt,
  startUpdateCoordinator,
  type PauseReason,
  type PresenceStorage,
  type SchedulePlanInput,
  type UpdatePlan,
} from "./update-schedule"

const MINUTE = 60_000
const START = 1_700_000_000_000

const plan = (overrides: Partial<SchedulePlanInput> = {}): UpdatePlan =>
  planUpdateCheck({
    online: true,
    awayForMs: null,
    saveData: false,
    allowFinalCheck: false,
    finalCheckDone: false,
    ...overrides,
  })

describe("planUpdateCheck", () => {
  const cases: Array<[string, Partial<SchedulePlanInput>, UpdatePlan]> = [
    ["offline pauses", { online: false }, { action: "pause", reason: "offline" }],
    ["an unknown connection pauses rather than guessing", { online: null }, { action: "pause", reason: "offline" }],
    ["reduced data use pauses automatic payloads", { saveData: true }, { action: "pause", reason: "save-data" }],
    ["reduced data use outranks being in use", { saveData: true, awayForMs: null }, { action: "pause", reason: "save-data" }],
    ["in use: a check about every five minutes", {}, { action: "check", nextInMs: ACTIVE_CHECK_MS }],
    ["in use: a channel may ask for a slower cadence", { activeCheckMs: 6 * 60 * MINUTE }, { action: "check", nextInMs: 6 * 60 * MINUTE }],
    ["away under 10 minutes: nothing new, wake at minute 10", { awayForMs: 5 * MINUTE }, { action: "wait", nextInMs: 5 * MINUTE }],
    [
      "away at minute 10, metadata-only allowed: one last check, then the deadline",
      { awayForMs: AWAY_FINAL_CHECK_MS, allowFinalCheck: true },
      { action: "check", nextInMs: 5 * MINUTE },
    ],
    [
      "that last check happens once per away stretch",
      { awayForMs: 11 * MINUTE, allowFinalCheck: true, finalCheckDone: true },
      { action: "wait", nextInMs: 4 * MINUTE },
    ],
    [
      "a channel whose check would pull an archive makes no away check at all",
      { awayForMs: AWAY_FINAL_CHECK_MS, allowFinalCheck: false },
      { action: "wait", nextInMs: 5 * MINUTE },
    ],
    ["at minute 15 automatic work pauses", { awayForMs: AWAY_DEADLINE_MS }, { action: "pause", reason: "away" }],
    ["and stays paused however long the device sits idle", { awayForMs: 24 * 60 * MINUTE }, { action: "pause", reason: "away" }],
  ]

  it.each(cases)("%s", (_name, input, expected) => {
    expect(plan(input)).toEqual(expected)
  })
})

function fakeStorage(initial?: Record<string, string>): PresenceStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial ?? {}))
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
  }
}

describe("presence", () => {
  it("measures away from the newest stamp, and treats focus as active", () => {
    const storage = fakeStorage()
    markPresence(START, storage)
    expect(readLastFocusAt(storage)).toBe(START)
    expect(awayForMs(START + 3 * MINUTE, true, storage)).toBeNull()
    expect(awayForMs(START + 3 * MINUTE, false, storage)).toBe(3 * MINUTE)
  })

  it("waits for focus when no stamp is readable", () => {
    expect(awayForMs(START, false, fakeStorage())).toBe(AWAY_DEADLINE_MS)
    expect(awayForMs(START, false, fakeStorage({ [PRESENCE_KEY]: "not-a-number" }))).toBe(AWAY_DEADLINE_MS)
    expect(awayForMs(START, false, null)).toBe(AWAY_DEADLINE_MS)
  })

  it("survives a storage that throws, as a private window's does", () => {
    const hostile: PresenceStorage = {
      getItem: () => {
        throw new DOMException("denied", "SecurityError")
      },
      setItem: () => {
        throw new DOMException("denied", "SecurityError")
      },
    }
    expect(() => markPresence(START, hostile)).not.toThrow()
    expect(readLastFocusAt(hostile)).toBeNull()
  })
})

/** Exclusive-only LockManager: grants in request order, one holder per name, honours `signal`. */
function fakeLocks(): LockManager {
  const held = new Set<string>()
  const queue: Array<{ name: string; grant: () => void }> = []
  const pump = () => {
    for (const waiter of [...queue]) {
      if (held.has(waiter.name)) continue
      queue.splice(queue.indexOf(waiter), 1)
      waiter.grant()
    }
  }
  const request = (name: string, ...args: unknown[]) => {
    const [options, callback] = (args.length === 1 ? [{}, args[0]] : args) as [
      { signal?: AbortSignal },
      () => Promise<void>,
    ]
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        name,
        grant: () => {
          held.add(name)
          void Promise.resolve()
            .then(callback)
            .finally(() => {
              held.delete(name)
              pump()
            })
            .then(resolve, reject)
        },
      }
      options.signal?.addEventListener("abort", () => {
        if (!queue.includes(waiter)) return
        queue.splice(queue.indexOf(waiter), 1)
        reject(new DOMException("aborted", "AbortError"))
      })
      queue.push(waiter)
      pump()
    })
  }
  return { request } as unknown as LockManager
}

describe("startUpdateCoordinator", () => {
  let now = START
  let locks: LockManager

  beforeEach(() => {
    vi.useFakeTimers()
    now = START
    locks = fakeLocks()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** Keeps the wall clock the schedule reads in step with the timers it sets. */
  const advance = async (ms: number) => {
    now += ms
    await vi.advanceTimersByTimeAsync(ms)
  }

  function start(
    overrides: {
      focused?: boolean
      online?: boolean | null
      saveData?: boolean
      allowFinalCheck?: boolean
      storage?: PresenceStorage
      check?: () => Promise<unknown>
      lockName?: string
      locks?: LockManager | null
    } = {},
  ) {
    const world = {
      focused: overrides.focused ?? true,
      online: overrides.online ?? true,
      saveData: overrides.saveData ?? false,
    }
    const storage = overrides.storage ?? fakeStorage({ [PRESENCE_KEY]: String(START) })
    const check = vi.fn(overrides.check ?? (() => Promise.resolve()))
    const paused: PauseReason[] = []
    const coordinator = startUpdateCoordinator({
      check,
      isOnline: () => world.online,
      isFocused: () => world.focused,
      isSaveData: () => world.saveData,
      allowFinalCheck: overrides.allowFinalCheck ?? false,
      lockName: overrides.lockName ?? "test-channel",
      locks: overrides.locks === undefined ? locks : overrides.locks,
      storage,
      now: () => now,
      onPause: (reason) => paused.push(reason),
      onError: () => {},
    })
    return { coordinator, check, world, storage, paused }
  }

  it("checks every five minutes while the app is in use", async () => {
    const { check } = start()
    await vi.advanceTimersByTimeAsync(0)
    expect(check).toHaveBeenCalledTimes(1)
    await advance(ACTIVE_CHECK_MS)
    expect(check).toHaveBeenCalledTimes(2)
    await advance(2 * ACTIVE_CHECK_MS)
    expect(check).toHaveBeenCalledTimes(4)
  })

  it("starts nothing new once every window has been away, and pauses at minute 15", async () => {
    const { check, world, paused } = start()
    await vi.advanceTimersByTimeAsync(0)
    expect(check).toHaveBeenCalledTimes(1)

    world.focused = false
    await advance(AWAY_FINAL_CHECK_MS)
    // A channel that would pull a whole archive makes no away check.
    expect(check).toHaveBeenCalledTimes(1)

    await advance(5 * MINUTE)
    expect(paused).toEqual(["away"])

    // A whole day of hourly releases: still nothing, because nothing is scheduled.
    await advance(24 * 60 * MINUTE)
    expect(check).toHaveBeenCalledTimes(1)
  })

  it("makes one metadata-only check near minute 10 when the channel can", async () => {
    const { check, world } = start({ allowFinalCheck: true })
    await vi.advanceTimersByTimeAsync(0)
    world.focused = false
    await advance(AWAY_FINAL_CHECK_MS)
    expect(check).toHaveBeenCalledTimes(2)
    await advance(4 * MINUTE)
    expect(check).toHaveBeenCalledTimes(2)
  })

  it("reconciles the newest release when someone comes back, and resumes the cadence", async () => {
    const { check, coordinator, world, storage } = start()
    await vi.advanceTimersByTimeAsync(0)
    world.focused = false
    await advance(AWAY_DEADLINE_MS + MINUTE)
    const whilePaused = check.mock.calls.length

    world.focused = true
    markPresence(now, storage)
    coordinator.wake()
    await vi.advanceTimersByTimeAsync(0)
    expect(check).toHaveBeenCalledTimes(whilePaused + 1)
    await advance(ACTIVE_CHECK_MS)
    expect(check).toHaveBeenCalledTimes(whilePaused + 2)
  })

  it("wakes before the minute-ten timer without scheduling two checks", async () => {
    const { check, coordinator, world } = start()
    await advance(0)
    world.focused = false
    await advance(ACTIVE_CHECK_MS)
    world.focused = true
    coordinator.wake()
    coordinator.wake()
    await advance(0)
    expect(check).toHaveBeenCalledTimes(2)
    await advance(ACTIVE_CHECK_MS)
    expect(check).toHaveBeenCalledTimes(3)
  })

  it("never polls an unfocused day with no presence stamp", async () => {
    const { check, coordinator, world } = start({ focused: false, storage: fakeStorage() })
    await advance(24 * 60 * MINUTE)
    expect(check).not.toHaveBeenCalled()
    world.focused = true
    coordinator.wake()
    await advance(0)
    expect(check).toHaveBeenCalledOnce()
  })

  it("keeps the deadline across a reload and across sleep", async () => {
    // A window that opens while the app has been away 20 minutes must not treat its own
    // launch as activity: the stamp, not the mount, says when anyone was last here.
    const storage = fakeStorage({ [PRESENCE_KEY]: String(START - 20 * MINUTE) })
    const { check, paused } = start({ focused: false, storage })
    await vi.advanceTimersByTimeAsync(0)
    expect(check).not.toHaveBeenCalled()
    expect(paused).toEqual(["away"])
  })

  it("pauses automatic payloads while the platform asks for reduced data use", async () => {
    const { check, coordinator, world, paused } = start({ saveData: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(check).not.toHaveBeenCalled()
    expect(paused).toEqual(["save-data"])

    world.saveData = false
    coordinator.wake()
    await vi.advanceTimersByTimeAsync(0)
    expect(check).toHaveBeenCalledTimes(1)
  })

  it("lets one window check the channel at a time, and hands over when it closes", async () => {
    const first = start({ lockName: "shared" })
    const second = start({ lockName: "shared" })
    await vi.advanceTimersByTimeAsync(0)
    expect(first.check).toHaveBeenCalledTimes(1)
    expect(second.check).not.toHaveBeenCalled()

    await advance(ACTIVE_CHECK_MS)
    expect(second.check).not.toHaveBeenCalled()

    first.coordinator.stop()
    await vi.advanceTimersByTimeAsync(0)
    expect(second.check).toHaveBeenCalledTimes(1)
  })

  it("drops a tick whose check is still running instead of asking twice", async () => {
    let settle = () => {}
    const { check } = start({ check: () => new Promise<void>((resolve) => (settle = resolve)) })
    await vi.advanceTimersByTimeAsync(0)
    expect(check).toHaveBeenCalledTimes(1)
    await advance(3 * ACTIVE_CHECK_MS)
    expect(check).toHaveBeenCalledTimes(1)

    settle()
    await advance(ACTIVE_CHECK_MS)
    expect(check).toHaveBeenCalledTimes(2)
  })

  it("stops checking once stopped", async () => {
    const { check, coordinator } = start()
    await vi.advanceTimersByTimeAsync(0)
    coordinator.stop()
    await advance(5 * ACTIVE_CHECK_MS)
    expect(check).toHaveBeenCalledTimes(1)
  })
})
