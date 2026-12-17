// Sign in's server picker (independent review, Dec 14): every user was shown dev, a local http server and the sample,
// and Sign in opened on Aquilla dev. Only test builds and admins who chose a server see the picker now.

import { describe, expect, test } from 'bun:test'
import { signInServers } from '../src/components/signInServers'

describe('Sign in servers', () => {
  test('a build for other people opens on Aquilla with no picker', () => {
    expect(signInServers({ testBuild: false })).toEqual({ start: 'aquilla', showPicker: false })
  })
  test('a test build opens on Aquilla dev with the picker', () => {
    expect(signInServers({ testBuild: true })).toEqual({ start: 'dev', showPicker: true })
  })
  test('an admin’s stored choice opens there with the picker, on any build', () => {
    expect(signInServers({ testBuild: false, adminChoice: 'dev' })).toEqual({ start: 'dev', showPicker: true })
    expect(signInServers({ testBuild: true, adminChoice: 'local' })).toEqual({ start: 'local', showPicker: true })
  })
})
