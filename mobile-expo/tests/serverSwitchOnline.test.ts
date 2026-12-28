// Signing in to another server after the last one went unreachable (Dec 15, on the emulator): the sample has no
// /health to ask, so nothing ever said "online" again and the sample's projects stayed "opens when you're back
// online" for good. The old server's verdict goes when the server changes.

import { afterAll, expect, test } from 'bun:test'
import { checkConnection, onReach, setFetcher, setProbeUrl, type Fetcher } from '../src/data/net'

const realFetch: Fetcher = (url, init) => fetch(url, init) as never
afterAll(() => {
  setFetcher(realFetch)
  setProbeUrl(undefined)
})

test('switching from an unreachable server to the sample is online again', async () => {
  const heard: boolean[] = []
  const off = onReach((ok) => heard.push(ok))
  setFetcher(() => Promise.reject(new Error('no route')))
  setProbeUrl('http://10.0.2.2:9302/health')
  expect(await checkConnection()).toBe(false)
  expect(heard.at(-1)).toBe(false)
  setProbeUrl(undefined) // the sample
  expect(heard.at(-1)).toBe(true)
  off()
})
