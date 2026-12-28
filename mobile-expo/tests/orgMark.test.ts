import { describe, expect, it } from 'bun:test'
import { colorFromName, initialsFromName } from '../../src/lib/avatar-utils'
import { orgColor, orgInitials } from '../src/data/orgMark'

// The website's own functions are the reference: the phone must give every organization the same letters and colour.
const NAMES = ['Come and See', 'Biblica', 'Living on the Edge', '  Aquilla Demo  ', 'sam’s workspace', 'Équipe Côte d’Ivoire', 'Wycliffe Associates USA', 'a', '', 'Ñandutí', 'The Chosen 207', '日本語チーム']

describe('organization marks match the website', () => {
  it('letters', () => {
    for (const n of NAMES) expect(orgInitials(n)).toBe(initialsFromName(n))
  })
  it('colours', () => {
    for (const n of NAMES) expect(orgColor(n)).toBe(colorFromName(n))
  })
  it('known examples', () => {
    expect(orgInitials('Come and See')).toBe('CS')
    expect(orgInitials('Biblica')).toBe('BI')
    expect(orgInitials('')).toBe('?')
    expect(orgColor('Biblica')).toMatch(/^hsl\(\d+, 55%, 45%\)$/)
  })
})
