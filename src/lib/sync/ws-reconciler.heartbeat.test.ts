import { onDeployment } from "../release-hints"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createWsReconciler, type WsReconcilerHandlers } from "./ws-reconciler"

class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  static OPEN = 1
  static CLOSED = 3
  readyState = 0
  sent: string[] = []
  closedWith: { code?: number; reason?: string } | null = null
  onopen: (() => void) | null = null
  onmessage: ((ev: MessageEvent) => void) | null = null
  onclose: ((ev: CloseEvent) => void) | null = null
  onerror: ((ev: Event) => void) | null = null

  url: string

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }
  open(): void {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.()
  }
  send(data: string): void {
    this.sent.push(data)
  }
  receive(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent)
  }
  /** A half-open socket: close() is accepted but no close event ever arrives. */
  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason }
  }
  pings(): number {
    return this.sent.filter((s) => (JSON.parse(s) as { t: string }).t === "ping").length
  }
}

const FakeWsCtor = FakeWebSocket as unknown as typeof WebSocket
const INTERVAL = 1_000
const TIMEOUT = 500

function makeReconciler(handlers: WsReconcilerHandlers = {}) {
  return createWsReconciler(
    {
      projectId: "p1",
      baseUrl: "https://sync.example.com",
      getToken: async () => "tok",
      webSocketCtor: FakeWsCtor,
      heartbeatIntervalMs: INTERVAL,
      heartbeatTimeoutMs: TIMEOUT,
    },
    handlers,
  )
}

async function openFirstSocket(): Promise<FakeWebSocket> {
  await vi.advanceTimersByTimeAsync(0)
  const ws = FakeWebSocket.instances[0]
  ws.open()
  return ws
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeWebSocket.instances = []
})

afterEach(() => {
  vi.useRealTimers()
})

describe("ws-reconciler heartbeat", () => {
  it("advertises heartbeats on connect and detects loss before the first pong", async () => {
    const rec = makeReconciler()
    try {
      const ws = await openFirstSocket()
      expect(new URL(ws.url).searchParams.get("heartbeat")).toBe("1")
      ws.receive({ t: "token.expiry", expiresAt: null, heartbeat: true })
      await vi.advanceTimersByTimeAsync(INTERVAL + TIMEOUT)
      expect(ws.pings()).toBe(1)
      expect(ws.closedWith?.code).toBe(4000)
      expect(FakeWebSocket.instances).toHaveLength(2)
    } finally { rec.close() }
  })

  it("does not advertise heartbeats when the timer is disabled", async () => {
    const rec = createWsReconciler({
      projectId: "p1", baseUrl: "https://sync.example.com",
      getToken: async () => "tok", webSocketCtor: FakeWsCtor, heartbeatIntervalMs: 0,
    }, {})
    try {
      const ws = await openFirstSocket()
      expect(new URL(ws.url).searchParams.has("heartbeat")).toBe(false)
      await vi.advanceTimersByTimeAsync(90_000)
      expect(ws.pings()).toBe(0)
    } finally { rec.close() }
  })

  it("does not use another connection's pong to evict a quiet legacy peer", async () => {
    const first = makeReconciler()
    const legacy = makeReconciler()
    try {
      const ws = await openFirstSocket()
      const old = FakeWebSocket.instances[1]
      old.open()
      old.receive({ t: "token.expiry", expiresAt: null })
      ws.receive({ t: "pong" })
      await vi.advanceTimersByTimeAsync(INTERVAL + TIMEOUT)
      expect(ws.closedWith?.code).toBe(4000)
      expect(old.closedWith).toBeNull()
    } finally { first.close(); legacy.close() }
  })

  it("pings on every interval while open", async () => {
    const rec = makeReconciler()
    const ws = await openFirstSocket()

    await vi.advanceTimersByTimeAsync(INTERVAL * 3)
    expect(ws.pings()).toBe(3)
    // AQU-1836: byte-stable frame — the DO's setWebSocketAutoResponse pair
    // matches on string equality, so a per-ping `ts` would stop the runtime
    // answering heartbeats for a hibernating DO.
    expect(ws.sent[0]).toBe('{"t":"ping"}')
    rec.close()
  })

  it("does not drop a silent socket until the server has proven it answers pings", async () => {
    const rec = makeReconciler()
    const ws = await openFirstSocket()

    await vi.advanceTimersByTimeAsync(INTERVAL * 10)
    expect(ws.closedWith).toBeNull()
    expect(FakeWebSocket.instances).toHaveLength(1)
    rec.close()
  })

  it("drops a socket that goes silent after pongs were seen, and reconnects at once", async () => {
    const onClose = vi.fn()
    const onError = vi.fn()
    const rec = makeReconciler({ onClose, onError })
    const ws = await openFirstSocket()

    await vi.advanceTimersByTimeAsync(INTERVAL)
    ws.receive({ t: "pong" })
    // Now silent: next ping goes unanswered past the timeout.
    await vi.advanceTimersByTimeAsync(INTERVAL + TIMEOUT)

    expect(ws.closedWith).toEqual({ code: 4000, reason: "heartbeat timeout" })
    expect(onClose).toHaveBeenCalledWith(expect.objectContaining({ code: 4000 }))
    expect(onError).toHaveBeenCalledWith(new Error("ws: heartbeat timeout"))
    await vi.advanceTimersByTimeAsync(0)
    expect(FakeWebSocket.instances).toHaveLength(2)
    rec.close()
  })

  it("counts any frame as liveness, not just a pong", async () => {
    const rec = makeReconciler()
    const ws = await openFirstSocket()
    await vi.advanceTimersByTimeAsync(INTERVAL)
    ws.receive({ t: "pong" })

    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(INTERVAL)
      ws.receive({ t: "presence", users: [] })
    }
    expect(ws.closedWith).toBeNull()
    expect(FakeWebSocket.instances).toHaveLength(1)
    rec.close()
  })

  it("keeps pongs away from onMessage and onError", async () => {
    const onMessage = vi.fn()
    const onError = vi.fn()
    const rec = makeReconciler({ onMessage, onError })
    const ws = await openFirstSocket()

    ws.receive({ t: "pong", ts: 123 })
    expect(onMessage).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    rec.close()
  })

  it("stops pinging once closed", async () => {
    const rec = makeReconciler()
    const ws = await openFirstSocket()
    rec.close()
    await vi.advanceTimersByTimeAsync(INTERVAL * 5)
    expect(ws.pings()).toBe(0)
  })
})

