import type { FileType, TranslatableString } from "@/lib/parsers/types"
import type { SpeakerAssignment } from "@/lib/import/cast-from-speakers"
import type { EpubSpineMember } from "@/lib/parsers/epub"
import {
  normalizeTranslatableStrings,
  type DeclarativeImportRecipe,
  type NormalizedImportFile,
} from "./normalized-manifest"
import type { AiImportClassification } from "./ai-recipe"
import type { FramesAsHundredths } from "@/lib/parsers/frame-timecode"
import type {
  RoundTripFidelity,
  SourceArtifactFormat,
} from "../../../shared/import-contract"
import { KeyedError } from "@/lib/errors/localized-error"

export interface ImportPreviewNotice {
  code:
    | "basic-parser-fallback"
    /** AQU-2119: short-form WebVTT cue timestamps were padded on the way in.
     *  Without the pad those cues vanished with their words. */
    | "subtitle-short-form-timestamps"
    /** AQU-2119: cue timestamp lines that produced no cue, so the import says
     *  so rather than dropping their words silently. */
    | "subtitle-cues-unreadable"
    /** AQU-2551: a PDF's scanned (image-only) pages hold no text and are not
     *  in the import; its text pages are. */
    | "pdf-image-only-pages"
  severity: "warning"
  message: string
}

export interface ParsedImportResult {
  name: string
  strings: TranslatableString[]
  rawSource?: string
  rawSourceFormat?: SourceArtifactFormat
  rawBytes?: ArrayBuffer
  bookCode?: string
  /** Sidebar folder for the imported file — "OT"/"NT" for scripture, or a named
   *  collection such as "Reach 4 Life" for a Biblica edition. */
  corpusMarker?: string
  originalName?: string
  importRecipe?: DeclarativeImportRecipe
  importClassification?: Omit<AiImportClassification, "recipe"> & { recipe: DeclarativeImportRecipe }
  /** Review-only diagnostics produced while choosing a parser. These are shown
   * before commit and never replace the durable normalized-manifest warnings. */
  importNotices?: ImportPreviewNotice[]
  roundTripFidelity?: RoundTripFidelity
  /** Exact multi-member container retained once and bound to every emitted file. */
  sharedSourceArtifact?: { name: string; bytes: ArrayBuffer; format: SourceArtifactFormat }
  /** EPUB spine members shown in the chapter picker. Absent for other formats. */
  epubMembers?: EpubSpineMember[]
  /** AQU-2197: cue times that look like video frame numbers written as
   *  hundredths; the preview offers to convert them. Subtitle files only. */
  framesAsHundredths?: FramesAsHundredths
}

export interface PreparedImportFile {
  fileType: FileType
  results: ParsedImportResult[]
}

export interface ImportServiceContext {
  skipKeys?: ReadonlySet<string>
}

export interface ImportServiceCommitResult<Reference> {
  ref: Reference
  speakerPairs: SpeakerAssignment[]
}

export interface ImportServiceResult<Reference> {
  refs: Reference[]
  speakerPairs: SpeakerAssignment[]
  manifests: NormalizedImportFile[]
}

export interface ImportServiceDependencies<Context extends ImportServiceContext, Reference> {
  detectFileType: (fileName: string) => FileType | null
  isMediaFileType: (fileType: FileType) => boolean
  parseFile: (file: File, fileType: FileType) => Promise<ParsedImportResult[]>
  emitMediaFile: (file: File, fileType: FileType, context: Context) => Promise<Reference>
  emitParsedFile: (
    result: ParsedImportResult,
    fileType: FileType,
    context: Context,
    manifest: NormalizedImportFile,
  ) => Promise<ImportServiceCommitResult<Reference>>
}

