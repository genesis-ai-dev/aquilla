// Orrin: a made-up language for the sample project. It is not a real language and carries no partner material;
// every word is made from the English word by a fixed rule, so the same source always gives the same "translation".
// The editor's grey suggested words (q188) come from the same rule.

const ONSETS = ['k', 'l', 'm', 'r', 's', 't', 'n', 'v', 'h', 'd', 'p', 'th', 'b', 'g', 'z', 'y']
const VOWELS = ['a', 'e', 'i', 'o', 'u', 'a', 'e', 'o', 'ai', 'ei']
const CODAS = ['', '', '', 'n', 'r', 's', 'l', 'th', '', 'm']

/** A few short words get fixed short forms, so the text reads like a language rather than noise. */
const FIXED: Record<string, string> = {
  the: 'na', a: 'e', an: 'e', and: 'ka', of: 'ti', in: 'mo', on: 'mo', is: 'es', are: 'esa', he: 'ho', his: 'hon',
  him: 'hom', i: 'ni', my: 'nin', me: 'nim', you: 'su', your: 'sun', it: 'ta', to: 'lo', for: 'pai', not: 'vo',
  nor: 'vona', but: 'sed', who: 'kim', which: 'kim', that: 'tai', will: 'ru', shall: 'ru', be: 'ei', by: 'ba',
  with: 'zem', all: 'olu', yahweh: 'Yahwe', lord: 'Adonu', god: 'Elo', word: 'Lomar',
}

function hash(word: string): number {
  let h = 2166136261
  for (let i = 0; i < word.length; i++) {
    h ^= word.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function orrinWord(english: string): string {
  const lower = english.toLowerCase()
  let out = FIXED[lower]
  if (out === undefined) {
    let h = hash(lower)
    const syllables = Math.max(1, Math.min(4, Math.round(lower.replace(/'/g, '').length / 2.8)))
    out = ''
    for (let s = 0; s < syllables; s++) {
      out += ONSETS[h % ONSETS.length]! + VOWELS[(h >>> 4) % VOWELS.length]!
      h = Math.imul(h ^ (h >>> 13), 2654435761) >>> 0
    }
    out += CODAS[h % CODAS.length]!
  }
  const isCapital = english[0] !== undefined && english[0] !== english[0].toLowerCase()
  return isCapital ? out[0]!.toUpperCase() + out.slice(1) : out
}

/** Turns English into Orrin, keeping punctuation and capitals. */
export function toOrrin(english: string): string {
  return english.replace(/[A-Za-z][A-Za-z']*/g, (w) => orrinWord(w))
}

/**
 * The grey words the editor suggests after what has been typed: the rest of the rule's own rendering, when what is
 * typed so far matches its start. Returns '' when there is nothing to suggest.
 */
export function suggestNextWords(source: string, typed: string): string {
  return continuation(source, typed).replace(/^\s+/, '')
}

/**
 * Exactly what continues the typed text (trailing spaces aside) to the rule's rendering, with its leading space or
 * none when the typed text stops mid-word, so accepting it gives the whole rendering. '' when nothing matches.
 */
export function continuation(source: string, typed: string): string {
  const full = toOrrin(source)
  const t = typed.replace(/\s+$/, '')
  if (t === '' || t.length >= full.length) return ''
  if (!full.toLowerCase().startsWith(t.toLowerCase())) return ''
  return full.slice(t.length)
}
