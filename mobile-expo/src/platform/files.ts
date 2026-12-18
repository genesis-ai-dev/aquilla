// Files in and out of the phone, for Import and Export: the phone's own file picker (expo-document-picker), and the
// share sheet for a made file (expo-file-system + expo-sharing). Each is loaded when first used, so a development
// build made before these were added still runs: picking then says so (Import offers Paste the text), and sharing
// falls back to sharing the words themselves.

import { Share } from 'react-native'

export type PickedFile = { name: string; size: number; mimeType: string; uri: string; text: string }

const MAX_TEXT_BYTES = 8 * 1024 * 1024

type Picker = typeof import('expo-document-picker')
type Fs = typeof import('expo-file-system')
type Sharing = typeof import('expo-sharing')

function load<T>(get: () => T): T | undefined {
  try {
    return get()
  } catch {
    return undefined
  }
}

/**
 * Lets the person choose files. `undefined` = this build can't open the picker; [] = cancelled. Text files up to
 * 8 MB come with their words (`text`); anything else (or bigger) has text ''.
 */
export async function pickFiles(types: string[], multiple: boolean, readText = true): Promise<PickedFile[] | undefined> {
  const picker = load<Picker>(() => require('expo-document-picker'))
  const fs = load<Fs>(() => require('expo-file-system'))
  if (!picker) return undefined
  let result: Awaited<ReturnType<Picker['getDocumentAsync']>>
  try {
    result = await picker.getDocumentAsync({ type: types, multiple, copyToCacheDirectory: true })
  } catch {
    return undefined
  }
  if (result.canceled) return []
  const out: PickedFile[] = []
  for (const a of result.assets) {
    let text = ''
    const size = a.size ?? 0
    if (readText && fs && size <= MAX_TEXT_BYTES) {
      try {
        text = await new fs.File(a.uri).text()
      } catch {
        text = ''
      }
    }
    out.push({ name: a.name, size, mimeType: a.mimeType ?? '', uri: a.uri, text })
  }
  return out
}

/** A picked file's words (UTF-8), or undefined when this build can't read files. */
export async function readText(uri: string): Promise<string | undefined> {
  const fs = load<Fs>(() => require('expo-file-system'))
  if (!fs) return undefined
  try {
    return await new fs.File(uri).text()
  } catch {
    return undefined
  }
}

/** A picked file's bytes (Word, a .zip), or undefined when this build can't read files. */
export async function readBytes(uri: string): Promise<Uint8Array | undefined> {
  const fs = load<Fs>(() => require('expo-file-system'))
  if (!fs) return undefined
  try {
    return await new fs.File(uri).bytes()
  } catch {
    return undefined
  }
}

/** A picked file's size in bytes, or undefined when this build can't tell (the picker doesn't always say). */
export function fileSize(uri: string): number | undefined {
  const fs = load<Fs>(() => require('expo-file-system'))
  if (!fs) return undefined
  try {
    return new fs.File(uri).size ?? undefined
  } catch {
    return undefined
  }
}

/** Lets go of the copy the picker put in the cache folder, once it has been sent. Never throws. */
export function dropPickedCopy(uri: string) {
  const fs = load<Fs>(() => require('expo-file-system'))
  if (!fs) return
  try {
    const f = new fs.File(uri)
    if (f.exists) f.delete()
  } catch {
    // Only a cache copy: the phone clears its cache folder itself
  }
}

/** A file path (no file:// scheme), for the native audio module that copies and uploads from paths. */
export function pathOf(uri: string) {
  return decodeURI(uri.replace(/^file:\/\//, ''))
}

/**
 * Hands a made file to the phone's share sheet (Save to Files, Drive, email, a chat). Without the share module, the
 * words themselves are shared (a binary file, such as Word's, can't be). Resolves false when nothing could be shared.
 */
export async function shareFile(fileName: string, contents: string | Uint8Array, mimeType: string, title?: string): Promise<boolean> {
  const fs = load<Fs>(() => require('expo-file-system'))
  const sharing = load<Sharing>(() => require('expo-sharing'))
  if (fs && sharing) {
    try {
      const file = new fs.File(fs.Paths.cache, fileName)
      if (file.exists) file.delete()
      file.create()
      file.write(contents)
      if (await sharing.isAvailableAsync()) {
        await sharing.shareAsync(file.uri, { mimeType, dialogTitle: title ?? fileName })
        return true
      }
    } catch {
      // falls through to sharing the words
    }
  }
  if (typeof contents !== 'string') return false
  try {
    await Share.share({ message: contents, title: title ?? fileName })
    return true
  } catch {
    return false
  }
}

/** The name a downloaded attachment is kept under in the app's cache: its id keeps two files called "scan.pdf" apart. */
export function cachedName(id: string, name: string): string {
  const safe = (s: string) => s.replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^_+|_+$/g, '')
  return `${safe(id).slice(0, 40) || 'file'}-${safe(name).slice(-80) || 'file'}`
}

/**
 * Opens a file from the server inside the app (review #29): downloaded into the app's cache, then shown in the phone's
 * own viewer (Quick Look on iOS; on Android the viewer app gets read access to that one copy), or the share sheet when
 * no viewer takes it. The link, with its token, never goes to a browser, so it's never in a browser's history.
 * Resolves with what to tell the person when it couldn't be opened.
 */
export async function openFromServer(url: string, o: { id: string; name: string; mimeType: string; timeoutMs?: number }): Promise<string | undefined> {
  const fs = load<Fs>(() => require('expo-file-system'))
  if (!fs) return 'This build can’t open files. Update the app.'
  const dir = new fs.Directory(fs.Paths.cache, 'attachments')
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), o.timeoutMs ?? 120_000)
  let file: InstanceType<Fs['File']>
  try {
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true })
    file = await fs.File.downloadFileAsync(url, new fs.File(dir, cachedName(o.id, o.name)), { idempotent: true, signal: abort.signal })
  } catch {
    return abort.signal.aborted ? 'The file took too long to arrive. Try again on a better connection.' : 'Opening a file needs a connection.'
  } finally {
    clearTimeout(timer)
  }
  const mimeType = o.mimeType || undefined
  try {
    if (await fs.File.canPreview(file, { mimeType })) {
      await fs.File.preview(file, { title: o.name, mimeType })
      return undefined
    }
  } catch {
    // falls through to the share sheet
  }
  const sharing = load<Sharing>(() => require('expo-sharing'))
  try {
    if (sharing && (await sharing.isAvailableAsync())) {
      await sharing.shareAsync(file.uri, { mimeType, dialogTitle: o.name })
      return undefined
    }
  } catch {
    // nothing else to try
  }
  return 'No app on this phone opens this kind of file.'
}
