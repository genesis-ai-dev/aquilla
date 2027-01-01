// The progress store behind AudioBulkProgressBanner: which batch is running,
// how far it has got, and whether it is waiting out the transcription limit.
//
// AQU-2093: kept apart from the batch drivers in `batch-audio.ts` so the
// banner, which sits on every page, can watch for a batch without loading the
// transcription, voice and import code on first load. A batch only ever runs
// after that code has loaded.

import { useSyncExternalStore } from "react"

export type BatchKind = "transcribe" | "synth" | "measure" | "changeVoice"

export interface BatchProgress {
  kind: BatchKind
  total: number
  done: number
  /** Signals were cancelled; in-flight cells may still complete. */
  cancelled: boolean
  /** AQU-1681: the hosted transcription limit refused a request; the batch
   *  carries on at this time (epoch ms). */
  waitingUntil?: number
  /** AQU-2836: the connection went; the batch carries on when it is back. */
  waitingForConnection?: boolean
}

let _progress: BatchProgress | null = null
/** AQU-1681: when every waiter is due to carry on, so the banner can say so.
 *  A list because the two concurrent jobs can both be waiting. */
const _waits: number[] = []
const _listeners = new Set<() => void>()
/** AQU-2836: how many of the batch's jobs are waiting for the connection. */
let _connectionWaits = 0

function notify() {
  for (const l of _listeners) l()
}

export function getBatchProgress(): BatchProgress | null {
  return _progress
}

export function setBatchProgress(p: BatchProgress | null) {
  if (!p) {
    _progress = null
  } else {
    const { waitingUntil: _w, waitingForConnection: _c, ...rest } = p
    _progress = {
      ...rest,
      ...(_waits.length > 0 ? { waitingUntil: Math.max(..._waits) } : {}),
      ...(_connectionWaits > 0 ? { waitingForConnection: true } : {}),
    }
  }
  notify()
}

/** AQU-2924: the batches going, the one on the banner last. */
const _open: { progress: BatchProgress }[] = []

/**
 * A batch's own place on the one banner. When it ends while another goes on,
 * the banner shows that one: cleared, it would take away its Stop.
 */
export function openBatchProgress(first: BatchProgress): { set(p: BatchProgress): void; close(): void } {
  const mine = { progress: first }
  _open.push(mine)
  setBatchProgress(first)
  return {
    set(p) {
      mine.progress = p
      if (_open.at(-1) === mine) setBatchProgress(p)
    },
    close() {
      _open.splice(_open.indexOf(mine), 1)
      setBatchProgress(_open.at(-1)?.progress ?? null)
    },
  }
}

/** AQU-2836: a batch job is waiting for the connection to come back. */
export function addBatchConnectionWait() {
  _connectionWaits += 1
  if (_progress) setBatchProgress(_progress)
}

export function removeBatchConnectionWait() {
  _connectionWaits = Math.max(0, _connectionWaits - 1)
  if (_progress) setBatchProgress(_progress)
}

/** AQU-1681: a batch job is waiting out the transcription limit until `until`. */
export function addBatchWait(until: number) {
  _waits.push(until)
  if (_progress) setBatchProgress(_progress)
}

export function removeBatchWait(until: number) {
  _waits.splice(_waits.indexOf(until), 1)
  if (_progress) setBatchProgress(_progress)
}

function subscribe(listener: () => void): () => void {
  _listeners.add(listener)
  return () => { _listeners.delete(listener) }
}

export function useBatchProgress(): BatchProgress | null {
  return useSyncExternalStore(subscribe, getBatchProgress, () => null)
}
