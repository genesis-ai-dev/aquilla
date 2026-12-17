// Sign in's server (independent review, Dec 14; q321, Dec 17): Sign in never shows a server picker, on any build.
// Admins switch in Preferences; Sign in then opens on their choice.

import { describe, expect, test } from 'bun:test'
import { signInServers } from '../src/components/signInServers'

describe('Sign in servers', () => {
  test('a build for other people opens on Aquilla with no picker', () => {
    expect(signInServers({ testBuild: false })).toEqual({ start: 'aquilla', showPicker: false })
  })
  test('a test build opens on Aquilla dev, with no picker', () => {
    expect(signInServers({ testBuild: true })).toEqual({ start: 'dev', showPicker: false })
  })
  test('an admin’s stored choice opens there, with no picker, on any build', () => {
    expect(signInServers({ testBuild: false, adminChoice: 'dev' })).toEqual({ start: 'dev', showPicker: false })
    expect(signInServers({ testBuild: true, adminChoice: 'local' })).toEqual({ start: 'local', showPicker: false })
  })
})
