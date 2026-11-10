// AQU-2488 (review, Nov 9): NAMES THAT UNPACK, IN THEIR OWN SCRIPT.
//
// The exports keep a name in its own script ("موسى", "यीशु"), which is right,
// and which also lets through what Windows and macOS refuse when a zip is
// unpacked: a track called "Aux" or a character called "Con" (Windows device
// names), a name ending in a dot or a space, a name too long for the disk
// once its letters are counted in UTF-8 bytes (Hindi and Arabic cost two or
// three a letter), and two names that differ only by case or by how their
// accents are encoded (one file on macOS and Windows). One rule for every
// entry the exports write, and for Data egress's folders.

/** Windows refuses these as a name, with or without an extension (CON.wav,
 *  aux.tar.gz), in any case; COM¹–COM³ and LPT¹–LPT³ too. */
const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i

/** Control characters, bidirectional controls, and what a filesystem cannot
 *  hold in a name. */
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩<>:"/\\|?*]/gu

/** The most UTF-8 bytes one name part may take, with room under the 255 that
 *  macOS, Windows and Linux allow. */
export const MAX_ENTRY_PART_BYTES = 200

const encoder = new TextEncoder()
export const utf8Bytes = (s: string): number => encoder.encode(s).byteLength

/** The user-perceived letters of `s`, so a cut never splits a letter from its
 *  marks (Hindi's vowel signs, Arabic's harakat). */
function graphemes(s: string): string[] {
  const Seg = (Intl as { Segmenter?: new (l?: string, o?: { granularity: "grapheme" }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter
  if (Seg) return Array.from(new Seg(undefined, { granularity: "grapheme" }).segment(s), (g) => g.segment)
  // Without Intl.Segmenter: code points, a mark or a joiner kept with the
  // letter before it.
  const out: string[] = []
  for (const ch of Array.from(s)) {
    if (out.length > 0 && /[\p{M}‌‍]/u.test(ch)) out[out.length - 1] += ch
    else out.push(ch)
  }
  return out
}

/** `s` cut to at most `maxBytes` UTF-8 bytes, on a letter boundary. */
export function cutToBytes(s: string, maxBytes: number): string {
  if (utf8Bytes(s) <= maxBytes) return s
  let out = ""
  let bytes = 0
  for (const g of graphemes(s)) {
    const n = utf8Bytes(g)
    if (bytes + n > maxBytes) break
    out += g
    bytes += n
  }
  return out
}

/**
 * AQU-2488 (third review, Nov 10): `s` cut to at most `maxBytes` UTF-8 bytes
 * FROM ITS MIDDLE, on letter boundaries: its start and its end are kept, with
 * `joiner` between them. For the file's own name in an entry's name, whose
 * end is where a series' titles differ ("… - Part 1", "… - Part 2"); a cut
 * from the end gave two episodes the same names.
 */
export function cutMiddle(s: string, maxBytes: number, joiner = "_"): string {
  if (utf8Bytes(s) <= maxBytes) return s
  const letters = graphemes(s)
  const room = Math.max(0, maxBytes - utf8Bytes(joiner))
  const head = cutToBytes(s, Math.floor(room / 2))
  let tail = ""
  let tailBytes = 0
  for (let i = letters.length - 1; i >= 0; i--) {
    const n = utf8Bytes(letters[i])
    if (tailBytes + n > room - utf8Bytes(head)) break
    tail = letters[i] + tail
    tailBytes += n
  }
  // No separator, dot or space left hanging either side of the cut.
  const start = head.replace(/[\s._-]+$/u, "")
  const end = tail.replace(/^[\s._-]+/u, "")
  return start && end ? `${start}${joiner}${end}` : start || end
}

/** A Windows device name, with or without an extension, gets "_" before it. */
function unreserved(part: string): string {
  const base = part.split(".")[0].trimEnd()
  return RESERVED.test(base) ? `_${part}` : part
}

/**
 * A name as one part of a file's or folder's name, in its own script:
 * letters, marks and digits of any script (ZWNJ and ZWJ too, which Persian and
 * the Indic scripts need) are kept; every run of anything else becomes
 * `separator`; a Windows device name gets "_" before it; and it is cut to
 * `maxBytes` UTF-8 bytes on a letter boundary. `keep` are further characters
 * kept as they are. Empty → `fallback`.
 */
export function safeNamePart(raw: string, opts: { separator?: string; fallback: string; keep?: string; maxBytes?: number }): string {
  const sep = opts.separator ?? "_"
  const keep = (opts.keep ?? "").replace(/[\\\]^-]/g, "\\$&")
  const other = new RegExp(`[^\\p{L}\\p{M}\\p{N}\\u200c\\u200d.${keep}-]+`, "gu")
  const edge = new RegExp(`^[${sep === "-" ? "\\-" : sep}. ]+|[${sep === "-" ? "\\-" : sep}. ]+$`, "g")
  let out = raw.normalize("NFC").replace(other, sep).replace(edge, "")
  if (opts.maxBytes != null) out = cutToBytes(out, opts.maxBytes).replace(edge, "")
  if (!out || /^\.+$/.test(out)) return opts.fallback
  return unreserved(out)
}

/**
 * AQU-2488 (third review, Nov 10): A NAME PART BY BY LINE'S OLD RULE, for the
 * list a vendor's scripts read (By line with "Convert every recording to WAV"
 * ticked): dev's `characterKey` (48cf9166a, lib/export/audio-by-character),
 * exactly. Every run of anything but ASCII letters, digits, "_", "." and "-"
 * becomes one "_", and "_" is trimmed from the ends; nothing else changes (a
 * run of "_" stays, a dot at the end stays). Empty → `fallback`, as dev's
 * "unnamed".
 */
export function vendorNamePart(name: string, fallback = "unnamed"): string {
  return name.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || fallback
}

export interface SafeEntryPathOptions {
  maxPartBytes?: number
  /** AQU-2488 (third review, Nov 10): a file's name ending in dots before its
   *  extension keeps them (`Peter_Jr..wav`, as By line always named it): that
   *  is no end of a name on any disk. Absent: they go. */
  keepStemEnds?: boolean
}

/**
 * The last safety on a path the exports write into a zip, part by part: no
 * control or bidirectional-control characters, nothing a filesystem cannot
 * hold, no trailing dots or spaces, no Windows device name, and no part longer
 * than `MAX_ENTRY_PART_BYTES` (the extension kept).
 */
export function safeEntryPath(path: string, opts: SafeEntryPathOptions = {}): string {
  const maxPartBytes = opts.maxPartBytes ?? MAX_ENTRY_PART_BYTES
  return path
    .normalize("NFC")
    .split("/")
    .map((raw, i, parts) => {
      let part = raw.replace(UNSAFE, "_").replace(/[. ]+$/, "")
      const last = i === parts.length - 1
      const dot = last ? part.lastIndexOf(".") : -1
      const ext = dot > 0 ? part.slice(dot) : ""
      const stem = dot > 0 ? part.slice(0, dot) : part
      const cut = cutToBytes(stem, maxPartBytes - utf8Bytes(ext))
      part = (opts.keepStemEnds && ext && cut === stem ? cut : cut.replace(/[. ]+$/, "")) + ext
      return unreserved(part || "_")
    })
    .join("/")
}

/** Two names that would be one file once unpacked on macOS or Windows (case,
 *  and accents encoded either way) have the same key. */
export function entryKey(name: string): string {
  return name.normalize("NFC").toUpperCase().toLowerCase()
}
