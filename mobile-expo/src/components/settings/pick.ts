// Plain helpers for the settings pickers (DatePick, PeoplePick), kept apart so the tests load them without React Native.

/** "2027-03-04" for the phone's own calendar day of `d`. */
export function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** The local midnight of a stored day ("2027-03-04" or a full ISO time); today when there is none. */
export function dayFrom(value: string | null | undefined): Date {
  const m = value ? /^(\d{4})-(\d{2})-(\d{2})/.exec(value) : null
  if (!m) {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), now.getDate())
  }
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
}

/** The names to offer: members first (in their order), then saved names no longer on the list. */
export function namedChoices(members: string[], saved: string[]): string[] {
  const out: string[] = []
  for (const n of [...members, ...saved]) if (n && !out.includes(n)) out.push(n)
  return out
}

/** Ticks a name on or off, keeping the list's order. */
export function toggleName(list: string[], name: string, on: boolean): string[] {
  return on ? (list.includes(name) ? list : [...list, name]) : list.filter((n) => n !== name)
}
