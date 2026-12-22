// A verse's source with the wording it shares with the verse being edited
// marked. The server says where: ranges of the text's NFC form.

export function SharedWords({ text, spans }: { text: string; spans: readonly (readonly [number, number])[] }) {
  if (spans.length === 0) return <>{text}</>
  const source = text.normalize("NFC")
  const parts: { text: string; marked: boolean }[] = []
  let last = 0
  for (const [from, to] of spans) {
    const start = Math.max(last, from)
    const end = Math.min(source.length, to)
    if (end <= start) continue
    if (start > last) parts.push({ text: source.slice(last, start), marked: false })
    parts.push({ text: source.slice(start, end), marked: true })
    last = end
  }
  if (last < source.length) parts.push({ text: source.slice(last), marked: false })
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
