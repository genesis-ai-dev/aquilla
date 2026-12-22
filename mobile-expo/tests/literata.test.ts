import { expect, test } from 'bun:test'
import { outsideLiterata } from '../src/data/literata'

test('lines Literata can set keep it; African Latin letters switch the whole line to the phone serif', () => {
  expect(outsideLiterata('Blessed is the man')).toBe(false)
  expect(outsideLiterata('Phúc cho người nào chẳng theo mưu kế')).toBe(false)
  expect(outsideLiterata('Блажен муж ŋ ł λόγος')).toBe(false)
  expect(outsideLiterata('Ɔdɔ na ɛyɛ')).toBe(true)
  expect(outsideLiterata('ɓe ɗi ƙasa ɖe')).toBe(true)
  expect(outsideLiterata(undefined)).toBe(false)
})
