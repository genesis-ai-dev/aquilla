import { useEffect, useState, type RefObject } from "react"
import { PHONE_QUERY } from "./useIsPhone"

/** A line's translation box: the text editor inside an editor row. */
function isTranslationBox(el: Element | null): el is HTMLElement {
  return el instanceof HTMLElement && el.isContentEditable && el.closest("[data-grid-row]") !== null
}

/** Where the caret is drawn, or null when the browser gives no rect for it
 *  (an empty box gives an all-zero rect). */
function caretRect(box: HTMLElement): DOMRect | null {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0 || !sel.focusNode || !box.contains(sel.focusNode)) return null
  const range = document.createRange()
  range.setStart(sel.focusNode, sel.focusOffset)
  range.collapse(true)
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
  return rect && (rect.top !== 0 || rect.bottom !== 0) ? rect : null
}

/** Scrolls the box's own list just enough to show it whole, or, when the box
 *  is taller than the space, just enough to show the caret's line. Not
 *  `scrollIntoView`: that also scrolls the document, which the app frame
 *  never does (index.css, `html[data-app-frame]`), and would strand it. */
export function revealInList(box: HTMLElement): void {
  let list = box.parentElement
  while (list && !/(auto|scroll)/.test(getComputedStyle(list).overflowY)) list = list.parentElement
  if (!list) return
  const gap = 8
  const l = list.getBoundingClientRect()
  const b = box.getBoundingClientRect()
  const fits = b.height <= l.height - 2 * gap
  const t = fits ? b : caretRect(box) ?? b
  if (t.bottom > l.bottom - gap) list.scrollTop += Math.min(t.bottom - l.bottom + gap, t.top - l.top - gap)
  else if (t.top < l.top + gap) list.scrollTop -= l.top + gap - t.top
}

/** How much the visible height must drop below the full screen to count as
 *  the on-screen keyboard being up. */
const KEYBOARD_MIN_PX = 120

/** The visible height as it would be at no zoom: a pinch-zoom shrinks
 *  `visualViewport.height` by the zoom, a keyboard does not change `scale`. */
function unzoomedHeight(vv: VisualViewport): number {
  return vv.height * (vv.scale || 1)
}

/**
 * Phones: true while a translation box has focus AND the on-screen keyboard
 * is up. AppShell hides its chrome under it so the box gets the screen, and
 * sizes `frameRef` to the part of the screen the keyboard leaves
 * (`visualViewport`): iOS Safari and Android Chrome keep the page's height
 * when the keyboard opens and only shrink the visual viewport, so without
 * this the bottom of the frame, and a box low on it, sits under the keyboard.
 *
 * The keyboard, not focus alone: on Android the back gesture closes the
 * keyboard and leaves the box focused, and the chrome must come back then.
 * A browser that never shrinks the visible height (a hardware keyboard)
 * never hides anything.
 */
export function usePhoneTyping(frameRef: RefObject<HTMLElement | null>): boolean {
  const [focused, setFocused] = useState(false)
  const [keyboardUp, setKeyboardUp] = useState(false)
  const typing = focused && keyboardUp

  useEffect(() => {
    const mq = window.matchMedia(PHONE_QUERY)
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      // A frame later: focus moving from one box to the next fires focusout
      // before focusin, and the chrome must not flash back in between.
      frame = requestAnimationFrame(() => setFocused(mq.matches && isTranslationBox(document.activeElement)))
    }
    document.addEventListener("focusin", update)
    document.addEventListener("focusout", update)
    mq.addEventListener("change", update)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener("focusin", update)
      document.removeEventListener("focusout", update)
      mq.removeEventListener("change", update)
    }
  }, [])

  // Is the keyboard up? The full-screen height is the taller of the layout
  // viewport (iOS and current Android keep it when the keyboard opens) and
  // the tallest visible height seen at this width (older Android shrinks the
  // layout viewport too). Not the height when the box took focus: the
  // keyboard may already be up then (from search, or a rotation). A new
  // width is a rotation (a keyboard never changes the width, a pinch-zoom
  // only by its scale), so the tallest height starts over there, whatever
  // order the browser reports the rotation's events in.
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const unzoomedWidth = () => Math.round(vv.width * (vv.scale || 1))
    let width = unzoomedWidth()
    let tallest = unzoomedHeight(vv)
    const measure = () => {
      const h = unzoomedHeight(vv)
      const w = unzoomedWidth()
      if (w !== width) {
        width = w
        tallest = h
      }
      tallest = Math.max(tallest, h)
      const full = Math.max(tallest, document.documentElement.clientHeight)
      setKeyboardUp(h < full - KEYBOARD_MIN_PX)
    }
    measure()
    vv.addEventListener("resize", measure)
    return () => vv.removeEventListener("resize", measure)
  }, [])

  useEffect(() => {
    const el = frameRef.current
    const vv = window.visualViewport
    if (!typing || !el || !vv) return
    // Follows any pan Safari makes to show the caret (`pageTop`: the visible
    // area's top in page coordinates). `top` on a relative box, not a
    // transform: a transform would make the frame the containing block of
    // its position:fixed children (the selection bar) and move them with it.
    const follow = () => {
      el.style.position = vv.pageTop ? "relative" : ""
      el.style.top = vv.pageTop ? `${vv.pageTop}px` : ""
    }
    // The keyboard opened or changed size: the frame covers exactly what is
    // visible above it, and the caret is brought into view. Not on scroll:
    // revealing there fights iOS's own pan to the caret on every keystroke.
    const fit = () => {
      el.style.height = `${vv.height}px`
      follow()
      const box = document.activeElement
      if (isTranslationBox(box)) revealInList(box)
    }
    fit()
    vv.addEventListener("resize", fit)
    vv.addEventListener("scroll", follow)
    return () => {
      vv.removeEventListener("resize", fit)
      vv.removeEventListener("scroll", follow)
      el.style.height = ""
      el.style.position = ""
      el.style.top = ""
    }
  }, [typing, frameRef])

  return typing
}
