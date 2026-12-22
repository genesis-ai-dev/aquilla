// "Use phone's font" (Sam, Dec 14): one switch in Preferences; every bundled face becomes the phone's own at the same
// weight and slant (Literata → system serif, Schibsted Grotesk → system sans); off by default, kept on the phone.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fontMode, fonts, resolveFont, type as styles } from '../src/design/type'
import { SessionStore } from '../src/app/session'
import { MemoryStorage } from '../src/data/storage'

describe("Use phone's font", () => {
  test('off: every style keeps its bundled face', () => {
    for (const s of Object.values(styles)) expect(resolveFont(s.font, false)).toBe(s.font)
  })
  test('on: each face becomes the system one at the same weight and slant', () => {
    expect(resolveFont(fonts.lit, true) as string).toBe('system_serif_400')
    expect(resolveFont(fonts.litText, true) as string).toBe('system_serif_400')
    expect(resolveFont(fonts.litSemibold, true) as string).toBe('system_serif_600')
    expect(resolveFont(fonts.litItalic, true) as string).toBe('system_serif_400_italic')
    expect(resolveFont(fonts.grot, true) as string).toBe('system_sans_400')
    expect(resolveFont(fonts.grotSemi, true) as string).toBe('system_sans_600')
    expect(resolveFont(fonts.grotBold, true) as string).toBe('system_sans_700')
    // italic styles stay italic, bold stays bold
    expect(resolveFont(styles.headingSource.font, true) as string).toContain('_italic')
    expect(resolveFont(styles.button.font, true) as string).toBe('system_sans_700')
    for (const s of Object.values(styles)) expect(resolveFont(s.font, true) as string).toMatch(/^system_(sans|serif)_\d{3}(_italic)?$/)
  })
  test('the mode switches live and tells its listeners once per change', () => {
    let n = 0
    const off = fontMode.subscribe(() => n++)
    fontMode.set(true)
    fontMode.set(true)
    expect(fontMode.get()).toBe(true)
    fontMode.set(false)
    off()
    expect(n).toBe(2)
  })
  test('the preference is off by default and kept on the phone', () => {
    const storage = new MemoryStorage()
    const a = new SessionStore(storage)
    expect(!!a.prefs.systemFont).toBe(false)
    a.setPrefs({ systemFont: true })
    expect(new SessionStore(storage).prefs.systemFont).toBe(true)
  })
  test('the renderer reads the system names (bun patch) and the app sets the mode from the preference', () => {
    const patch = readFileSync(new URL('../patches/nitro-ui-renderer@0.3.0.patch', import.meta.url), 'utf8')
    expect(patch).toContain('Typeface.create(family, weight, italic)')
    expect(readFileSync(new URL('../src/app/state.tsx', import.meta.url), 'utf8')).toContain('fontMode.set(!!session.prefs.systemFont)')
  })
})
