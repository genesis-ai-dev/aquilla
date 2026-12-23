/**
 * Pure path-template resolution, validation, and source-ignore rules for
 * Local Folder Sync.
 *
 * Output template tokens:
 *   {stem}  — source filename without extension (e.g. "01GEN" or "sermon")
 *   {ext}   — output extension with leading dot (e.g. ".usfm", ".docx")
 *   {file}  — `{stem}{ext}` (e.g. "sermon.docx")
 *   {dir}   — relative subdirectory of the source file inside the linked folder
 *             ("" for root files; normalized without leading/trailing slashes)
 *   {lang}  — target language code, sanitized for filenames (e.g. "fr", "pt-BR")
 *   {name}  — Aquilla file display name, sanitized for filenames
 */

import type { TFunction } from "@/lib/i18n/I18nProvider"
import type { MessageKey } from "@/lib/i18n/messages/en"
import { t } from "@/lib/i18n/standalone"

export const DEFAULT_OUTPUT_TEMPLATE = "translations/{stem}_{lang}{ext}"

export interface OutputTemplatePreset {
  id: string
  label: string
  template: string
}

export const OUTPUT_TEMPLATE_PRESETS: readonly OutputTemplatePreset[] = [
  {
    id: "subfolder-suffix",
    label: "translations/{stem}_{lang}{ext}",
    template: "translations/{stem}_{lang}{ext}",
  },
  {
    id: "subfolder-by-lang",
    label: "translations/{lang}/{file}",
    template: "translations/{lang}/{file}",
  },
  {
    id: "mirror-subdir",
    label: "translations/{lang}/{dir}/{file}",
    template: "translations/{lang}/{dir}/{file}",
  },
  {
    id: "sibling-folder",
    label: "{dir}/translations/{stem}_{lang}{ext}",
    template: "{dir}/translations/{stem}_{lang}{ext}",
  },
] as const

export interface ResolveOutputPathInput {
  /** Source file relative path inside the linked folder (e.g. "books/genesis.usfm"). */
  relPath: string
  /** Aquilla file name (e.g. "Genesis"). */
  fileName?: string
  /** Target language code (e.g. "fr", "es-419"). */
  lang: string
  /** Exported file extension with or without leading dot (e.g. ".usfm" or "usfm"). */
  exportExt?: string
}

export type TemplateValidationResult =
  | { ok: true }
  | { ok: false; error: OutputTemplateError }

/** What is wrong with a template. `outputTemplateErrorText` words it. */
export type OutputTemplateError =
  | {
      code:
        | "empty"
        | "invalid-character"
        | "absolute"
        | "escapes-folder"
        | "forbidden-character"
        | "needs-subfolder"
    }
  | { code: "overwrites-source"; path: string }

const TEMPLATE_ERROR_KEYS = {
  empty: "importExport.localFolder.templateEmpty",
  "invalid-character": "importExport.localFolder.templateInvalidCharacter",
  absolute: "importExport.localFolder.templateAbsolute",
  "escapes-folder": "importExport.localFolder.templateEscapes",
  "forbidden-character": "importExport.localFolder.templateForbiddenCharacter",
  "needs-subfolder": "importExport.localFolder.templateNeedsSubfolder",
  "overwrites-source": "importExport.localFolder.templateOverwritesSource",
} as const satisfies Record<OutputTemplateError["code"], MessageKey>

export function outputTemplateErrorText(error: OutputTemplateError, t: TFunction): string {
  return t(TEMPLATE_ERROR_KEYS[error.code], {
    langToken: "{lang}",
    ...(error.code === "overwrites-source" ? { path: error.path } : {}),
  })
}

/** Normalize a relative path to POSIX `/` separators with no leading `./` or `/`. */
export function normalizeRelPath(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+/g, "/")
    .replace(/\/+$/, "")
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) <= 0x1f) return true
  }
  return false
}

function stripControlChars(value: string): string {
  let out = ""
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    out += code <= 0x1f ? "_" : value[i]
  }
  return out
}

/** Sanitize a single filename segment or token value so it cannot escape directories. */
export function sanitizeSegment(value: string): string {
  const cleaned = stripControlChars(value)
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/^\.+/, "")
    .trim()
  return cleaned || "untitled"
}

export function splitRelPath(relPath: string): { dir: string; base: string; stem: string; ext: string } {
  const norm = normalizeRelPath(relPath)
  const slash = norm.lastIndexOf("/")
  const dir = slash >= 0 ? norm.slice(0, slash) : ""
  const base = slash >= 0 ? norm.slice(slash + 1) : norm
  const dot = base.lastIndexOf(".")
  if (dot > 0) {
    return { dir, base, stem: base.slice(0, dot), ext: base.slice(dot) }
  }
  return { dir, base, stem: base, ext: "" }
}

export function normalizeExt(ext: string | undefined, fallback: string): string {
  const candidate = (ext ?? "").trim() || fallback
  if (!candidate) return ""
  return candidate.startsWith(".") ? candidate : `.${candidate}`
}

export interface ValidateOutputTemplateOptions {
  /**
   * Source paths tracked in the linked folder. A template is refused when it
   * resolves onto any of them, since write-back would overwrite that source.
   * A static subfolder alone does not prove safety: `books/{stem}{ext}` is the
   * source path itself when the sources live in `books/`.
   */
  sourceRelPaths?: readonly string[]
}

