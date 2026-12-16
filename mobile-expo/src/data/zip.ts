// Zip files in and out, for Word export (a .docx is a zip of XML parts) and for imports that come as packages (a Word
// document, a Paratext project .zip). JSZip is plain JavaScript, so it runs the same on a phone and in tests; the
// website's own readers need the browser's DecompressionStream, which a phone doesn't have.

import JSZip from 'jszip'

/** The parts zipped, in the order given ([Content_Types].xml first, as Word writes it). */
export async function zipFiles(files: Record<string, string>): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const name of Object.keys(files)) zip.file(name, files[name]!)
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

/**
 * The most a package may unpack to on a phone. A small .zip can unpack to gigabytes (a "zip bomb", or just a huge
 * project); past this the phone says so instead of running out of memory.
 */
export const MAX_UNZIPPED_BYTES = 160 * 1024 * 1024

const TOO_BIG = 'That package unpacks to more than a phone can hold. Import it on a computer.'

/**
 * A zip's members, by path. Throws a plain-words Error when the bytes aren't a zip, or when the members (as the zip
 * declares them, then as they are actually read) add up to more than `limit` bytes.
 */
export async function readZip(bytes: Uint8Array | ArrayBuffer, limit = MAX_UNZIPPED_BYTES): Promise<{ names: string[]; text: (name: string) => Promise<string | null> }> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(bytes)
  } catch {
    throw new Error('That file isn’t a package the phone can open (it should be a .zip inside).')
  }
  const names = Object.keys(zip.files).filter((n) => !zip.files[n]!.dir)
  const declared = names.reduce((n, name) => n + ((zip.files[name] as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0), 0)
  if (declared > limit) throw new Error(TOO_BIG)
  // A zip can declare sizes it doesn't keep to: what is really read counts too
  let read = 0
  return {
    names,
    text: async (name) => {
      const f = zip.files[name]
      if (!f) return null
      const t = await f.async('string')
      read += t.length
      if (read > limit) throw new Error(TOO_BIG)
      return t
    },
  }
}
