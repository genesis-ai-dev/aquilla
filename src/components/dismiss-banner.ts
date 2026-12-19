// Collapse the measured row in normal flow so the entire frame follows it,
// including when a translated message wraps or several notices are stacked.
export function dismissBanner(button: HTMLElement, dismiss: () => void) {
  const row = button.parentElement
  const height = row?.getBoundingClientRect().height
  if (!height || !row?.animate || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    dismiss()
    return
  }
  if (row.inert) return
  row.inert = true
  const animation = row.animate(
    [
      { height: `${height}px`, overflow: "hidden" },
      { height: "0px", paddingBlock: "0px", borderBottomWidth: "0px", opacity: 0, overflow: "hidden" },
    ],
    { duration: 180, easing: "ease-out", fill: "forwards" },
  )
  animation.finished.then(dismiss, dismiss)
}
