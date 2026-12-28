/**
 * Parse untrusted HTML into a `<div>` that can be queried but never runs code.
 *
 * Why this exists: `document.createElement("div").innerHTML = html` is NOT
 * inert. The div is never attached, but it belongs to the live page, so the
 * browser still fetches `<img src>` and fires its `onerror`, runs SVG
 * `onbegin`, and so on. Cell HTML (`originalHtml`, `translatedHtml`) is stored
 * by sync-worker exactly as a client, importer or Agent API caller sent it, so
 * a parse-only helper that used a live div was a stored DOM XSS sink.
 *
 * A document made by `createHTMLDocument` has no browsing context: nothing in
 * it loads or runs. Elements are still the page's own classes, so
 * `instanceof HTMLParagraphElement`, `querySelector`, `textContent` and
 * `outerHTML` behave exactly as they did on the live div, and nodes moved into
 * the live page later are adopted as usual.
 *
 * Use this for any read or rewrite of cell HTML that does not need DOMPurify's
 * allowlist (e.g. code that must see `data-idml-*` attributes unchanged).
 */
export function parseInertHtml(html: string): HTMLDivElement {
  const doc = document.implementation.createHTMLDocument("")
  const container = doc.createElement("div")
  container.innerHTML = html
  return container
}
