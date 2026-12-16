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

/** A zip's members, by path. Throws a plain-words Error when the bytes aren't a zip. */
export async function readZip(bytes: Uint8Array | ArrayBuffer): Promise<{ names: string[]; text: (name: string) => Promise<string | null> }> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(bytes)
  } catch {
    throw new Error('That file isn’t a package the phone can open (it should be a .zip inside).')
  }
  const names = Object.keys(zip.files).filter((n) => !zip.files[n]!.dir)
  return { names, text: async (name) => (zip.files[name] ? zip.files[name]!.async('string') : null) }
}
