// Dec 14 (Sam): "the save data button in settings actually just opens the preferences settings page. it should be a
// toggle." Every Data saver entry is the same real switch, bound to one stored setting; Preferences reflects it.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { SessionStore } from '../src/state/session'
import { MemoryStorage } from '../src/data/storage'
import { combineDataSaver, DATA_SAVER_BY_PHONE, DATA_SAVER_SUB, dataSaverRow, setDataSaver } from '../src/data/dataSaver'

const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')

describe('Data saver switch everywhere', () => {
  test('toggling from the settings entry changes the stored setting, and Preferences reads the same one', async () => {
    const storage = new MemoryStorage()
    const session = new SessionStore(storage)
    await session.signIn({ id: 'sample', label: 'Sample' }, 'sam', 'x').catch(() => undefined)
    const store = await session.openProject('sample')
    const was = session.prefs.saveMobileData
    setDataSaver(session, !was)
    expect(session.prefs.saveMobileData).toBe(!was)
    if (store) expect(store.settings.saveMobileData).toBe(!was)
    // Preferences draws its switch from session.prefs.saveMobileData through the same row
    expect(dataSaverRow(combineDataSaver(session.prefs.saveMobileData, { metered: true, restrictBackground: 'disabled' })).value).toBe(!was)
    setDataSaver(session, was)
    expect(session.prefs.saveMobileData).toBe(was)
    // It persists: a new session on the same storage reads it back
    setDataSaver(session, true)
    await new Promise((r) => setTimeout(r, 50))
    expect(new SessionStore(storage).prefs.saveMobileData).toBe(true)
  })

  test('the phone’s Data Saver: on, greyed, and the short line says why', () => {
    const row = dataSaverRow(combineDataSaver(false, { metered: true, restrictBackground: 'enabled' }))
    expect(row).toMatchObject({ label: 'Data saver', value: true, switchDisabled: true, sub: DATA_SAVER_BY_PHONE })
    const own = dataSaverRow(combineDataSaver(false, { metered: false, restrictBackground: 'disabled' }))
    expect(own).toMatchObject({ value: false, switchDisabled: false, sub: DATA_SAVER_SUB })
  })

  // Reads the NitroUI screens' source; comes back when that screen is ported to Expo (stage 2).
  test.todo('the You tab and Preferences draw the same switch; nothing opens Preferences instead', () => {
    const tabs = src('screens/frame/TabsScreen.tsx')
    expect(tabs).toContain('<DataSaverRow session={session} />')
    expect(tabs).not.toMatch(/'Save data'/)
    expect(src('screens/settings/PreferencesScreen.tsx')).toContain('<DataSaverRow session={session} withPhoneLink')
    expect(src('screens/connection.tsx')).toContain('useDataSaver(session.prefs.saveMobileData)')
  })

  // Reads the NitroUI screens' source; comes back when that screen is ported to Expo (stage 2).
  test.todo('no old wording left', () => {
    for (const f of ['screens/frame/TabsScreen.tsx', 'screens/settings/PreferencesScreen.tsx', 'screens/connection.tsx', 'screens/frame/FrameSheets.tsx']) {
      expect(src(f)).not.toMatch(/Save data|Save mobile data|setSaveData/)
    }
  })
})
