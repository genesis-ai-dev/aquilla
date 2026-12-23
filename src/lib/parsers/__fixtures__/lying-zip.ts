import JSZip from "jszip"

const CENTRAL_FILE_SIGNATURE = 0x02014b50
const UNCOMPRESSED_SIZE_OFFSET = 24

/** A real ZIP whose central directory declares `declared` bytes for every member. */
export async function buildLyingZip(members: Record<string, Uint8Array>, declared: number): Promise<ArrayBuffer> {
  const zip = new JSZip()
  for (const [name, data] of Object.entries(members)) zip.file(name, data, { createFolders: false })
  const bytes = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
  const view = new DataView(bytes)
  for (let i = 0; i + 46 <= bytes.byteLength; i++) {
    if (view.getUint32(i, true) === CENTRAL_FILE_SIGNATURE) view.setUint32(i + UNCOMPRESSED_SIZE_OFFSET, declared, true)
  }
  return bytes
}
