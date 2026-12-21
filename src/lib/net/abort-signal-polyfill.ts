// AQU-2836: `AbortSignal.timeout` (Safari 16) and `AbortSignal.any` (Safari
// 17.4) are missing on the older iPads the app still supports, and several
// call sites use them unguarded (hosted transcription, the warm-up ping, sign
// in, YouTube import). There they threw BEFORE the request, so the feature
// failed outright. Installed first thing in main.tsx; a browser that has them
// keeps its own.
//
// The fallback for code that runs before (or without) this file, such as a
// worker: `timeoutSignal` in src/lib/sync/fetch-timeout.ts still feature-detects
// and degrades to "no timeout".

type AbortSignalStatics = {
  timeout?: (ms: number) => AbortSignal
  any?: (signals: Iterable<AbortSignal>) => AbortSignal
}

function timeoutError(): unknown {
  try {
    return new DOMException("signal timed out", "TimeoutError")
  } catch {
    // Very old engines: DOMException is not constructible. The abort still
    // happens; only its reason is plainer.
    return undefined
  }
}

/** A signal that aborts after `ms`, like the native `AbortSignal.timeout`. */
export function polyfillTimeout(ms: number): AbortSignal {
  const controller = new AbortController()
  setTimeout(() => controller.abort(timeoutError()), ms)
  return controller.signal
}

/** A signal that aborts as soon as any of `signals` does, like `AbortSignal.any`. */
export function polyfillAny(signals: Iterable<AbortSignal>): AbortSignal {
  const controller = new AbortController()
  const list = [...signals]
  const already = list.find((s) => s.aborted)
  if (already) {
    controller.abort(already.reason)
    return controller.signal
  }
  const cleanups: Array<() => void> = []
  for (const s of list) {
    const onAbort = () => {
      for (const c of cleanups) c()
      controller.abort(s.reason)
    }
    s.addEventListener("abort", onAbort)
    cleanups.push(() => s.removeEventListener("abort", onAbort))
  }
  return controller.signal
}

/** Fill in whichever of the two statics `target` lacks. Returns what was added. */
export function installAbortSignalPolyfill(
  target: AbortSignalStatics | undefined = (globalThis as unknown as { AbortSignal?: AbortSignalStatics }).AbortSignal,
): Array<"timeout" | "any"> {
  if (!target) return []
  const added: Array<"timeout" | "any"> = []
  if (typeof target.timeout !== "function") {
    target.timeout = polyfillTimeout
    added.push("timeout")
  }
  if (typeof target.any !== "function") {
    target.any = polyfillAny
    added.push("any")
  }
  return added
}

installAbortSignalPolyfill()
