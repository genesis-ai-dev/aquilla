// Converts HeroUI Native's design tokens (Apache-2.0, see src/design/HEROUI-NOTICE.md) into src/design/tokens.ts.
//
// Run from mobile/:  bun scripts/heroui-tokens.ts [path to a heroui-native checkout]
// Re-run when HeroUI updates, then check the diff. Colours are NOT taken from HeroUI: they live in src/design/colors.ts.
//
// HeroUI is written in Tailwind, so some scales (spacing, font sizes, weights, letter spacing) are Tailwind v4's
// defaults rather than HeroUI's own CSS. Those are written out below; everything else is read from HeroUI's files.
// Any value the script can't find stops it with an error, so a HeroUI change can't slip through silently.

import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const heroRoot = process.argv[2] ?? '/private/tmp/claude-501/heroui-research/heroui-native'
const outFile = join(import.meta.dir, '../src/design/tokens.ts')
const remInPoints = 16

const read = (relativePath: string) => readFileSync(join(heroRoot, relativePath), 'utf8')
const variablesCss = read('src/styles/variables.css')
const themeCss = read('src/styles/theme.css')

function find(source: string, pattern: RegExp, what: string): RegExpMatchArray {
  const match = source.match(pattern)
  if (!match) throw new Error(`Could not find ${what} in HeroUI's sources. Did HeroUI change it?`)
  return match
}

// "0.5rem" → 8, "1px" → 1
function toPoints(value: string): number {
  const number = parseFloat(value)
  return value.trim().endsWith('rem') ? number * remInPoints : number
}

const round = (n: number) => Math.round(n * 1000) / 1000

// --- Border widths, radius and disabled opacity (variables.css) ---
const borderWidth = toPoints(find(variablesCss, /--border-width:\s*([^;]+);/, '--border-width')[1])
const fieldBorderWidth = toPoints(find(variablesCss, /--field-border-width:\s*([^;]+);/, '--field-border-width')[1])
const baseRadius = toPoints(find(variablesCss, /--radius:\s*([^;]+);/, '--radius')[1])
const fieldRadiusFactor = parseFloat(find(variablesCss, /--field-radius:\s*calc\(var\(--radius\)\s*\*\s*([\d.]+)\)/, '--field-radius')[1])
const disabledOpacity = parseFloat(find(variablesCss, /--opacity-disabled:\s*([\d.]+)/, '--opacity-disabled')[1])

// --- Radius scale (theme.css): --radius-xl: calc(var(--radius) * 1.5) ---
const radius: Record<string, number> = {}
for (const match of themeCss.matchAll(/--radius-(\w+):\s*calc\(var\(--radius\)\s*\*\s*([\d.]+)\)/g)) {
  radius[match[1]] = round(baseRadius * parseFloat(match[2]))
}
if (Object.keys(radius).length === 0) throw new Error('No --radius-* scale found in theme.css')
radius.field = round(baseRadius * fieldRadiusFactor)
radius.full = 9999

// --- Shadows (variables.css, light and dark). Kept as HeroUI wrote them, for reference: our components use the
//     Aquilla-coloured shadows in colors.ts, because every colour must come from the Aquilla palette. ---
type Shadow = { offsetX: number; offsetY: number; blurRadius: number; spreadDistance: number; color: string; inset: boolean }

function parseShadowList(css: string): Shadow[] {
  // Split on commas that aren't inside rgba(...)
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const char of css) {
    if (char === '(') depth++
    if (char === ')') depth--
    if (char === ',' && depth === 0) { parts.push(current); current = '' } else current += char
  }
  parts.push(current)
  return parts
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((part) => {
      const inset = /\binset\b/.test(part)
      const color = part.match(/(rgba?\([^)]*\)|transparent|#[0-9a-fA-F]+)/)?.[1] ?? 'transparent'
      const lengths = part.replace(color, '').replace('inset', '').trim().split(/\s+/).map(toPoints)
      const [offsetX = 0, offsetY = 0, blurRadius = 0, spreadDistance = 0] = lengths
      return { offsetX, offsetY, blurRadius, spreadDistance, color, inset }
    })
    // HeroUI uses "0 0 0 0 transparent" to mean "no shadow"
    .filter((shadow) => shadow.color !== 'transparent')
}