function profileId(fileType: FileType): string {
  switch (fileType) {
    case "usfm":
      return "builtin:usfm-lossless"
    case "docx":
    case "pptx":
      return `builtin:ooxml-${fileType}`
    case "idml":
      return "builtin:idml-roundtrip"
    case "vtt":
    case "srt":
      return `builtin:subtitle-${fileType}`
    case "xliff":
    case "tmx":
      return `builtin:translation-${fileType}`
    default:
      return `builtin:${fileType}`
  }
}

/**
 * The single browser-side gateway for file imports.
 *
 * Existing deterministic parsers remain adapters behind this service. Every
 * parsed file is normalized before the first event is emitted, so callers do
 * not get a format-specific escape hatch that can bypass unit identity,
 * source-locator, ordering, warning, or fidelity metadata.
 */
export class ImportService<Context extends ImportServiceContext, Reference> {
  private readonly dependencies: ImportServiceDependencies<Context, Reference>

  constructor(dependencies: ImportServiceDependencies<Context, Reference>) {
    this.dependencies = dependencies
  }

  async importFile(
    file: File,
    context: Context,
    prepared?: PreparedImportFile,
  ): Promise<ImportServiceResult<Reference>> {
    const fileType = prepared?.fileType ?? this.dependencies.detectFileType(file.name)
    if (!fileType) {
      throw new KeyedError(`Unsupported file type: ${file.name}`, "importExport.fileTarget.unsupportedFileType")
    }

    if (this.dependencies.isMediaFileType(fileType)) {
      const ref = await this.dependencies.emitMediaFile(file, fileType, context)
      return { refs: [ref], speakerPairs: [], manifests: [] }
    }

    const fileNameKey = file.name.trim().toLowerCase()
    if (context.skipKeys?.has(fileNameKey)) {
      return { refs: [], speakerPairs: [], manifests: [] }
    }

    const results = prepared?.results ?? await this.dependencies.parseFile(file, fileType)
    if (results.length === 0) {
      throw new KeyedError(
        `${file.name} did not contain any importable content.`,
        "importExport.errors.noImportableContent",
        { fileName: file.name, fileType },
      )
    }
    const refs: Reference[] = []
    const speakerPairs: SpeakerAssignment[] = []
    const manifests: NormalizedImportFile[] = []

    // Validate the complete parser output before emitting the first file. A
    // multi-member container with one malformed/empty member must fail during
    // planning, not after earlier members have already created staged rows.
    const selectedResults = results.filter((result) => {
      const resultNameKey = result.name.trim().toLowerCase()
      const resultCodeKey = result.bookCode?.toUpperCase()
      return !(
        context.skipKeys?.has(resultNameKey)
        || (resultCodeKey && context.skipKeys?.has(resultCodeKey))
      )
    })
    for (const result of selectedResults) {
      if (result.strings.length === 0) {
        throw new KeyedError(
          `${result.name} did not contain any importable content.`,
          "importExport.errors.noImportableContent",
          { fileName: result.name, fileType },
        )
      }
    }

    for (const result of selectedResults) {
      const manifest = normalizeTranslatableStrings(result.strings, {
        fileName: result.name,
        fileType,
        profileId: result.importRecipe
          ? `agentic:${result.importRecipe.id}`
          : result.rawSourceFormat === "usx"
            ? "builtin:usx-to-usfm"
            : profileId(fileType),
        profileVersion: fileType === "idml" ? "2" : "1",
        ...(result.importRecipe ? {
          deterministic: false,
          fidelity: "content-only" as const,
          recipe: result.importRecipe,
        } : result.rawSourceFormat === "usx" ? {
          // The exact USX artifact is retained, but translated content is not
          // yet serialized back into USX. Do not claim native round-trip.
          fidelity: "content-only" as const,
        } : result.roundTripFidelity ? {
          fidelity: result.roundTripFidelity,
        } : {}),
      })
      const committed = await this.dependencies.emitParsedFile(
        result,
        fileType,
        context,
        manifest,
      )
      refs.push(committed.ref)
      speakerPairs.push(...committed.speakerPairs)
      manifests.push(manifest)
    }

    return { refs, speakerPairs, manifests }
  }
}
