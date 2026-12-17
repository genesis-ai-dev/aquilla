// Every screen sits inside a Stack.Protected group of src/app/_layout.tsx: Expo Router adds a screen that isn't
// named there outside the guards, so a signed-out phone could open on it (Dec 16: Check file instead of Sign in).

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const APP = join(import.meta.dir, '../src/app')

function screens(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return n.startsWith('(') ? [] : screens(p)
    if (!n.endsWith('.tsx') || n === '_layout.tsx') return []
    return [relative(APP, p).replace(/\.tsx$/, '')]
  })
}

test('every screen is named inside a guarded group of the root layout', () => {
  const layout = readFileSync(join(APP, '_layout.tsx'), 'utf8')
  const guarded = [...layout.matchAll(/<Stack\.Protected[\s\S]*?<\/Stack\.Protected>/g)].map((m) => m[0]).join('\n')
  const named = new Set([...guarded.matchAll(/name="([^"]+)"/g)].map((m) => m[1]))
  expect(screens(APP).filter((s) => !named.has(s))).toEqual([])
})
