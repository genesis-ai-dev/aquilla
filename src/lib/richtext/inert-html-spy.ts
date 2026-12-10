/**
 * Test helper: record every `innerHTML` assignment that parses into the LIVE
 * page's document. happy-dom never loads `<img>`, so an `onerror` payload
 * cannot prove a sink is live under Vitest; what can be checked is which
 * document the HTML was parsed into. Tests assert the hostile payload never
 * reaches a live-document parse; HTML that DOMPurify already cleaned may.
 */
export function spyOnLiveInnerHtml(): { calls: string[]; restore: () => void } {
  let proto: object | null = Element.prototype
  let descriptor: PropertyDescriptor | undefined
  while (proto && !descriptor) {
    descriptor = Object.getOwnPropertyDescriptor(proto, "innerHTML")
    if (!descriptor) proto = Object.getPrototypeOf(proto)
  }
  if (!proto || !descriptor?.set) throw new Error("innerHTML setter not found")
  const owner = proto
  const original = descriptor
  const calls: string[] = []
  Object.defineProperty(owner, "innerHTML", {
    ...original,
    set(this: Element, value: string) {
      if (this.ownerDocument === document) calls.push(String(value))
      original.set?.call(this, value)
    },
  })
  return { calls, restore: () => Object.defineProperty(owner, "innerHTML", original) }
}
