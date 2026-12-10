import { useEffect, useState, type RefObject } from "react"

/** A phone held upright: narrow AND a finger for a pointer, so a narrow
 *  desktop window and every tablet (768px and up) are left as they are. */
const PHONE_QUERY = "(max-width: 767.98px) and (pointer: coarse)"

/** A line's translation box: the text editor inside an editor row. */
function isTranslationBox(el: Element | null): el is HTMLElement {
  return el instanceof HTMLElement && el.isContentEditable && el.closest("[data-grid-row]") !== null
}

/** Scrolls the box's own list just enough to show it whole. Not
 *  `scrollIntoView`: that also scrolls the document, which the app frame
 *  never does (index.css, `html[data-app-frame]`), and would strand it. */
function revealInList(box: HTMLElement): void {
  let list = box.parentElement
  while (list && !/(auto|scroll)/.test(getComputedStyle(list).overflowY)) list = list.parentElement
  if (!list) return
  const b = box.getBoundingClientRect()
  const l = list.getBoundingClientRect()
  const gap = 8
  if (b.bottom > l.bottom - gap) list.scrollTop += Math.min(b.bottom - l.bottom + gap, b.top - l.top - gap)
  else if (b.top < l.top + gap) list.scrollTop -= l.top + gap - b.top
}

/** How much the visible height must drop, from when the box took focus,
 *  to count as the on-screen keyboard being up. */
const KEYBOARD_MIN_PX = 120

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

  // While a box has focus: is the keyboard up? Measured against the visible
  // height when the box took focus (the keyboard is still opening then).
  useEffect(() => {
    const vv = window.visualViewport
    if (!focused || !vv) {
      setKeyboardUp(false)
      return
    }
    const before = vv.height
    const measure = () => setKeyboardUp(vv.height < before - KEYBOARD_MIN_PX)
    measure()
    vv.addEventListener("resize", measure)
    return () => vv.removeEventListener("resize", measure)
  }, [focused])

  useEffect(() => {
    const el = frameRef.current
    const vv = window.visualViewport
    if (!typing || !el || !vv) return
    const fit = () => {
      // The frame covers exactly what is visible above the keyboard, following
      // any pan Safari makes to show the caret (`pageTop`: the visible area's
      // top in page coordinates, whether Safari scrolled the page or panned).
      el.style.height = `${vv.height}px`
      el.style.transform = vv.pageTop ? `translateY(${vv.pageTop}px)` : ""
      const box = document.activeElement
      if (isTranslationBox(box)) revealInList(box)
    }
    fit()
    vv.addEventListener("resize", fit)
    vv.addEventListener("scroll", fit)
    return () => {
      vv.removeEventListener("resize", fit)
      vv.removeEventListener("scroll", fit)
      el.style.height = ""
      el.style.transform = ""
    }
  }, [typing, frameRef])

  return typing
}
