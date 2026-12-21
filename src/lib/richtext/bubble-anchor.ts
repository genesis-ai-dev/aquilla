/**
 * AQU-2874: where the selection bubble is measured from.
 *
 * TipTap's BubbleMenu anchors to the selection's own rect by default, so with
 * `placement: "top"` the toolbar sits directly above the selected words — i.e.
 * on the previous line of the SAME cell, covering the text being edited
 * (selecting "Commandements" on line 2 hid "Les Dix" on line 1). Measuring
 * from the editable box instead puts "top" above the cell's text entirely,
 * where it can never cover a line of it, and leaves Floating UI's default
 * `flip` free to drop it below the cell when there is no room above (the
 * file's first row, under the sticky header).
 *
 * Returning null means "use the default", which is what the plugin does when
 * no reference is given — the right answer when there is no mounted DOM to
 * measure.
 */

/** The shape Floating UI needs: a live rect plus the element it came from. */
export interface BubbleAnchor {
  getBoundingClientRect: () => DOMRect
  getClientRects: () => DOMRect[]
  contextElement: Element
}

export function bubbleAnchorElement(
  editor: { isDestroyed?: boolean; view?: { dom?: HTMLElement | null } | null } | null,
): BubbleAnchor | null {
  // A deferred measurement can race teardown. TipTap's unmounted view
  // throws on access to dom, even with optional chaining.
  if (!editor || editor.isDestroyed) return null
  const dom = editor.view?.dom
  if (!dom || !dom.isConnected) return null
  // Read the rect on every call: the row scrolls, grows as the translator
  // types, and re-lays-out when the Back-translation column opens.
  return {
    getBoundingClientRect: () => dom.getBoundingClientRect(),
    getClientRects: () => [dom.getBoundingClientRect()],
    contextElement: dom,
  }
}