/** Validate a user-entered output path template before saving or resolving. */
export function validateOutputTemplate(
  template: string,
  opts: ValidateOutputTemplateOptions = {},
): TemplateValidationResult {
  const trimmed = template.trim()
  if (!trimmed) {
    return { ok: false, error: { code: "empty" } }
  }
  if (hasControlChar(trimmed)) {
    return { ok: false, error: { code: "invalid-character" } }
  }
  const normalized = trimmed.replace(/\\/g, "/")
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    return { ok: false, error: { code: "absolute" } }
  }
  const segments = normalized.split("/")
  if (segments.some((s) => s === "..")) {
    return { ok: false, error: { code: "escapes-folder" } }
  }
  if (/[*?<>|"]/.test(normalized)) {
    return { ok: false, error: { code: "forbidden-character" } }
  }
  // Must stay inside a subfolder or distinguish by language so write-back never
  // overwrites the source file in place.
  const hasLang = normalized.includes("{lang}")
  const hasSubdir = segments.length > 1
  if (!hasLang && !hasSubdir) {
    return { ok: false, error: { code: "needs-subfolder" } }
  }
  if (opts.sourceRelPaths && opts.sourceRelPaths.length > 0) {
    const sources = new Set(opts.sourceRelPaths.map(normalizeRelPath))
    for (const relPath of sources) {
      // Exporters keep the source format, so the source's own extension is
      // the case that can collide.
      const resolved = applyOutputTemplate(trimmed, { relPath, lang: "xx" })
      if (sources.has(resolved)) {
        return { ok: false, error: { code: "overwrites-source", path: resolved } }
      }
    }
  }
  return { ok: true }
}

/** Resolve an output path template for a specific source file + target language. */
export function resolveOutputPath(template: string, input: ResolveOutputPathInput): string {
  const check = validateOutputTemplate(template)
  if (!check.ok) {
    throw new Error(outputTemplateErrorText(check.error, t))
  }
  const collapsed = applyOutputTemplate(template, input)
  if (!collapsed || collapsed.split("/").some((s) => s === "..")) {
    throw new Error(`Resolved output path is invalid: "${collapsed}"`)
  }
  return collapsed
}

function applyOutputTemplate(template: string, input: ResolveOutputPathInput): string {
  const { dir, stem, ext: sourceExt } = splitRelPath(input.relPath)
  const ext = normalizeExt(input.exportExt, sourceExt)
  const safeStem = sanitizeSegment(stem)
  const safeLang = sanitizeSegment(input.lang || "target")
  const safeName = sanitizeSegment(input.fileName || stem)
  const safeFile = `${safeStem}${ext}`

  const replaced = template
    .trim()
    .replace(/\\/g, "/")
    .replaceAll("{dir}", dir)
    .replaceAll("{stem}", safeStem)
    .replaceAll("{ext}", ext)
    .replaceAll("{file}", safeFile)
    .replaceAll("{lang}", safeLang)
    .replaceAll("{name}", safeName)

  return normalizeRelPath(replaced)
}

/**
 * Extract the static leading directory prefix from an output template, if any.
 * E.g. `"translations/{stem}_{lang}{ext}"` -> `"translations"`.
 * Returns `null` when the first segment is dynamic (e.g. `"{dir}/translations/..."`).
 */
export function outputRootPrefix(template: string): string | null {
  const normalized = template.trim().replace(/\\/g, "/").replace(/^\/+/, "")
  const segments = normalized.split("/").filter(Boolean)
  if (segments.length < 2) return null
  const first = segments[0]
  if (first.includes("{") || first.includes("}")) return null
  return first
}

/**
 * Also detect a static nested folder segment right after `{dir}/`, e.g.
 * `"{dir}/translations/{stem}_{lang}{ext}"` -> `"translations"`.
 */
export function outputNestedFolderName(template: string): string | null {
  const normalized = template.trim().replace(/\\/g, "/").replace(/^\/+/, "")
  const segments = normalized.split("/").filter(Boolean)
  if (segments.length >= 3 && segments[0] === "{dir}") {
    const second = segments[1]
    if (!second.includes("{") && !second.includes("}")) return second
  }
  return null
}

const IGNORED_DIR_NAMES = new Set([
  ".git",
  ".svn",
  ".hg",
  "node_modules",
  "__MACOSX",
  ".aquilla",
])

const IGNORED_FILE_BASENAMES = new Set([
  ".DS_Store",
  "Thumbs.db",
  "desktop.ini",
])

/**
 * Decide whether a relative path inside a linked folder should be ignored when
 * scanning for source files (dot-files, OS/Office temp files, and exported
 * translations).
 */
export function isIgnoredSourcePath(
  relPath: string,
  opts: {
    outputTemplate?: string
    writtenOutputPaths?: ReadonlySet<string>
  } = {},
): boolean {
  const norm = normalizeRelPath(relPath)
  if (!norm) return true

  const segments = norm.split("/")
  const base = segments[segments.length - 1]
  if (!base) return true

  // Hidden dotfiles/dotdirs, Office lock files (~$...), Aquilla atomic temp files,
  // and common partial-download/editor swap files.
  if (IGNORED_FILE_BASENAMES.has(base)) return true
  if (base.startsWith(".") || base.startsWith("~$")) return true
  if (base.endsWith(".tmp") || base.endsWith(".part") || base.endsWith(".crdownload") || base.endsWith("~")) {
    return true
  }
  if (base.includes(".aquilla.tmp.")) return true

  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]
    if (seg.startsWith(".") || IGNORED_DIR_NAMES.has(seg)) return true
  }

  if (opts.writtenOutputPaths?.has(norm)) return true

  if (opts.outputTemplate) {
    const prefix = outputRootPrefix(opts.outputTemplate)
    if (prefix && (norm === prefix || norm.startsWith(`${prefix}/`))) {
      return true
    }
    const nested = outputNestedFolderName(opts.outputTemplate)
    if (nested && segments.slice(0, -1).includes(nested)) {
      return true
    }
  }

  return false
}
