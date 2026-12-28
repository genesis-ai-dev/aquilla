import type { BtSeed, RankedReading, TrainPair } from "fast-backtranslation"
import type { GlossReading } from "./gloss-record"

export interface FastBtOption {
  positions: number[]
  output: string
  support: number
}

export interface FastBtWord {
  input: string
  positions: number[]
  selected: string
  /** FastBT's relative support for this choice. Absent for abstentions. */
  support: number | null
  alternatives: FastBtOption[]
}

export interface FastBtReading {
  text: string
  words: FastBtWord[]
  phrases: (FastBtOption & {
    input: string
    pairedRows: number
    inputRows: number
    state: RankedReading["state"]
  })[]
  semantic: string
  sentences: string[]
}

// Resolve the editor's saved correction immediately. Only a mounted panel
// asks for a prediction, and a prediction never enters the correction cache.
export type GlossQuery = GlossReading & {
  predict?: () => Promise<FastBtReading | null>
}

export interface FastBtCorpus {
  pairs: TrainPair[]
  seeds: BtSeed[]
}

export interface FastBtRequest {
  id: number
  corpus?: FastBtCorpus
  text: string
  excludeId: string
  review: boolean
}

export type FastBtReply =
  | { id: number; reading: FastBtReading | null }
  | { id: number; error: true }

type Pending = {
  resolve: (reading: FastBtReading | null) => void
  reject: (error: Error) => void
}

// One worker owns the workspace's current snapshot. Send the corpus once,
// even when the reviewer types several drafts of the same translation.
export function createFastBtClient(corpus: FastBtCorpus) {
  let worker: Worker | undefined
  let sequence = 0
  const pending = new Map<number, Pending>()

  function dispose() {
    worker?.terminate()
    worker = undefined
    for (const request of pending.values()) {
      request.reject(new Error("FastBT worker stopped"))
    }
    pending.clear()
  }

  function predict(text: string, excludeId: string, review = true) {
    return new Promise<FastBtReading | null>((resolve, reject) => {
      const id = ++sequence
      const initial = !worker
      if (!worker) {
        const instance = new Worker(new URL("./fastbt.worker.ts", import.meta.url), {
          type: "module",
        })
        worker = instance
        instance.onerror = instance.onmessageerror = () => {
          if (worker === instance) dispose()
        }
        instance.onmessage = ({ data }: MessageEvent<FastBtReply>) => {
          const request = pending.get(data.id)
          if (!request) return
          pending.delete(data.id)
          if ("error" in data) request.reject(new Error("FastBT prediction failed"))
          else request.resolve(data.reading)
        }
      }
      worker.postMessage({
        id, text, excludeId, review, corpus: initial ? corpus : undefined,
      } satisfies FastBtRequest)
      pending.set(id, { resolve, reject })
    })
  }

  return { predict, dispose }
}

export type FastBtClient = ReturnType<typeof createFastBtClient>
