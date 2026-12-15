// Small word helpers the comments and Inbox share: "5 min ago", a person's name.

import type { ProjectStore } from '../../data/store'

/** "just now", "5 min ago", "3 h ago", "2 days ago", then the date. */
export function ago(at: number, now = Date.now()): string {
  const m = Math.round((now - at) / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  if (d < 7) return d === 1 ? 'yesterday' : `${d} days ago`
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** A person's name; a bare username ("carol") reads with a capital, as names do. */
export function nameOf(store: ProjectStore, id: string) {
  const name = store.person(id)?.name ?? id
  return name === name.toLowerCase() ? name.charAt(0).toUpperCase() + name.slice(1) : name
}

export function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`
}