it("coalesces deployment hints on pongs without changing heartbeat delivery", async () => {
  const hint = vi.fn()
  const stop = onDeployment(hint)
  const onMessage = vi.fn()
  const onError = vi.fn()
  const rec = makeReconciler({ onMessage, onError })
  try {
    const ws = await openFirstSocket()
    for (const v of [undefined, "invalid", "abc012def345", "abc012def345", "aba012def345"]) {
      ws.receive({ t: "pong", v })
    }
    expect(hint).toHaveBeenCalledTimes(2)
    expect(onError).not.toHaveBeenCalled()
    expect(onMessage).not.toHaveBeenCalled()
  } finally { rec.close(); stop() }
})

it("ignores delayed frames and a late close from a replaced socket", async () => {
  const onClose = vi.fn()
  const onError = vi.fn()
  const rec = makeReconciler({ onClose, onError })
  try {
    const first = await openFirstSocket()
    const delayedClose = first.onclose!
    const delayedMessage = first.onmessage!
    rec.reconnect()
    await vi.advanceTimersByTimeAsync(0)
    FakeWebSocket.instances[1].open()
    delayedMessage({ data: "stale" } as MessageEvent)
    delayedClose({ code: 1006 } as CloseEvent)
    expect(rec.isConnected()).toBe(true)
    expect(onError).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(FakeWebSocket.instances).toHaveLength(2)
  } finally { rec.close() }
})

it("cannot create a second socket from a late token after reconnect", async () => {
  let finish!: (value: string) => void
  const first = new Promise<string>(resolve => { finish = resolve })
  const getToken = vi.fn().mockReturnValueOnce(first).mockResolvedValue("fresh")
  const rec = createWsReconciler({ projectId: "p", baseUrl: "https://sync.example.com", getToken, webSocketCtor: FakeWsCtor })
  try {
    await vi.advanceTimersByTimeAsync(0)
    rec.reconnect()
    await vi.advanceTimersByTimeAsync(0)
    finish("old")
    await vi.advanceTimersByTimeAsync(0)
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(FakeWebSocket.instances[0].url).toContain("fresh")
  } finally { rec.close() }
})

it("detects a dead socket even when the system clock moves backwards", async () => {
  const rec = makeReconciler()
  try {
    const ws = await openFirstSocket()
    ws.receive({ t: "pong" })
    vi.setSystemTime(Date.now() - 3600_000)
    await vi.advanceTimersByTimeAsync(INTERVAL + TIMEOUT)
    expect(ws.closedWith?.code).toBe(4000)
  } finally { rec.close() }
})

it("does not schedule an extra reconnect when onClose reconnects immediately", async () => {
  const rec = makeReconciler({ onClose: () => rec.reconnect() })
  try {
    const first = await openFirstSocket()
    first.onclose!({ code: 1006 } as CloseEvent)
    await vi.advanceTimersByTimeAsync(0)
    FakeWebSocket.instances[1].open()
    await vi.advanceTimersByTimeAsync(35_000)
    expect(FakeWebSocket.instances).toHaveLength(2)
    expect(rec.isConnected()).toBe(true)
  } finally { rec.close() }
})
