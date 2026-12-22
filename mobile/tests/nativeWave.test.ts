// The recorder's waveforms with a real signal (Dec 14, S23: blocky while recording, a sawtooth after Stop). The phone's
// emulator has a silent microphone, so a known WAV — speech-like syllables, pauses, a quiet word and a sine sweep — is
// fed through the same code the phone runs, and compared with levels worked out independently from the same file:
//   - the Kotlin side (PeakFold, LevelWindows, waveColumns) is compiled from Modules/ and run on the JVM
//     (tests/native/WaveformsTest.kt), when this Mac has a JDK and Gradle's cached Kotlin compiler;
//   - the screen's side (data/liveWave.ts) runs here.

import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { LEVELS_PER_SEC, liveShape, scaleToLoudest, thinMax } from '../src/data/liveWave'
import { RATE, speechLike, wavBytes } from './native/speechLike'

/** The loudest |sample| in each 20 ms, worked out here (independently of the phone's code). */
function windowPeaks(s: Int16Array, rate = RATE): number[] {
  const w = rate / LEVELS_PER_SEC
  const out: number[] = []
  for (let a = 0; a + w <= s.length; a += w) {
    let m = 0
    for (let i = a; i < a + w; i++) m = Math.max(m, Math.abs(s[i]!))
    out.push(m / 32767)
  }
  return out
}

describe('the live waveform (screen side)', () => {
  const levels = windowPeaks(speechLike())

  test('scaled to the loudest moment so far, as on the laptop', () => {
    const shape = liveShape(levels.slice(0, 285))
    expect(Math.max(...shape)).toBeCloseTo(1, 6)
    const loud = Math.max(...levels.slice(0, 285))
    shape.forEach((v, i) => expect(v).toBeCloseTo(levels[i]! / loud, 6))
  })

  test('a quiet take is scaled up at most 20 times; silence stays a line', () => {
    expect(scaleToLoudest([0, 0.01, 0.02])).toEqual([0, 0.2, 0.4])
    expect(scaleToLoudest([0, 0])).toEqual([0, 0])
  })

  test('every level reaches the screen until a long take is thinned, keeping each stretch’s loudest', () => {
    expect(liveShape(levels.slice(0, 400)).length).toBe(400)
    const long = Array.from({ length: 50 * 60 * 3 }, (_, i) => (i % 97 === 0 ? 0.9 : 0.1))
    const thin = thinMax(long, 1024)
    expect(thin.length).toBe(1024)
    expect(thin.filter((v) => v === 0.9).length).toBe(Array.from({ length: 1024 }).filter((_, i) => long.slice(Math.floor((i * long.length) / 1024), Math.floor(((i + 1) * long.length) / 1024)).includes(0.9)).length)
  })
})

/** Gradle's cached jars (the Kotlin compiler the Android build uses), or undefined. */
function jar(group: string, name: string, version?: string): string | undefined {
  const root = join(homedir(), '.gradle/caches/modules-2/files-2.1', group, name)
  if (!existsSync(root)) return undefined
  const versions = readdirSync(root).filter((v) => !version || v === version).sort()
  for (const v of versions.reverse()) {
    for (const h of readdirSync(join(root, v))) {
      const f = readdirSync(join(root, v, h)).find((x) => x.endsWith('.jar') && !x.includes('sources'))
      if (f) return join(root, v, h, f)
    }
  }
  return undefined
}

const java = ['/opt/homebrew/opt/openjdk@17/bin/java', '/opt/homebrew/opt/openjdk@21/bin/java', process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin/java') : ''].find((p) => p && existsSync(p))
const compiler = jar('org.jetbrains.kotlin', 'kotlin-compiler-embeddable', '2.2.10')
const stdlib = jar('org.jetbrains.kotlin', 'kotlin-stdlib', '2.2.10')
const deps = [compiler, stdlib, jar('org.jetbrains.kotlin', 'kotlin-script-runtime', '2.2.10'), jar('org.jetbrains.kotlin', 'kotlin-reflect', '2.2.0'), jar('org.jetbrains.kotlin', 'kotlin-daemon-embeddable', '2.2.10'), jar('org.jetbrains.kotlinx', 'kotlinx-coroutines-core-jvm'), jar('org.jetbrains', 'annotations', '13.0')]
const haveKotlin = !!java && deps.every(Boolean)

describe.skipIf(!haveKotlin)('the native waveform code, with a real WAV (JVM)', () => {
  test(
    'captured peaks, live levels and drawn columns match the file',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'aq-wave-'))
      const wav = join(dir, 'speech-like.wav')
      writeFileSync(wav, wavBytes(speechLike()))
      const mod = join(import.meta.dir, '..', 'Modules')
      const sources = [
        join(mod, 'AudioNative/android/src/main/java/com/margelo/nitro/app/audionative/PeakFold.kt'),
        join(mod, 'MediaNative/android/src/main/java/com/margelo/nitro/app/medianative/WaveColumns.kt'),
        join(import.meta.dir, 'native/WaveformsTest.kt'),
      ]
      execFileSync(java!, ['-cp', deps.join(':'), 'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler', ...sources, '-d', join(dir, 'out'), '-no-reflect', '-no-stdlib', '-classpath', stdlib!, '-nowarn'], { stdio: 'pipe' })
      let out = ''
      try {
        out = execFileSync(java!, ['-cp', `${join(dir, 'out')}:${stdlib}`, 'WaveformsTestKt', wav], { encoding: 'utf8' })
      } catch (e) {
        out = String((e as { stdout?: string }).stdout ?? e)
      }
      expect(out).toContain('ok')
      expect(out).not.toContain('FAIL')
    },
    120_000,
  )
})
