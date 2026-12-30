// Counted words: "1 line", "2 lines". One helper for the data layer and the screens, so no count says "1 lines".

/** "1 line", "3 lines"; `many` for words that don't just add an s ("1 match", "2 matches"). */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
}
