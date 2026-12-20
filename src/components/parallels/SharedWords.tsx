// The words of `text` that the server says the two verses share, marked. Used
// for a verse that is related by wording but is not a near-copy, where a
// word-by-word diff would mark almost everything.

const WORD = /[\p{L}\p{M}\p{N}]+/gu

export function SharedWords({ text, shared }: { text: string; shared: readonly string[] }) {
  if (shared.length === 0) return <>{text}</>
  const wanted = new Set(shared)
  // A script without word spaces is ranked on character pairs: a run is marked
  // when it holds one of the shared pairs.
  const holds = (word: string): boolean => {
    const lower = word.normalize("NFKC").toLowerCase()
    if (wanted.has(lower)) return true
    const chars = [...lower]
    for (let i = 0; i + 1 < chars.length; i++) if (wanted.has(chars[i] + chars[i + 1])) return true
    return false
  }
  const parts: { text: string; marked: boolean }[] = []
  let last = 0
  for (const found of text.matchAll(WORD)) {
    const start = found.index
    if (start > last) parts.push({ text: text.slice(last, start), marked: false })
    parts.push({ text: found[0], marked: holds(found[0]) })
    last = start + found[0].length
  }
  if (last < text.length) parts.push({ text: text.slice(last), marked: false })
  return (
    <>
      {parts.map((part, index) =>
        part.marked ? (
          <mark key={index} className="rounded-sm bg-sky-300/40 px-0.5 text-inherit dark:bg-sky-400/25">
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  )
}
