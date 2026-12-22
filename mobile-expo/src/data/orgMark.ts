// An organization's letters and colour, the website's src/lib/avatar-utils.ts (initialsFromName, colorFromName)
// line for line, so the same organization gets the same mark on both apps. tests/orgMark.test.ts checks them against the
// website's own functions.

/** Two letters: the first and last words' first letters, or a single word's first two (the website's initialsFromName). */
export function orgInitials(name: string): string {
  const t = name.trim()
  if (!t) return '?'
  const parts = t.split(/\s+/)
  if (parts.length === 1) return t.slice(0, 2).toUpperCase()
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase()
}

/** The website's colorFromName: a hue from the trimmed name, at the same saturation and lightness. */
export function orgColor(name: string): string {
  const t = name.trim()
  let h = 0
  for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0
  return `hsl(${Math.abs(h) % 360}, 55%, 45%)`
}
