import { useCallback, useState } from "react"
import type { PullFill, PullPlan } from "@/lib/dub/pull-linked-text"

/** Board 80 I2: Pull again on a line edited since its pull asks first. */
export interface PullAgainAsk {
  cellId: string
  line: string
  mine: string
  theirs: string
  busy: boolean
}

/**
 * The "Pull again into line N?" window. Confirming replaces only what the
 * window showed as "Yours": an edit made since (here or by someone else) is
 * never overwritten without asking — the window closes and `onLineChanged`
 * says so.
 */
export function usePullAgainAsk({
  readCell,
  runPull,
  onLineChanged,
}: {
  readCell: (cellId: string) => { translated?: string | null } | null | undefined
  runPull: (fills: readonly PullFill[], mode: "again") => Promise<unknown>
  onLineChanged: () => void
}) {
  const [ask, setAsk] = useState<PullAgainAsk | null>(null)
  const confirm = useCallback(async () => {
    if (!ask) return
    if ((readCell(ask.cellId)?.translated ?? "") !== ask.mine) {
      setAsk(null)
      onLineChanged()
      return
    }
    setAsk((cur) => cur && { ...cur, busy: true })
    await runPull([{ cellId: ask.cellId, text: ask.theirs }], "again")
    setAsk(null)
  }, [ask, readCell, runPull, onLineChanged])
  return { ask, setAsk, confirm }
}

export interface DubPullWindowState {
  plan: PullPlan | null
  status: "loading" | "ready" | "error" | "notLinedUp"
  busy: boolean
}

/**
 * Board 80 D: the whole-file pull, through its window. Opening it reads the
 * subtitles fresh, so the counts are never older than the window; without
 * the pairings there is nothing honest to count, so that is an error too.
 */
export function useDubPullWindow<S>({
  reload,
  linksUsable,
  linkCount,
  plan,
  runPull,
  report,
}: {
  reload: () => Promise<S | null | undefined>
  linksUsable: boolean
  linkCount: number
  plan: (cellIds: null, subtitles: S) => PullPlan
  runPull: (fills: readonly PullFill[]) => Promise<number>
  report: (count: number) => void
}) {
  const [state, setState] = useState<DubPullWindowState | null>(null)
  const open = useCallback(async () => {
    setState({ plan: null, status: "loading", busy: false })
    const fresh = await reload()
    setState((cur) => cur && (fresh && linksUsable
      ? { ...cur, plan: plan(null, fresh), status: linkCount === 0 ? "notLinedUp" : "ready" }
      : { ...cur, status: "error" }))
  }, [reload, linksUsable, linkCount, plan])
  const confirm = useCallback(async () => {
    const p = state?.plan
    if (!p) return
    setState((cur) => cur && { ...cur, busy: true })
    const count = await runPull(p.fills)
    setState(null)
    report(count)
  }, [state, runPull, report])
  return { state, setState, open, confirm }
}
