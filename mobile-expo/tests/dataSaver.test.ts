import { describe, expect, test } from 'bun:test'
import { combineDataSaver, PhoneDataStore, restrictWord, type RestrictBackground } from '../src/data/dataSaver'

// Data saver (Sam, Dec 14): the app's switch × the phone's Data Saver × metered network × Unrestricted data
describe('Data saver', () => {
  const statuses: RestrictBackground[] = ['enabled', 'whitelisted', 'disabled']
  for (const appOn of [true, false])
    for (const metered of [true, false])
      for (const restrictBackground of statuses) {
        const phoneHoldsBack = restrictBackground === 'enabled' && metered
        test(`switch ${appOn ? 'on' : 'off'}, ${metered ? 'metered' : 'Wi-Fi'}, phone Data Saver ${restrictBackground}`, () => {
          const s = combineDataSaver(appOn, { metered, restrictBackground })
          // the phone turns it on only when its Data Saver holds this app back on a metered network
          expect(s.byPhone).toBe(phoneHoldsBack)
          expect(s.on).toBe(appOn || phoneHoldsBack)
          // downloads wait only on a metered network (the Wi-Fi gap: never on Wi-Fi, whatever the switch says)
          expect(s.holdBack).toBe((appOn || phoneHoldsBack) && metered)
        })
      }

  test('on the "Unrestricted data" list the phone never turns it on', () => {
    expect(combineDataSaver(false, { metered: true, restrictBackground: 'whitelisted' })).toEqual({ on: false, byPhone: false, holdBack: false })
  })

  test('without the phone (no native module) the network counts as mobile data: the switch alone decides', () => {
    expect(combineDataSaver(true, undefined)).toEqual({ on: true, byPhone: false, holdBack: true })
    expect(combineDataSaver(false, undefined)).toEqual({ on: false, byPhone: false, holdBack: false })
  })

  test('unknown words from the phone read as Data Saver off', () => {
    expect(restrictWord('enabled')).toBe('enabled')
    expect(restrictWord('whitelisted')).toBe('whitelisted')
    expect(restrictWord('something new')).toBe('disabled')
  })

  test('the phone store tells listeners only about real changes', () => {
    const store = new PhoneDataStore()
    let calls = 0
    store.subscribe(() => calls++)
    store.set({ metered: true, restrictBackground: 'enabled' })
    store.set({ metered: true, restrictBackground: 'enabled' })
    store.set({ metered: false, restrictBackground: 'enabled' })
    expect(calls).toBe(2)
    expect(store.get()).toEqual({ metered: false, restrictBackground: 'enabled' })
  })
})
