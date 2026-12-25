/**
 * Test fixture: the smallest file `readFontNames` reads as a font — an sfnt
 * header and a `name` table, no glyphs. Used by the root suite and by the auth
 * worker's route tests, so both read the bytes a real upload would carry.
 */

export interface FixtureFontNames {
  family: string
  style: string
  postScriptName?: string
  /** Name IDs 16 and 17, when the face has a typographic family apart from its legacy one. */
  typographicFamily?: string
  typographicStyle?: string
}

export function makeFontBytes(names: FixtureFontNames, flavour: "truetype" | "opentype" = "opentype"): Uint8Array {
  const records: [number, string][] = [
    [1, names.family],
    [2, names.style],
    ...(names.postScriptName ? [[6, names.postScriptName] as [number, string]] : []),
    ...(names.typographicFamily ? [[16, names.typographicFamily] as [number, string]] : []),
    ...(names.typographicStyle ? [[17, names.typographicStyle] as [number, string]] : []),
  ]
  const stringBytes = records.reduce((total, [, text]) => total + text.length * 2, 0)
  const nameLength = 6 + records.length * 12 + stringBytes
  const nameOffset = 12 + 16
  const bytes = new Uint8Array(nameOffset + nameLength)
  const view = new DataView(bytes.buffer)

  view.setUint32(0, flavour === "opentype" ? 0x4f54544f : 0x00010000)
  view.setUint16(4, 1)
  view.setUint32(12, 0x6e616d65)
  view.setUint32(20, nameOffset)
  view.setUint32(24, nameLength)

  view.setUint16(nameOffset, 0)
  view.setUint16(nameOffset + 2, records.length)
  view.setUint16(nameOffset + 4, 6 + records.length * 12)
  let cursor = 0
  records.forEach(([id, text], index) => {
    const record = nameOffset + 6 + index * 12
    view.setUint16(record, 3)
    view.setUint16(record + 2, 1)
    view.setUint16(record + 4, 0x409)
    view.setUint16(record + 6, id)
    view.setUint16(record + 8, text.length * 2)
    view.setUint16(record + 10, cursor)
    const at = nameOffset + 6 + records.length * 12 + cursor
    for (let char = 0; char < text.length; char += 1) view.setUint16(at + char * 2, text.charCodeAt(char))
    cursor += text.length * 2
  })
  return bytes
}