function shadowsIn(block: string): Record<string, Shadow[]> {
  const result: Record<string, Shadow[]> = {}
  for (const name of ['surface', 'overlay', 'field']) {
    result[name] = parseShadowList(find(block, new RegExp(`--${name}-shadow:\\s*([^;]+);`), `--${name}-shadow`)[1])
  }
  return result
}
const lightBlock = find(variablesCss, /@variant light\s*{([\s\S]*?)\n\s{4}}/, 'the light theme block')[1]
const darkBlock = find(variablesCss, /@variant dark\s*{([\s\S]*?)\n\s{4}}/, 'the dark theme block')[1]
const heroShadows = { light: shadowsIn(lightBlock), dark: shadowsIn(darkBlock) }

// --- Motion (component animation files). Durations are in milliseconds, as HeroUI writes them. ---
const switchConstants = read('src/components/switch/switch.constants.ts')
const pressAnimation = read('src/components/pressable-feedback/pressable-feedback.animation.ts')
const dialogAnimation = read('src/helpers/internal/hooks/use-popup-dialog-content-animation.ts')
const overlayAnimation = read('src/helpers/internal/hooks/use-popup-overlay-animation.ts')
const dialogTypes = read('src/components/dialog/dialog.types.ts')

const switchDuration = Number(find(switchConstants, /ANIMATION_DURATION\s*=\s*(\d+)/, 'the switch duration')[1])
const switchEasing = find(switchConstants, /Easing\.bezier\(([^)]*)\)/, 'the switch easing')[1].split(',').map(Number)
const switchSpring = find(switchConstants, /DEFAULT_SPRING_CONFIG\s*=\s*{\s*damping:\s*(\d+),\s*stiffness:\s*(\d+),\s*mass:\s*(\d+)/, 'the switch spring')
const [springDamping, springStiffness, springMass] = switchSpring.slice(1, 4).map(Number)
const pressScale = Number(find(pressAnimation, /defaultValue:\s*(0\.\d+),/, 'the press scale')[1])
const pressDuration = Number(find(pressAnimation, /defaultValue:\s*{\s*duration:\s*(\d+),\s*easing:\s*Easing\.out/, 'the press duration')[1])
const highlightOpacity = Number(find(pressAnimation, /defaultValue:\s*\[0, (0\.\d+)\] as \[number, number\]/, 'the press highlight opacity')[1])
const highlightDuration = Number(find(pressAnimation, /defaultValue:\s*{\s*duration:\s*(\d+)\s*}/, 'the press highlight duration')[1])
const dialogEnter = Number(find(dialogAnimation, /easing:\s*Easing\.out\(Easing\.ease\),[\s\S]*?\.duration\((\d+)\)/, 'the dialog enter duration')[1])
const dialogExit = Number(find(dialogAnimation, /easing:\s*Easing\.in\(Easing\.ease\),[\s\S]*?\.duration\((\d+)\)/, 'the dialog exit duration')[1])
const overlayEnter = Number(find(overlayAnimation, /FadeIn\.duration\((\d+)\)/, 'the backdrop fade-in')[1])
const overlayExit = Number(find(overlayAnimation, /FadeOut\.duration\((\d+)\)/, 'the backdrop fade-out')[1])
const dialogScale = Number(find(dialogTypes, /scale:\s*{\s*value:\s*\[(0\.\d+),/, 'the dialog scale')[1])

// NitroUI's animateSpring takes a damping ratio (1 = no bounce), not damping/stiffness/mass.
const switchDampingRatio = round(Math.min(1, springDamping / (2 * Math.sqrt(springStiffness * springMass))))

// --- Tailwind v4 defaults that HeroUI relies on (from tailwindcss/theme.css) ---
const tailwindSpacingUnit = 4 // --spacing: 0.25rem
const tailwindFontSize = {
  xs: [12, 16], sm: [14, 20], base: [16, 24], lg: [18, 28], xl: [20, 28], '2xl': [24, 32], '3xl': [30, 36], '4xl': [36, 40],
} as const
const tailwindTrackingTight = -0.025 // em

let commit = 'unknown'
try { commit = execSync('git rev-parse HEAD', { cwd: heroRoot }).toString().trim() } catch {}

const json = (value: unknown) => JSON.stringify(value, null, 2)
// One shadow per line keeps the generated file readable
const shadowJson = (themes: typeof heroShadows) =>
  `{\n${Object.entries(themes).map(([theme, groups]) => `  ${theme}: {\n${Object.entries(groups).map(([name, list]) =>
    `    ${name}: [${list.map((shadow) => `\n      ${JSON.stringify(shadow)},`).join('')}${list.length ? '\n    ' : ''}],`).join('\n')}\n  },`).join('\n')}\n}`

const output = `// Adapted from HeroUI Native (Apache-2.0) commit ${commit}; see HEROUI-NOTICE.md.
// GENERATED by scripts/heroui-tokens.ts. Don't edit by hand; re-run the script instead.
// All lengths are in points (1rem = ${remInPoints}). Durations are in milliseconds.

/** HeroUI's spacing step. \`space(3)\` is Tailwind's \`p-3\` = 12 points. */
export const spacingUnit = ${tailwindSpacingUnit}
export const space = (steps: number) => steps * spacingUnit

/** Corner radii. \`field\` is for text inputs; \`full\` makes a circle or capsule. */
export const radius = ${json(radius)} as const

/** Font size and its line height, in points. */
export const fontSize = ${json(Object.fromEntries(Object.entries(tailwindFontSize).map(([name, [size]]) => [name, size])))} as const
export const lineHeight = ${json(Object.fromEntries(Object.entries(tailwindFontSize).map(([name, [, height]]) => [name, height])))} as const

/** HeroUI's font weights, in NitroUI's names. */
export const fontWeight = {
  normal: 'regular',
  medium: 'medium',
  semibold: 'semibold',
  bold: 'bold',
} as const

/** Headings use tight tracking in HeroUI (in em). NitroUI's Text has no letter spacing yet, so it's unused. */
export const letterSpacingTight = ${tailwindTrackingTight}

export const borderWidth = {
  default: ${borderWidth},
  field: ${fieldBorderWidth},
} as const

/** Opacity of anything disabled. */
export const disabledOpacity = ${disabledOpacity}

/** HeroUI's own shadows, for reference. Components use the Aquilla shadows in colors.ts instead. */
export const heroShadows = ${shadowJson(heroShadows)} as const

export const motion = {
  /** Press feedback: shrink to this scale, then spring back. */
  pressScale: ${pressScale},
  pressDuration: ${pressDuration},
  /** HeroUI also flashes a highlight over pressed things at this opacity. */
  pressHighlightOpacity: ${highlightOpacity},
  pressHighlightDuration: ${highlightDuration},
  /** Switch track colour change. HeroUI's curve is cubic-bezier(${switchEasing.join(', ')}). */
  switchDuration: ${switchDuration},
  switchEasing: ${JSON.stringify(switchEasing)},
  /** Switch thumb slide. HeroUI: damping ${springDamping}, stiffness ${springStiffness}, mass ${springMass}. */
  switchDampingRatio: ${switchDampingRatio},
  /** Dialogs grow from this scale while fading in. */
  dialogScale: ${dialogScale},
  dialogEnterDuration: ${dialogEnter},
  dialogExitDuration: ${dialogExit},
  backdropEnterDuration: ${overlayEnter},
  backdropExitDuration: ${overlayExit},
} as const
`

writeFileSync(outFile, output)
console.log(`Wrote ${outFile} from HeroUI Native ${commit}`)
