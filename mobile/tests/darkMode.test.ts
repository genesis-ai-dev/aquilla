// Dark mode (Sam, Dec 14: "dark mode isn't working"). Preferences → Theme was stored but never read; the recorder and
// the timeline were drawn in the laptop's light colours whatever the scheme.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolveScheme, themeMode } from '../src/design/theme'
import { SessionStore } from '../src/app/session'
import { MemoryStorage } from '../src/data/storage'

const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')

describe('theme resolver', () => {
  test('Follow the phone uses the phone’s scheme', () => {
    expect(resolveScheme('system', 'dark')).toBe('dark')
    expect(resolveScheme('system', 'light')).toBe('light')
    expect(resolveScheme(undefined, 'dark')).toBe('dark')
    expect(resolveScheme('system', undefined)).toBe('light')
  })
  test('Light and Dark win over the phone', () => {
    expect(resolveScheme('dark', 'light')).toBe('dark')
    expect(resolveScheme('light', 'dark')).toBe('light')
  })
  test('the choice is a live store that tells its listeners once per change', () => {
    let n = 0
    const off = themeMode.subscribe(() => n++)
    themeMode.set('dark')
    themeMode.set('dark')
    expect(themeMode.get()).toBe('dark')
    themeMode.set('system')
    off()
    expect(n).toBe(2)
  })
  test('the preference defaults to Follow the phone and is kept on the phone', () => {
    const storage = new MemoryStorage()
    const a = new SessionStore(storage)
    expect(a.prefs.theme).toBe('system')
    a.setPrefs({ theme: 'dark' })
    expect(new SessionStore(storage).prefs.theme).toBe('dark')
  })
  test('the app reads the preference, and every colour goes through useScheme', () => {
    expect(src('app/state.tsx')).toContain('themeMode.set(choice)')
    expect(src('design/colors.ts')).toContain('resolveScheme(choice, system)')
    expect(src('design/aquilla.ts')).toContain('palettes[useScheme()]')
  })
  test('the tokens have dark values', () => {
    const c = src('design/colors.ts')
    expect(c).toContain('const dark: ThemeColors')
    expect(c).toContain("surface: '#161D28'")
  })
})

describe('the recorder and timeline in dark', () => {
  test('no light surface is hard-coded in the recorder', () => {
    const rec = src('screens/audio/RecordScreen.tsx')
    expect(rec).not.toContain("'#FFFFFF'")
    expect(rec).not.toContain("'#FAFAFB'")
    expect(rec).not.toContain('DESK.')
  })
  test('the timeline canvas gets its colours from the scheme', () => {
    const media = src('screens/audio/MediaScreen.tsx')
    expect(media).toContain('modelColors(p, D)')
    const kt = readFileSync(new URL('../Modules/MediaNative/android/src/main/java/com/margelo/nitro/app/medianative/TimelineCanvas.kt', import.meta.url), 'utf8')
    expect(kt).toContain('kPanel = col("kPanel", kPanel)')
  })
})
