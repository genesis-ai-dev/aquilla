import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"

/**
 * Question 130 (Sam, Nov 27): a floating toolbar that is wider than the window
 * keeps what it must show and moves the rest, from the end, into a "More" menu.
 * The selection bar was ~920 px and never wrapped, so an upright iPad (820 px)
 * cut off both ends and a phone (390 px) showed only its middle.
 *
 * Measured, not guessed from a breakpoint: the bar's width depends on the
 * language, the counts and which actions this selection offers. How it works:
 *
 *   - Whenever `measureKey` changes (a different set of actions, other labels
 *     or counts), the bar renders every action inline once, with its More
 *     trigger, and this reads each part's width before the browser paints.
 *   - Those widths are kept. When the window changes size (a ResizeObserver
 *     on <html>, and the window's resize event where there is none), the split
 *     is recomputed from them, with no second render of everything and no
 *     work on any frame between resizes.
 *
 * The toolbar marks its direct children `data-bar-part` and each action that
 * may move `data-bar-item={id}`; `overflowable` lists those ids in the order
 * they leave, last first. The More trigger is `data-bar-part="more"`.
 */

/** Room the bar keeps from each side of the window: the app's 16 px phone gutter. */
export const TOOLBAR_GUTTER_PX = 16

interface Sizes {
  /** The whole bar with every action inline and the More trigger. */
  natural: number
  /** The More trigger and its gap. */
  more: number
  /** Each overflowable action and its gap, in `overflowable` order. */
  items: number[]
}

function outerWidth(el: HTMLElement): number {
  const style = getComputedStyle(el)
  return el.getBoundingClientRect().width + (parseFloat(style.marginLeft) || 0) + (parseFloat(style.marginRight) || 0)
}

function readSizes(bar: HTMLElement, overflowable: readonly string[]): Sizes {
  const style = getComputedStyle(bar)
  const gap = parseFloat(style.columnGap) || 0
  const frame = ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"]
    .reduce((sum, prop) => sum + (parseFloat(style[prop as "paddingLeft"]) || 0), 0)
  const parts = [...bar.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el.dataset.barPart !== undefined)
  const natural = frame + parts.reduce((sum, el) => sum + outerWidth(el), 0) + gap * Math.max(0, parts.length - 1)
  const more = parts.find((el) => el.dataset.barPart === "more")
  return {
    natural: Math.ceil(natural),
    more: more ? outerWidth(more) + gap : 0,
    items: overflowable.map((id) => {
      const el = parts.find((p) => p.dataset.barItem === id)
      return el ? outerWidth(el) + gap : 0
    }),
  }
}

function availableWidth(): number {
  // <html>'s width is the window's less any scrollbar; a document with no
  // layout yet reports 0, where the window's own width is the better guess.
  return (document.documentElement.clientWidth || window.innerWidth) - 2 * TOOLBAR_GUTTER_PX
}

/**
 * How many actions, counted from the end, go into the More menu, and whether
 * the bar is still too wide with all of them there (`tight`): then the bar
 * draws its compact form (see the caller), and as a last resort its label
 * shortens with an ellipsis rather than run off the screen.
 */
export function overflowSplit(sizes: Sizes, available: number): { hidden: number; tight: boolean } {
  if (sizes.natural - sizes.more <= available) return { hidden: 0, tight: false }
  let width = sizes.natural
  let hidden = 0
  for (let i = sizes.items.length - 1; i >= 0 && width > available; i--) {
    width -= sizes.items[i]
    hidden++
  }
  return { hidden, tight: width > available }
}

export function useToolbarOverflow(overflowable: readonly string[], measureKey: string) {
  const barRef = useRef<HTMLElement | null>(null)
  const sizesRef = useRef<Sizes | null>(null)
  const [split, setSplit] = useState<{ key: string | null; hidden: number; tight: boolean }>({ key: null, hidden: 0, tight: false })
  // Everything inline (and the More trigger drawn) until this key is measured.
  const measuring = split.key !== measureKey

  const refit = useCallback(() => {
    const sizes = sizesRef.current
    if (!sizes) return
    const { hidden, tight } = overflowSplit(sizes, availableWidth())
    setSplit((s) => (s.hidden === hidden && s.tight === tight ? s : { ...s, hidden, tight }))
  }, [])

  useLayoutEffect(() => {
    if (!measuring) return
    const bar = barRef.current
    if (!bar) return
    const sizes = readSizes(bar, overflowable)
    sizesRef.current = sizes
    setSplit({ key: measureKey, ...overflowSplit(sizes, availableWidth()) })
  }, [measuring, measureKey, overflowable])

  useEffect(() => {
    window.addEventListener("resize", refit)
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(refit)
    observer?.observe(document.documentElement)
    // A web font arriving changes every label's width: measure again, once.
    let live = true
    void document.fonts?.ready.then(() => {
      if (live) setSplit((s) => ({ ...s, key: null }))
    })
    return () => {
      live = false
      window.removeEventListener("resize", refit)
      observer?.disconnect()
    }
  }, [refit])

  const hidden = measuring ? 0 : split.hidden
  const overflowed = new Set(hidden > 0 ? overflowable.slice(overflowable.length - hidden) : [])
  return { barRef, measuring, overflowed, tight: !measuring && split.tight }
}
