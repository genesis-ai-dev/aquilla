// How a face of the package (a family and a style name, as InDesign stores
// them) is named in CSS. Measuring and drawing must use exactly the same
// words, or the text is measured in one font and drawn in another.

export interface FaceName {
  readonly family: string
  readonly style: string
}

export interface FaceCss {
  /** A `font-family` value: the face's own file first, then the family by name, then a generic. */
  readonly family: string
  readonly weight: number
  readonly italic: boolean
}

// Longest names first: "ExtraBold" must not be read as "Bold".
const WEIGHTS: readonly (readonly [RegExp, number])[] = [
  [/\b(extra|ultra)[ -]?light\b/i, 200],
  [/\b(extra|ultra)[ -]?bold\b/i, 800],
  [/\b(semi|demi)[ -]?bold\b/i, 600],
  [/\b(thin|hairline)\b/i, 100],
  [/\blight\b/i, 300],
  [/\bmedium\b/i, 500],
  [/\bbold\b/i, 700],
  [/\b(black|heavy)\b/i, 900],
]

const SANS = /sans|myriad|helvetica|arial|gothic|grotesk|futura|frutiger|univers|verdana|tahoma|segoe|roboto|inter\b/i

/** InDesign marks a family's font format in its name ("Times New Roman (TT)"); the browser knows it without. */
export function plainFamily(family: string): string {
  return family.replace(/\s*\((OTF|TT|T1|OTC|TTC)\)\s*$/i, "").trim()
}

/**
 * The family name one uploaded font file is registered under in the preview.
 * One name per face, so the browser never picks a neighbour and thickens or
 * slants it to fake the style that was asked for.
 */
export function faceFamily(face: FaceName): string {
  return `${plainFamily(face.family)}/${face.style.trim()}`
}

function quoted(name: string): string {
  return `"${name.replace(/["\\]/g, "\\$&")}"`
}

export function faceCss(face: FaceName): FaceCss {
  const weight = WEIGHTS.find(([pattern]) => pattern.test(face.style))?.[1] ?? 400
  const family = plainFamily(face.family)
  return {
    family: `${quoted(faceFamily(face))}, ${quoted(family)}, ${SANS.test(family) ? "sans-serif" : "serif"}`,
    weight,
    italic: /\b(italic|oblique|slanted)\b/i.test(face.style),
  }
}

/** The `font` shorthand for a canvas. */
export function canvasFont(css: FaceCss, size: number): string {
  return `${css.italic ? "italic " : ""}${css.weight} ${size}px ${css.family}`
}

/** Font declarations for an element's `style`. */
export function faceStyle(css: FaceCss, ligatures: boolean): string {
  return `font-family:${css.family};font-weight:${css.weight};font-style:${css.italic ? "italic" : "normal"};`
    + `font-variant-ligatures:${ligatures ? "normal" : "none"}`
}
