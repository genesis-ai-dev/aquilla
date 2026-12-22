// Findings 19-23 (Dec 16 review): the organization's floors and the project's own line and timing rules, read from the
// project's settings response the way the website reads them (orgPolicy, importFloor, orgMediaDefaults).
import { describe, expect, test } from 'bun:test'
import { rulesFrom } from '../src/data/httpServer'
import { can, whyNot } from '../src/data/permissions'

const rec = { role: { level: 500, name: 'project_lead' } }

describe('what a project inherits from its organization', () => {
  test('export, import and assignment floors come from the settings response', () => {
    const { policy } = rulesFrom(rec, {}, { orgPolicy: { exportMinRole: 600, importMinRole: 500, assignmentMinRole: 600 }, importFloor: { org: 500, project: 600, effective: 600 } })
    expect(policy).toMatchObject({ exportMinRole: 600, importMinRole: 600, assignmentMinRole: 600 })
  })
  test('the timing lock and line editing follow the org default when the project sets none; the project’s own wins', () => {
    expect(rulesFrom(rec, {}, { orgMediaDefaults: { timingLocked: false, cellEditingFloor: 'project_lead' } }).policy).toMatchObject({ timingLocked: false, cellEditingFloor: 'project_lead' })
    expect(rulesFrom(rec, { timingLocked: true, cellEditingFloor: 'maintainer' }, { orgMediaDefaults: { timingLocked: false, cellEditingFloor: 'project_lead' } }).policy).toMatchObject({ timingLocked: true, cellEditingFloor: 'maintainer' })
    // Nothing set anywhere: locked, and no one edits lines
    const none = rulesFrom(rec, {}, {}).policy
    expect(none.timingLocked).toBe(true)
    expect(none.cellEditingFloor).toBeUndefined()
  })
})

describe('the rules on the phone', () => {
  test('export (19): the org’s floor; none set = everyone; the original upload needs Maintainer unless lowered', () => {
    expect(can('viewer', 'export', {})).toBe(true)
    expect(can('contributor', 'export', { exportMinRole: 500 })).toBe(false)
    expect(can('project_lead', 'export', { exportMinRole: 500 })).toBe(true)
    expect(whyNot('export', [], { exportMinRole: 500 })).toContain('Project leads and above export')
    expect(can('project_lead', 'downloadOriginal', {})).toBe(false)
    expect(can('maintainer', 'downloadOriginal', {})).toBe(true)
    expect(can('project_lead', 'downloadOriginal', { exportMinRole: 500 })).toBe(true)
  })
  test('import (20): Project lead by default, raised by the org or project', () => {
    expect(can('project_lead', 'importSource', {})).toBe(true)
    expect(can('contributor', 'importSource', {})).toBe(false)
    expect(can('project_lead', 'importSource', { importMinRole: 600 })).toBe(false)
    expect(whyNot('importSource', [], { importMinRole: 600 })).toContain('Maintainers')
  })
  test('assign work (21): the org’s assignment floor', () => {
    expect(can('project_lead', 'assignWork', {})).toBe(true)
    expect(can('project_lead', 'assignWork', { assignmentMinRole: 600 })).toBe(false)
    expect(can('maintainer', 'assignWork', { assignmentMinRole: 600 })).toBe(true)
  })
  test('timing lock (22): a contributor may move a line someone added by hand, not an imported one', () => {
    expect(can('contributor', 'retime', { timingLocked: true })).toBe(false)
    expect(can('contributor', 'retime', { timingLocked: true }, undefined, { userAdded: true })).toBe(true)
    expect(can('reviewer', 'retime', { timingLocked: true }, undefined, { userAdded: true })).toBe(false)
    expect(can('contributor', 'retime', { timingLocked: false })).toBe(true)
  })
  test('lines (23): the project’s tier; unset or none = no one', () => {
    expect(can('owner', 'changeLines', {})).toBe(false)
    expect(can('owner', 'changeLines', { cellEditingFloor: 'none' })).toBe(false)
    expect(can('contributor', 'changeLines', { cellEditingFloor: 'contributor' })).toBe(true)
    expect(can('reviewer', 'changeLines', { cellEditingFloor: 'contributor' })).toBe(false)
    // The static source.cell.create floor still applies underneath the most open tier
    expect(can('viewer', 'changeLines', { cellEditingFloor: 'commenter' })).toBe(false)
  })
})

test('a line someone added by hand is known as one when read from the server', async () => {
  const { fileFromRows } = await import('../src/data/cells')
  const row = (cellId: string, metadata: Record<string, unknown> | null) => ({ cellId, side: 'source' as const, value: 'x', type: null, canonicalRef: null, eventId: `e-${cellId}`, sourceEventId: null, lastEditor: null, lastEditAt: 1, validated: false, metadata })
  const { lines } = fileFromRows({ fileId: 'f', name: 'F', sourceLanguage: '', targetLanguage: '' }, [row('a', null), row('b', { aquillaOrigin: { kind: 'user-insert' } })], [])
  expect(lines['f|a']!.userAdded).toBeUndefined()
  expect(lines['f|b']!.userAdded).toBe(true)
})
