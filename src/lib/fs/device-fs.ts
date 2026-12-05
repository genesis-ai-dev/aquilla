// AQU-2835: where the device caches (audio bytes, waveform peaks) keep their
// files. One rule: OPFS when the page can write it; otherwise IndexedDB
// (Safari below 26: OPFS opens but can't be written from the page); otherwise
// no cache, as before (audio still plays and decodes, from the network).
//
// When OPFS won't open at all (Safari Private Browsing and similar), the
// caches stay off and the private-mode notice shows, exactly as before.

import { createOpfsFs, opfsCanWriteFromPage, type OpfsFs } from "./opfs-fs"
import { createIdbFs, idbFsAvailable } from "./idb-fs"
import { markOpfsUnavailable } from "@/lib/storage/opfs-availability"

export type DeviceFsKind = "opfs" | "idb"

export interface DeviceFsDeps {
  getDirectory?: () => Promise<FileSystemDirectoryHandle | undefined>
  idbAvailable?: () => Promise<boolean>
}

/** The store a device cache writes to, and which kind it is; null = none.
 *  For OPFS, also its directory (a byte range of a file is read through it). */
export async function openDeviceFs(
  deps: DeviceFsDeps = {},
): Promise<{ fs: OpfsFs; kind: DeviceFsKind; dir?: FileSystemDirectoryHandle } | null> {
  let handle: FileSystemDirectoryHandle | undefined
  try {
    handle = await (deps.getDirectory ? deps.getDirectory() : navigator.storage?.getDirectory?.())
  } catch {
    markOpfsUnavailable()
    return null
  }
  if (!handle) {
    markOpfsUnavailable()
    return null
  }
  if (await opfsCanWriteFromPage(handle)) return { fs: createOpfsFs(handle), kind: "opfs", dir: handle }
  // The fallback: the same files in IndexedDB.
  if (await (deps.idbAvailable ?? idbFsAvailable)()) return { fs: createIdbFs(), kind: "idb" }
  return null
}
