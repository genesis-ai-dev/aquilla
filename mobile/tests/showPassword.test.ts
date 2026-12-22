// Dec 14: the eye button at the end of a password field (sign-in). Hidden by default; a tap shows the letters, the
// icon becomes eye-off, and the words match the laptop's RevealableInput.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { reveal } from '../src/ui/reveal'
import { icons } from '../src/ui/icons'

describe('show password', () => {
  test('hidden: the eye, "Show password", letters hidden', () => {
    expect(reveal(false)).toEqual({ icon: 'eye', label: 'Show password', kind: 'password' })
  })
  test('shown: eye-off, "Hide password", letters shown', () => {
    expect(reveal(true)).toEqual({ icon: 'eye-off', label: 'Hide password', kind: 'password-shown' })
  })
  test('both icons are in the app', () => {
    expect(icons['eye']).toBeDefined()
    expect(icons['eye-off']).toBeDefined()
  })
  test('the laptop uses the same words', () => {
    const web = readFileSync(new URL('../../src/components/ui/revealable-input.tsx', import.meta.url), 'utf8')
    expect(web).toContain('`Hide ${noun}`')
    expect(web).toContain('`Show ${noun}`')
  })
  test('a secure field starts hidden and draws the eye button', () => {
    const frame = readFileSync(new URL('../src/ui/frame.tsx', import.meta.url), 'utf8')
    expect(frame).toContain('const [shown, setShown] = useState(false)')
    expect(frame).toContain('{props.secure ? <RevealButton')
  })
})
