// Words for dates and sizes, in the mock-up's style ("Nov 27", "2 min ago", "1.8 MB"). English only.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function day(at: number): string {
  const d = new Date(at)
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`
}

/** "just now", "2 min ago", "3 hours ago", "yesterday", else "Nov 27". */
export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, (now - at) / 1000)
  if (s < 45) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) {
    const h = Math.round(s / 3600)
    return `${h} ${h === 1 ? 'hour' : 'hours'} ago`
  }
  if (s < 2 * 86400) return 'yesterday'
  return day(at)
}

export function size(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1000))} KB`
}

/** The first few words, for a sheet's sub-line: “Hon dela mo…” */
export function quoteStart(text: string, words = 5): string {
  const w = text.trim().split(/\s+/)
  if (w.length === 0 || w[0] === '') return ''
  return `“${w.slice(0, words).join(' ')}${w.length > words ? '…' : ''}”`
}

export function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`
}

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
export function countWord(n: number) {
  return NUMBER_WORDS[n] ?? String(n)
}
