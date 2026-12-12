import { useAccountAnalytics } from "@/hooks/useAccountAnalytics"
import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ExtensionMarker, ExtensionStripe } from "@/components/tools/ExtensionMarker"
import { ExtensionImportPanel } from "@/components/tools/ExtensionImportPanel"
import { BuildExtensionTrigger } from "@/components/tools/BuildExtensionLink"
import { useToolsMount } from "@/components/tools/ToolsMountContext"
import type { ToolImporter } from "../../shared/tools/manifest"
import {
  Upload, Library, Globe, Table2, Languages, ArrowLeft, ArrowLeftRight, StickyNote, Database,
  BookImage, BookA, Search, Cloud, CloudDownload, Video, Link2, Plus, FolderSync,
  type LucideIcon,
} from "lucide-react"
import { LocalFolderSyncCard } from "@/components/local-folder-sync/LocalFolderSyncCard"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import { ScrollArea } from "@/components/ui/scroll-area"
import { LoadingCursor } from "@/components/ui/loading-cursor"
import { SegmentTabs, Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { cn } from "@/lib/utils"
import { useT } from "@/lib/i18n/I18nProvider"
import { t as tStandalone } from "@/lib/i18n/standalone"
import { RichMessage } from "@/lib/i18n/RichMessage"
import type { MessageKey } from "@/lib/i18n/messages/en"
import {
  importFile,
  measureByDecodingMs,
  probeMediaDurationMs,
  importEBible,
  importObs,
  importHelloao,
  importMacula,
  importTranslationNotes,
  prepareParatextProject,
  commitParatextProject,
  importParatextAsTarget,
  type ParatextPlan,
  prepareEBibleTargetImport,
  applyEBibleTargetImport,
  buildBulkCellsWithSpeakers,
  prepareImportFile,
  type EBibleProgress,
  type EBibleTargetProgress,
  type EBibleMatchResult,
  type MaculaProgress,
  type TnProgress,
  type ParatextImportProgress,
  type SourceCellRef,
  type ImportResult,
} from "@/lib/import"
import type { PreparedImportFile } from "@/lib/import/import-service"
import { countReimportDiff, type ReimportCountedCell } from "@/lib/import/reimport-diff"
import { fetchAllFileCells } from "@/lib/sync/cells-read"
import { GoogleDrivePanel } from "@/components/import/GoogleDrivePanel"
import { MediaImportPreviewDialog } from "@/components/import/MediaImportPreviewDialog"
import { RecordingImportChoiceDialog, type RecordingChoiceFile } from "@/components/import/RecordingImportChoiceDialog"
import { mediaOverLimitMessage } from "@/lib/audio/media-limit"
import { localTranscribeChoice, TranscribeChoiceContext, type PrepareTranscribeChoice, type TranscribeChoiceInfo } from "@/components/import/recording-choice-context"
import { reviewMediaCompanions } from "@/lib/import/media-companion-batch"
import { DubEpisodeImportPreview } from "@/components/dub/DubEpisodeImportPreview"
import { dubEpisodeImportFrom, readDubEpisodeDrop, type DubEpisodeDrop } from "@/components/dub/read-dub-episode-drop"
import type { DubEpisodeImport } from "@/lib/dub/dub-episode-import"
import { embeddedCaptionsUnread, mayCarryEmbeddedCaptions, prepareEmbeddedSubtitleSources } from "@/lib/import/embedded-subtitle-sources"
import type { MediaTextSource, MediaTextSourceOption } from "@/lib/import/media-cues"
import { SdbhPanel } from "@/components/import/SdbhPanel"
import { assertSourceUploadByteLength } from "@/lib/sync/source-upload"
import { PreviewPanel, type ImportUploadProgress, type PreviewConfirmOptions } from "@/components/import/PreviewPanel"
import { UsfmStructureFindings } from "@/components/import/UsfmStructureFindings"
import { formatBytesProgress } from "@/lib/format-bytes"
import type { CellUnit, FileReference, ProjectTtsSettings } from "@/lib/parsers/types"
import { detectFileType, isMediaFileType } from "@/lib/parsers/types"
import { filterEpubStrings } from "@/lib/parsers/epub"
import { convertFramesAsHundredths } from "@/lib/parsers/frame-timecode"
import { buildSpeakerCastWrite, type SpeakerAssignment } from "@/lib/import/cast-from-speakers"
import { v7 as uuidv7 } from "uuid"
import { filesToProjectEntries } from "@/lib/import/file-entries"
import { detectParatextProject, type ProjectEntry } from "@/lib/parsers/paratext-project"
import { usfmDisplayText } from "@/lib/parsers/usfm-display"
import type { SourceVerse } from "@/lib/parsers/paratext-pairing"
import {
  fetchTranslationsList,
  fetchTranslationText,
  parseEBibleCorpus,
  type EBibleTranslation,
} from "@/lib/parsers/ebible"
import {
  fetchHelloaoTranslations,
  fetchHelloaoBooks,
  type HelloaoTranslation,
  type HelloaoBook,
} from "@/lib/parsers/helloao"
import { getTestament } from "@/lib/codex-editor/bible-books"
import { languagesEqual } from "@/lib/language-normalize"
import { EBibleTargetReviewPanel } from "@/components/EBibleTargetReviewPanel"
import { detectCollisions, type CollisionResult } from "@/lib/import-collision"
import { reimportTargetFor, type ReimportTarget } from "@/lib/import/reimport-target"
import { decodeImportText } from "@/lib/import/ai-recipe"
import {
  EMPTY_UPLOAD_HEADER,
  hasLanguageHeader,
  uploadHeaderText,
  type TranslationCheckUpload,
} from "@/lib/import/translation-signals"

interface CollisionResolution {
  skipKeys: ReadonlySet<string>
  /** normalized incoming book-code/name → existing file id */
  reimportFileIds: ReadonlyMap<string, string>
}
import {
  IMPORT_STARTED,
  IMPORT_SUCCEEDED,
  IMPORT_PARTIAL,
  IMPORT_FAILED,
  IMPORT_COLLISION_DETECTED,
  IMPORT_COLLISION_SKIPPED,
  IMPORT_COLLISION_DUPLICATED,
  IMPORT_TRANSLATION_CHECK,
} from "@/lib/event-names"
import { YouTubeImportPanel } from "@/components/import/YouTubeImportPanel"
import { SpreadsheetImportPanel } from "@/components/import/SpreadsheetImportPanel"
import { JsonImportPanel } from "@/components/import/JsonImportPanel"
import { PairedImportPanel } from "@/components/import/PairedImportPanel"
import { toast } from "@/components/ui/toast"
import { DcsCatalogBrowser } from "@/components/dcs/DcsCatalogBrowser"
import { importDcsResource } from "@/lib/dcs/import-dcs"
import { DcsClient } from "@/lib/dcs/catalog"
import type { DcsCatalogEntry, DcsCursor } from "@/lib/dcs/types"
import { partnerIdForImportedFile, partnerIntegrations } from "@/lib/partners/registry"
import type { PartnerImportPanelProps } from "@/lib/partners/types"
import { LinkSourceFlow } from "@/components/ProjectSettings/LinkSourceFlow"
import { ROLE } from "@/lib/frontier/roles"
import {
  FileTargetImportPanel,
  type FileTargetImportMode,
  type FileTargetPanelBack,
} from "@/components/import/FileTargetImportPanel"
import { ImportIntentChoice, type ImportIntent } from "@/components/import/ImportIntentChoice"
import { RecordingsPicker, RecordingsReview } from "@/components/import/RecordingsUpload"
import type { ChosenFile } from "@/lib/audio/bulk-upload/collect-files"
import type { ProjectFileLike } from "@/lib/audio/bulk-upload/load-targets"
import { TranslationChooser, type TranslationOtherWay, type TranslationStartOptions } from "@/components/import/TranslationChooser"
import type { LaneComboboxOption } from "@/components/LaneCombobox"
import type { FileTargetCellRef } from "@/lib/import-file-target"
import type { StageTargetProposalsResult } from "@/lib/import-file-target-proposals"
import {
  CLOSED_IMPORT_FILE_GATE,
  nextImportFileGate,
  type ImportFileGate,
  type ImportFileGateState,
} from "@/lib/import/import-file-gate"
import { filesForBook, type TranslationDestination } from "@/lib/import/translation-destination"
import { parsedResultBooks, reimportKeysFor } from "@/lib/import/reimport-keys"
import type { IdmlReimportAlignHost } from "@/lib/idml/align-reimported-targets"
import { TranslationCheckPanel } from "@/components/import/TranslationCheckPanel"
import { ImportOptionCard } from "@/components/import/ImportOptionCard"
import {
  translationCheckLayout,
  translationCheckSignal,
  translationSignals,
  type TranslationCheckChoice,
  type TranslationCheckLayout,
  type TranslationSignal,
} from "@/lib/import/translation-signals"
import { LANGUAGES, type LanguageEntry } from "@/lib/languages/catalog"
import { resolveImportDirection, type ImportDirectionLane } from "@/components/import/import-direction"
import { loadFullLanguageCatalog, peekFullLanguageCatalog } from "@/lib/languages/full-catalog"

type Screen = "landing" | "upload" | "preview" | "ebible" | "helloao" | "obs" | "macula" | "tn" | "partner" | "direction" | "result" | "collision" | "spreadsheet" | "jsonKeys" | "paired" | "sdbh" | "dcs" | "gdrive" | "localFolder" | "youtube" | "linkProject"
  // AQU-1937: an extension's import contribution (Smart Extensions on).
  | "extension"
  // AQU-1365: a translation's destination file is opening in the editor, then
  // its review (FileTargetImportPanel) runs, or one of the other ways into it
  // (eBible in target mode, a paired spreadsheet).
  | "translationOpening" | "translationReview" | "translationEbible" | "translationPaired"
  // AQU-1365: a source upload looks like a translation; asked before any cell
  // is created.
  | "translationCheck"
  // AQU-981: recordings chosen for one file from its ⋯ menu, then the review of
  // where every recording goes (both entry points).
  | "recordingsPick" | "recordingsReview"

/**
 * AQU-832: the header title for each screen whose title is a plain catalog
 * lookup. Module-level, like the option tables below, so it holds keys and the
 * render resolves them — it cannot call t() itself.
 *
 * Deliberately NOT derived from POPULAR_OPTIONS/SPECIALIZED_OPTIONS: four
 * screens title themselves differently from the tile that opens them
 * (`helloao`, `tn`, `spreadsheet`, `paired` use `importExport.dialog.title*`,
 * their tiles use `importExport.landing.*.title`), and two tiles share the
 * `upload` screen.
 *
 * Absent on purpose: the screens titled by their own branch earlier in the
 * header, `partner` (reads the partner's own `importScreen.titleKey`),
 * `extension` (a tool-supplied label, not a key), and `ebible`, which is the
 * fallback for anything missing.
 */
const SCREEN_TITLE_KEYS: Partial<Record<Screen, MessageKey>> = {
  upload: "importExport.landing.upload.title",
  youtube: "importExport.landing.youtube.title",
  gdrive: "importExport.landing.gdrive.title",
  localFolder: "importExport.landing.localFolder.title",
  helloao: "importExport.dialog.titleHelloao",
  obs: "importExport.landing.obs.title",
  dcs: "importExport.landing.dcs.title",
  macula: "importExport.landing.macula.title",
  tn: "importExport.dialog.titleTn",
  spreadsheet: "importExport.dialog.titleSpreadsheet",
  jsonKeys: "importExport.dialog.titleJsonKeys",
  paired: "importExport.dialog.titlePaired",
  sdbh: "importExport.landing.sdbh.title",
  linkProject: "importExport.landing.linkProject.title",
}

/**
 * AQU-981: what the host gives "Recordings" — uploading many recordings onto
 * lines already here. Absent, the dialog offers no Recordings card.
 */
export interface RecordingsImportHost {
  /** The project's files, as the sidebar lists them. */
  files: readonly ProjectFileLike[]
  /** Why this person can't upload recordings into the open lane, or null. */
  disabledReason: string | null
  /** The open lane's name, which the recordings go into. */
  languageLabel: string | null
  /** Set when opened from a file's ⋯ menu: recordings for that file only. */
  file: { id: string; name: string } | null
  /** AQU-2302: a project lead may ask the assistant to work out a folder's
   *  naming; anyone else who uploads gets the team's saved namings only. */
  canAskAssistant?: boolean
}

/**
 * AQU-1365: what the host gives the "A translation" path. The cell store only
 * ever holds the OPEN file, so a translation for another file has to open that
 * file in the editor first; `activeFile*` describe whatever file is open now.
 */
export interface TranslationImportHost {
  /** Project files the translation can go into, in sidebar order. */
  files: TranslationDestination[]
  activeFileId: string | null
  /** The open file's lines, in display order. */
  activeFileCells: FileTargetCellRef[]
  activeFileLoading: boolean
  /** True while the open file's rows came from the device cache and are
   *  still being brought up to date (`useActiveCellStore.isRefreshing`). */
  activeFileRefreshing?: boolean
  activeFileFailed: boolean
  /** Opens a file in the editor behind the dialog. */
  openFile: (fileId: string) => void
  /** Loads the open file's lines again after a failure. */
  retryActiveFile: () => void
  applyOptimisticTargetEdits: (patches: { cellId: string; value: string }[]) => void
  /** Why this caller can't import a translation (role), or null. */
  disabledReason: string | null
  /** Name of the language the import fills (the active lane's), when known. */
  languageLabel: string | null
  /** Every target language of the project (one per lane), for telling a
   *  translation from a source upload. */
  targetLanguages: TranslationTargetLanguage[]
  /** AQU-1631: the lanes a translation import may fill (the ones the editor's
   *  switcher offers this caller), labelled as the switcher labels them. Fewer
   *  than two, or absent, and there is no language to choose. */
  laneOptions?: readonly LaneComboboxOption[]
  /** AQU-1631: moves the editor to another lane. The dialog's `targetLang`
   *  follows it, and that lane is the one the import commits into: its review
   *  reads current translations and commit parents from the open lane's lines. */
  onLaneChange?: (lane: string) => void
  /** AQU-1673: fired once "Stage as proposals for review" has staged its
   *  changeset, so the host can say where the proposals went. Nothing was
   *  written, so there is nothing to revalidate. */
  onProposalsStaged?: (result: StageTargetProposalsResult) => void
}

/** AQU-1365: one of the project's target lanes, as the translation check sees it. */
export interface TranslationTargetLanguage {
  /** The lane's language as stored (a name like "Siberian Tatar", or a tag). */
  language: string
  /** The lane's name as the person knows it, when it has one. */
  label: string | null
  /** True for the lane open in the editor, the one a translation import fills. */
  active: boolean
}

/** One translation import in flight: how it arrives, its file, and a key that
 *  remounts the review for every start. */
interface TranslationRun {
  /** A dropped file goes through the review; the other ways have their own
   *  panels. All of them read the destination's lines, so all wait for it to
   *  open. */
  way: "file" | TranslationOtherWay
  /** The upload, for `way: "file"`; null for the other ways. */
  file: File | null
  fileId: string
  key: string
  /** True when the person took the held upload's suggested file. */
  suggested: boolean
  /** Where it started, for telemetry: the translation screen, the source
   *  path's check, or the review's "Import into X instead". */
  entry: TranslationEntry
}

type TranslationEntry = "translation" | "translation-check" | "review-switch"

/** AQU-1365: the screen a translation run shows once its file is open. */
const TRANSLATION_READY_SCREEN = {
  file: "translationReview",
  ebible: "translationEbible",
  paired: "translationPaired",
} as const satisfies Record<TranslationRun["way"], Screen>

/** AQU-1365: telemetry `import_type` per way. A dropped file keeps the name the
 *  three-dot entry reported; the other two keep their landing tile names. */
const TRANSLATION_IMPORT_TYPE = {
  file: "file-target",
  ebible: "ebible",
  paired: "paired",
} as const satisfies Record<TranslationRun["way"], string>

/** AQU-1365: a source upload waiting on "Is this a translation?". */
interface PendingTranslationCheck {
  layout: TranslationCheckLayout
  signals: TranslationSignal[]
  uploads: UploadForTranslationCheck[]
  fileCount: number
  resume: (choice: TranslationCheckResume) => Promise<void>
  returnScreen: "upload" | "gdrive"
  /** The language catalog the check ran with, for naming a bare tag. */
  catalog: readonly LanguageEntry[]
}

const NO_TRANSLATION_FILES: TranslationDestination[] = []

/** AQU-1365: the dialog title over "Is this a translation?". */
function translationCheckTitle(t: ReturnType<typeof useT>, layout: TranslationCheckLayout): string {
  switch (layout.kind) {
    case "sameBook":
      return t("importExport.translationCheck.sameBookTitle", { book: layout.book.file.name })
    case "sameBookAmbiguous":
      return t("importExport.translationCheck.sameBookTitle", { book: layout.bookName })
    case "multiBook":
      return t("importExport.translationCheck.multiBookTitle")
    case "language":
      return t("importExport.translationCheck.languageTitle")
    case "many":
      return t("importExport.translationCheck.manyTitle")
  }
}

export interface ImportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /**
   * AQU-2426: what the last step of a recording with no subtitle file needs
   * to know about transcribing (may this person, what it costs). Without it,
   * nothing is blocked and the cost comes from this browser's Preferences.
   */
  prepareTranscribeChoice?: PrepareTranscribeChoice
  projectId: string
  username: string
  sourceLanguage: string
  targetLanguage: string
  /**
   * Lane rows. Direction is decided from these, not from the active tag:
   * `""` does not match a target lane tagged with its language.
   */
  lanes?: readonly ImportDirectionLane[] | null
  /** Active target-lane storage key. Empty means the project default lane. */
  targetLang?: string
  /** Identity JWT used only when a format needs AI-assisted analysis. */
  identityToken?: string
  /** Mints a sync-token scoped to (projectId, fileId) for the bulk upload. */
  getToken: (fileId: string) => Promise<string | null>
  onTargetBooksImported?: (fileIds: string[]) => void
  onImported: (refs: FileReference[], inferredLanguages?: { sourceLanguage?: string; targetLanguage?: string; explicit?: boolean }) => void | Promise<void>
  /** Optional: current project TTS settings. When provided alongside
   *  `onCastUpdated`, VTT/SRT imports with `<v Name>` tags will create cast
   *  members and cell assignments in a single batched write. */
  ttsSettings?: ProjectTtsSettings
  /** Callback to persist updated TTS settings (voices + castAssignments) after
   *  a subtitle import that contained speaker tags. */
  onCastUpdated?: (settings: Partial<ProjectTtsSettings>) => void | Promise<void>
  /**
   * Optional: existing source cells to support the "into target" eBible import
   * mode (AQU-191). When provided, the eBible panel shows a mode toggle so the
   * user can import a translation into the target column of an existing file.
   * AQU-1365: only without `translation`. With it, eBible into a target lives
   * under "A translation" and reads the chosen file's lines from there.
   * Each cell needs at minimum: cellId, fileId, translated, canonicalRef, and
   * the AD-2 parentId fields (targetEventId / sourceEventId).
   */
  sourceCells?: SourceCellRef[]
  /**
   * AQU-287: files already in the project. Used by the collision guard to detect
   * re-imports and offer Update existing / Skip / Import as duplicate. Wired from
   * ProjectWorkspace (AQU-272 glue); FileReference satisfies { name }.
   * Fresh projects (empty array or absent) skip the detection step.
   */
  existingFiles?: { id?: string; name: string; bookCode?: string; coreMediaUrl?: string | null }[]
  /** Sidebar re-import of one file already in the project. One upload, then
   *  the three choices; the collision panel is not shown. */
  reimportTarget?: { fileId: string; name: string; importProfile?: string; corpusMarker?: string } | null
  /**
   * DCS (Door43) import (spec §8/§9): persist the `dcsUpstream` cursor to the
   * current project's settings after a successful import, pinning it to the
   * chosen release. Wired from ProjectWorkspace to `useProject().patchSettings`.
   * When absent, the Door43 source option is hidden (the import can't pin
   * without a way to write settings). Returns true on a successful save.
   */
  patchDcsCursor?: (cursor: DcsCursor) => Promise<boolean>
  /**
   * AQU-634: per-project USFM front-matter opt-out. When true, USFM imports
   * (upload, Paratext project, DCS/Door43) exclude book-name/title/TOC +
   * intro-block cells. Wired from the project's `importExcludeFrontMatter`
   * setting. Absent/false imports front matter (the default).
   */
  excludeFrontMatter?: boolean
  /**
   * AQU-1720: per-project import cell unit. `paragraph` makes one non-empty
   * paragraph one cell for docx/txt/md uploads (no sentence split, no length
   * cap) — the unit a dubbing project generates one voice clip for. Wired from
   * the project's `importCellUnit` setting; absent/`sentence` segments as before.
   */
  cellUnit?: CellUnit
  /**
   * AQU-1527: the "From another project" source — link this established project
   * to another project's source (AQU-1525's action) from the place people
   * actually go to bring material in, instead of only from Project Settings →
   * Source & sync. Absent means the host cannot offer it (nothing to refresh
   * afterwards), and the tile is not shown at all.
   *
   * `roleLevel` is the caller's level on THIS project — the server's floor is
   * project_lead(500). `alreadyLinked` is true once the project has an upstream:
   * a project has one at a time, so the tile is shown disabled rather than
   * leading to a flow that would be refused. `onLinked` lets the host refresh
   * the project record; the dialog closes itself — except when the link was
   * saved but its files did not arrive (AQU-1544), where the host is refreshed
   * and the dialog stays open on the retry.
   */
  linkSource?: {
    roleLevel: number | null
    alreadyLinked: boolean
    onLinked: () => void
  }
  /**
   * AQU-1365: why a NEW SOURCE import is refused for this caller (role), or
   * null. A Contributor can import a translation but not new source text, so
   * the dialog opens for them with the source choice greyed out.
   */
  sourceDisabledReason?: string | null
  /** AQU-1365: the "A translation" path. Absent, the dialog offers source
   *  import only, as before. */
  translation?: TranslationImportHost
  /** IDML re-import that keeps translations (update, or an updated copy)
   *  places them into the new style runs. Absent when AI completion is not
   *  configured; the re-import still updates the source and leaves every
   *  translation where it is. */
  alignReimportedIdml?: IdmlReimportAlignHost
  /** AQU-981: "Recordings" — bulk audio upload onto lines already here. */
  recordings?: RecordingsImportHost
  /**
   * AQU-2682: why an audio or video upload is refused for this caller, or
   * null. Importing one stores the file's source audio, which every language
   * shares, and the server takes that only from someone whose access covers
   * every language. Set, the upload screens say so and refuse media files
   * before anything is read or uploaded; text files import as before.
   */
  mediaDisabledReason?: string | null
  /**
   * COMEANDSEE slice 2 (board 78): "Import 2 files" on the dubbing-episode
   * preview. The dialog closes and the host makes "<episode> · Subtitles" and
   * "<episode> · Dub". Absent, a dubbing episode's files import one by one, as
   * before.
   */
  onDubEpisodeImport?: (episode: DubEpisodeImport) => void
}

/** localStorage key used to persist the per-project "skip direction prompt" choice. */
function skipStorageKey(projectId: string) {
  return `aquilla.importDirectionSkipped.${projectId}`
}

export function ImportDialog({
  open,
  onOpenChange,
  prepareTranscribeChoice,
  projectId,
  username,
  sourceLanguage,
  targetLanguage,
  lanes,
  targetLang,
  identityToken,
  getToken,
  onImported, onTargetBooksImported,
  ttsSettings,
  onCastUpdated,
  sourceCells,
  existingFiles,
  reimportTarget = null,
  patchDcsCursor,
  excludeFrontMatter,
  cellUnit,
  linkSource,
  sourceDisabledReason = null,
  translation,
  alignReimportedIdml,
  recordings,
  mediaDisabledReason = null,
  onDubEpisodeImport,
}: ImportDialogProps) {
  const analytics = useAccountAnalytics()
  const t = useT()
  const [screen, setScreen] = useState<Screen>("landing")
  const [extensionImporter, setExtensionImporter] = useState<{ toolId: string; importer: ToolImporter; toolName: string } | null>(null)
  // AQU-1365: "What are you importing?" and the translation path's choices.
  // They live here, not in the chooser, so Back from the review finds the
  // same file chosen and the same upload held.
  const [intent, setIntent] = useState<ImportIntent>("source")
  const [translationFileId, setTranslationFileId] = useState<string | null>(null)
  const [heldTranslationFile, setHeldTranslationFile] = useState<File | null>(null)
  const [translationRun, setTranslationRun] = useState<TranslationRun | null>(null)
  // AQU-1673: where a dropped translation's reviewed matches land. "commit"
  // writes them into the file; "proposal" stages them as one changeset behind
  // the approval gate. Chosen on the chooser, before the drop, so the review
  // opens already titled for it and its final button says "Propose".
  const [translationMode, setTranslationMode] = useState<FileTargetImportMode>("commit")
  // AQU-981: the recordings chosen, held here so Back from the review finds them.
  const [recordingsChosen, setRecordingsChosen] = useState<ChosenFile[] | null>(null)
  const recordingsFile = recordings?.file ?? null
  const [opening, setOpening] = useState<{ gate: ImportFileGate; state: ImportFileGateState }>(
    { gate: CLOSED_IMPORT_FILE_GATE, state: "waiting" },
  )
  // Where the title's back arrow leads inside the review, as the panel reports it.
  const [translationBack, setTranslationBack] = useState<FileTargetPanelBack | null>(null)
  const [translationNotice, setTranslationNotice] = useState<string | null>(null)
  const [translationCheck, setTranslationCheck] = useState<PendingTranslationCheck | null>(null)
  const translationRunCount = useRef(0)
  const translationFiles = translation?.files ?? NO_TRANSLATION_FILES
  const translationDisabledReason = translation
    ? translation.disabledReason
      ?? (translationFiles.length === 0
        // Only a project lead can add that source text (AQU-1365 review).
        ? t(sourceDisabledReason ? "importExport.intent.translation.noFilesLead" : "importExport.intent.translation.noFiles")
        : null)
    : null
  const translationDestination = translationRun
    ? translationFiles.find((file) => file.id === translationRun.fileId) ?? null
    : null
  // AQU-1669: a translation's import OUTCOME names the lane it filled. A
  // partner's failing import into a second lane was invisible in PostHog
  // because the outcome said nothing about WHICH lane, and only non-default
  // lanes were broken. The lane can move while the dialog is open ("Fill which
  // language"), so it is read at the outcome, when it is the lane actually
  // written to; "import started" keeps its properties as they were.
  const translationLaneProperty = targetLang || "default"

  // AQU-1365: each opening starts from the caller's situation: New source text
  // unless only a translation is allowed, and the open file as the translation's
  // destination. Adjusted while rendering (not in the reset effect below) because
  // it reads the host's props, and an effect keyed on them would re-run on every
  // file the dialog itself opens.
  const [initialisedForOpen, setInitialisedForOpen] = useState(false)
  if (open !== initialisedForOpen) {
    setInitialisedForOpen(open)
    if (open) {
      const openFileId = translation?.activeFileId ?? null
      setIntent(sourceDisabledReason !== null && translation ? "translation" : "source")
      setRecordingsChosen(null)
      setTranslationFileId(openFileId !== null && translationFiles.some((file) => file.id === openFileId) ? openFileId : null)
      setHeldTranslationFile(null)
      setTranslationRun(null)
      setTranslationMode("commit")
      setOpening({ gate: CLOSED_IMPORT_FILE_GATE, state: "waiting" })
      setTranslationBack(null)
      setTranslationNotice(null)
      setTranslationCheck(null)
    }
  }
  // Which partner integration the "partner" screen is showing. Null everywhere else.
  const [partnerId, setPartnerId] = useState<string | null>(null)
  // Holds refs + inferred languages while waiting for the user to set direction.
  const [pendingImport, setPendingImport] = useState<{
    refs: FileReference[]
    inferredLanguages?: { sourceLanguage?: string; targetLanguage?: string }
  } | null>(null)
  // AQU-277: holds the partial-import result (skipped books) so the user can
  // read and copy the report before the dialog closes.
  const [importResult, setImportResult] = useState<{
    refs: FileReference[]
    inferredLanguages?: { sourceLanguage?: string; targetLanguage?: string }
    skipped: { book: string; reason: string }[]
  } | null>(null)
  const [importResultError, setImportResultError] = useState<string | null>(null)
  const [directionSource, setDirectionSource] = useState("")
  const [directionTarget, setDirectionTarget] = useState("")
  // Guard against double-clicks on "Set direction".
  const [confirming, setConfirming] = useState(false)
  // AQU-249 fix: inline error shown when onImported throws from the direction screen.
  const [confirmError, setConfirmError] = useState<string | null>(null)
  // AQU-287: collision state — populated when a re-import is detected.
  const [collisionState, setCollisionState] = useState<{
    collisions: CollisionResult[]
    // Callback that continues the pending import once the user resolves collisions.
    proceed: (resolution: CollisionResolution) => void | Promise<void>
  } | null>(null)
  // AQU-310: preview state — parsed results waiting for user confirmation before upload.
  const [previewState, setPreviewState] = useState<{
    results: ImportResult[]
    /** Commits the parsed results to the server once user confirms. */
    commit: (options?: PreviewConfirmOptions) => void | Promise<void>
    /** Surface to restore if the user cancels the preview. */
    returnScreen: "upload" | "spreadsheet" | "jsonKeys" | "gdrive"
    filmUrls?: ReadonlyMap<string, string>
  } | null>(null)
  const [spreadsheetSeedFile, setSpreadsheetSeedFile] = useState<File | null>(null)
  // AQU-2120: the existing file the collision screen chose for the seed file.
  const [spreadsheetReimportTarget, setSpreadsheetReimportTarget] = useState<ReimportTarget | null>(null)
  const [spreadsheetReturnScreen, setSpreadsheetReturnScreen] = useState<"landing" | "upload" | "gdrive">("landing")
  // AQU-525: a single JSON file goes through the key picker before import.
  const [jsonSeedFile, setJsonSeedFile] = useState<File | null>(null)
  const [jsonReimportTarget, setJsonReimportTarget] = useState<ReimportTarget | null>(null)
  const [jsonReturnScreen, setJsonReturnScreen] = useState<"landing" | "upload" | "gdrive">("landing")
  // AQU-430: upload progress surfaced from UploadPanel's doCommit while the
  // preview screen is active (UploadPanel is unmounted; these live here so
  // PreviewPanel can render an in-flight indicator).
  const [previewUploadPhase, setPreviewUploadPhase] = useState("")
  const [previewUploadProgress, setPreviewUploadProgress] = useState<ImportUploadProgress | null>(null)
  // AQU-430 (fix): a commit failure must be visible during the preview screen.
  // UploadPanel is unmounted here, so its local error never shows — surface it
  // up to this level and pass it to PreviewPanel instead of failing silently.
  const [previewCommitError, setPreviewCommitError] = useState<string | null>(null)
  // Source cells of the file being re-imported, so the preview can say how
  // many cells the upload would add or update. Null until that read finishes.
  const [reimportSources, setReimportSources] = useState<ReimportCountedCell[] | null>(null)
  // AQU-249 fix (Fix 3): guard against Radix delivering onOpenChange(false) twice
  // in the same macrotask (closure-captured pendingImport stays non-null until
  // the re-render). Consumed synchronously so the second call is a no-op.
  const flushingRef = useRef(false)

  // The partner whose panel the "partner" screen shows, and that panel. Both are
  // undefined when no partner is selected or its integration is not present —
  // which is the stripped-build case, where the tile was never offered either.
  const activePartner = partnerId
    ? partnerIntegrations().find((integration) => integration.id === partnerId)
    : undefined
  const renderActivePartnerPanel = activePartner
    ? PARTNER_PANEL_RENDERERS.get(activePartner.id)
    : undefined

  // Reset to landing each time the dialog opens.
  useEffect(() => {
    if (open) {
      const reimportPartner = reimportTarget
        ? partnerIdForImportedFile(reimportTarget)
        : null
      setPartnerId(reimportPartner)
      setScreen(reimportTarget ? (reimportPartner ? "partner" : "upload") : recordingsFile ? "recordingsPick" : "landing")
      setPendingImport(null)
      setImportResult(null)
      setImportResultError(null)
      setCollisionState(null)
      setPreviewState(null)
      setPreviewUploadPhase("")
      setPreviewUploadProgress(null)
      setSpreadsheetSeedFile(null)
      setSpreadsheetReimportTarget(null)
      setSpreadsheetReturnScreen("landing")
      setJsonSeedFile(null)
      setJsonReimportTarget(null)
      setConfirming(false)
      setConfirmError(null)
      flushingRef.current = false
    }
  }, [open, reimportTarget, recordingsFile])

  const reimportFileId = reimportTarget?.fileId ?? null
  useEffect(() => {
    if (!open || !reimportFileId) {
      setReimportSources(null)
      return
    }
    let cancelled = false
    setReimportSources(null)
    void (async () => {
      try {
        const token = await getToken(reimportFileId)
        if (!token || cancelled) return
        const rows = await fetchAllFileCells(projectId, reimportFileId, token, "source")
        if (cancelled) return
        setReimportSources(rows.map((row) => ({
          cellId: row.cellId,
          value: row.value,
          valueHtml: row.valueHtml,
          canonicalRef: row.canonicalRef,
          anchorCellId: row.anchorCellId,
          ...(row.metadata ? { metadata: row.metadata } : {}),
          ...(row.hidden ? { hidden: true } : {}),
        })))
      } catch {
        if (!cancelled) setReimportSources(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, reimportFileId, projectId, getToken])

  const reimportChanges = useMemo(() => {
    if (!reimportTarget || !previewState || !reimportSources) return null
    try {
      const cells = previewState.results.flatMap((result) => {
        const fileType = detectFileType(result.originalName ?? result.name) ?? "txt"
        return buildBulkCellsWithSpeakers(result.strings, { fileName: result.name, fileType }).cells
      })
      return countReimportDiff(cells, reimportSources)
    } catch {
      return null
    }
  }, [reimportTarget, previewState, reimportSources])

  const finishPendingImport = useCallback(async (
    captured: NonNullable<typeof pendingImport>,
    rememberSkip: boolean,
  ) => {
    if (flushingRef.current) return
    flushingRef.current = true
    setConfirming(true)
    setConfirmError(null)
    try {
      await onImported(captured.refs, captured.inferredLanguages)
      if (rememberSkip) {
        try {
          localStorage.setItem(skipStorageKey(projectId), "true")
        } catch {
          // localStorage may be unavailable; the import itself still succeeded.
        }
      }
      setPendingImport(null)
      onOpenChange(false)
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      setPendingImport(captured)
      setConfirmError(t("importExport.dialog.finishSaveFailed", { message }))
    } finally {
      flushingRef.current = false
      setConfirming(false)
    }
  }, [onImported, onOpenChange, projectId, t])

  // Intercept dialog close while an imported file still needs its final project
  // handoff. Keep the dialog visible until that async write succeeds; on failure
  // the same direction screen shows a retryable error instead of closing and
  // leaving a console-only warning.
  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen && pendingImport !== null) {
        void finishPendingImport(pendingImport, false)
        return
      }
      onOpenChange(nextOpen)
    },
    [finishPendingImport, pendingImport, onOpenChange],
  )

  // Called by child panels when they finish importing. If the language
  // direction is ambiguous (source==target or target is empty after source is
  // set), show the one-time direction prompt instead of closing immediately.
  // AQU-277: accepts an optional `skipped` array — if any books were skipped,
  // the result screen is shown FIRST so the user can read/copy the report before
  // the dialog auto-closes or they explicitly dismiss.
  const handleChildImported = useCallback(
    async (
      refs: FileReference[],
      inferredLanguages?: { sourceLanguage?: string; targetLanguage?: string },
      skippedBooks?: { book: string; reason: string }[],
    ) => {
      // AQU-277: partial import — show result screen first, hold the close.
      if (skippedBooks && skippedBooks.length > 0) {
        analytics.capture(IMPORT_PARTIAL, {
          imported_count: refs.length,
          skipped_count: skippedBooks.length,
          project_id: projectId,
        })
        setImportResult({ refs, inferredLanguages, skipped: skippedBooks })
        setImportResultError(null)
        setScreen("result")
        // Persist per-project so a re-show is possible (bonus scope).
        try {
          const key = `aquilla.lastImportReport.${projectId}`
          localStorage.setItem(
            key,
            JSON.stringify({ ts: Date.now(), skipped: skippedBooks, importedCount: refs.length }),
          )
        } catch {
          // localStorage unavailable — ignore
        }
        return
      }

      // Lane rows name the direction. The active tag is often `""`, which does
      // not match a target lane tagged `fr`, so the language props can both be
      // empty while the project already has a source and a target.
      //
      // AQU-1596: the direction decision reads the *lane's* languages. A file's
      // declared languages are import information and can disagree with the
      // lane — letting a declaration stand in for the lane's language here is
      // what let a Spanish-declaring file answer the direction question for a
      // French lane. The declaration is still used, but only to pre-fill the
      // panel below as a suggestion.
      const direction = resolveImportDirection({
        lanes,
        activeTag: targetLang ?? "",
        sourceLanguage,
        targetLanguage,
      })
      const declaredSource = (inferredLanguages?.sourceLanguage ?? "").trim()
      const declaredTarget = (inferredLanguages?.targetLanguage ?? "").trim()

      // Respect the persisted per-project skip choice so we don't re-prompt on
      // every import once the user has deliberately deferred direction setup.
      const skipped = localStorage.getItem(skipStorageKey(projectId)) === "true"

      if (direction.needsDirection && !skipped) {
        setPendingImport({ refs, inferredLanguages })
        // The declared values are the suggestion: they pre-fill the inputs
        // wherever the lane has nothing usable to show, and the user's answer is
        // what actually gets saved (AQU-1596 — suggest or warn, never silently
        // adopt). "Usable" excludes a target equal to the source, which is the
        // broken state the panel exists to repair — there the declaration is
        // the most useful thing we can offer.
        const suggestedSource = direction.source || declaredSource
        const laneTargetUsable =
          direction.target !== "" && !languagesEqual(direction.source, direction.target)
        const suggestedTarget = laneTargetUsable ? direction.target : declaredTarget
        setDirectionSource(suggestedSource)
        setDirectionTarget(languagesEqual(suggestedSource, suggestedTarget) ? "" : suggestedTarget)
        setScreen("direction")
        return
      }

      analytics.capture(IMPORT_SUCCEEDED, {
        file_count: refs.length,
        project_id: projectId,
      })
      await onImported(refs, inferredLanguages)
      onOpenChange(false)
    },
    [lanes, targetLang, sourceLanguage, targetLanguage, projectId, onImported, onOpenChange, analytics],
  )

  // Lane rows can arrive after the import callback already opened an empty
  // direction form. A project whose lanes already name a source and a target
  // must not stay on that form. Closing does not record a skip.
  const directionAutoFinished = useRef<typeof pendingImport>(null)
  useEffect(() => {
    if (screen !== "direction" || !pendingImport) {
      if (screen !== "direction") directionAutoFinished.current = null
      return
    }
    const direction = resolveImportDirection({
      lanes,
      activeTag: targetLang ?? "",
      sourceLanguage,
      targetLanguage,
    })
    if (!direction.needsDirection) {
      if (directionAutoFinished.current === pendingImport) return
      directionAutoFinished.current = pendingImport
      void finishPendingImport(pendingImport, false)
      return
    }
    // A source can arrive before any target. Show it. Leave an equal target
    // blank: the form cleared it so the person can type a different one, and
    // putting it back would lock the field.
    setDirectionSource((current) => (current.trim() ? current : direction.source))
  }, [screen, pendingImport, lanes, targetLang, sourceLanguage, targetLanguage, finishPendingImport])

  // AQU-277: called from ResultPanel when the user explicitly dismisses the
  // import-result screen. At this point we flush the actual onImported callback
  // and close. If the result also triggers a direction prompt, we fall through
  // the normal direction-screen path.
  const handleResultDismiss = useCallback(async () => {
    if (!importResult) return
    const { refs, inferredLanguages } = importResult
    setImportResultError(null)
    try {
      // Run through the normal post-import flow (direction prompt if needed).
      // Retain the report until the handoff succeeds so Close is safely retryable.
      await handleChildImported(refs, inferredLanguages)
      setImportResult(null)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setImportResultError(t("importExport.dialog.finishSaveFailed", { message }))
    }
  }, [importResult, handleChildImported, t])

  // BLOCKER 1 fix: values confirmed via DirectionPanel are EXPLICIT — they
  // replace current values, not merely fill empty slots.
  async function handleDirectionConfirm() {
    if (!pendingImport || confirming || flushingRef.current) return
    // AQU-249 fix: clear inline error from any previous attempt.
    setConfirmError(null)
    setConfirming(true)
    flushingRef.current = true
    const captured = pendingImport
    // Null out synchronously as a double-click guard.
    setPendingImport(null)
    try {
      const mergedLanguages = {
        ...(captured.inferredLanguages ?? {}),
        // AQU-1596: the confirmed value is exactly what stands in the field.
        // The source used to fall back to the file's declaration when the user
        // cleared it, which turned a declaration the user had just deleted into
        // the lane's language. Cleared now means "leave the lane alone", which
        // is what the target side already did.
        sourceLanguage: directionSource.trim() || undefined,
        targetLanguage: directionTarget.trim() || undefined,
        // BLOCKER 1: mark as explicit so handleImported in ProjectWorkspace
        // REPLACES current values instead of only filling empty slots.
        explicit: true,
      }
      await onImported(captured.refs, mergedLanguages)
      onOpenChange(false)
    } catch (err: unknown) {
      // AQU-249 fix: on failure restore the direction screen so the user can
      // retry or skip. The rejection MUST NOT escape as an unhandled rejection.
      setPendingImport(captured)
      const message = err instanceof Error ? err.message : String(err)
      setConfirmError(t("importExport.dialog.saveFailed", { message }))
    } finally {
      flushingRef.current = false
      setConfirming(false)
    }
  }

  function handleDirectionSkip() {
    if (!pendingImport || confirming) return
    void finishPendingImport(pendingImport, true)
  }

  // AQU-1365: the open file as the opening gate sees it.
  function gateInput(wantedFileId: string) {
    return {
      wantedFileId,
      activeFileId: translation?.activeFileId ?? null,
      cellsLoading: translation?.activeFileLoading ?? false,
      cellsRefreshing: translation?.activeFileRefreshing ?? false,
      cellsError: translation?.activeFileFailed ?? false,
      cellCount: translation?.activeFileCells.length ?? 0,
      firstCellFileId: translation?.activeFileCells[0]?.fileId,
    }
  }

  // AQU-1365: review `file` as the translation of `fileId`. When that is not
  // the open file, the editor opens it behind the dialog, and the review waits
  // until every one of its lines has loaded: it matches against the lines it
  // is handed when it mounts.
  function startTranslation(
    file: File,
    fileId: string,
    { suggested }: TranslationStartOptions,
    entry: TranslationEntry = "translation",
  ) {
    if (!translation) return
    setHeldTranslationFile(null)
    beginTranslationRun({ way: "file", file, fileId, suggested, entry })
  }

  // AQU-1365: eBible or a paired spreadsheet into the chosen file. A held
  // upload stays held: Back from either lands on the chooser as it was left.
  function startOtherWay(way: TranslationOtherWay) {
    if (!translation || translationFileId === null) return
    beginTranslationRun({ way, file: null, fileId: translationFileId, suggested: false, entry: "translation" })
  }

  function beginTranslationRun(run: Omit<TranslationRun, "key">) {
    if (!translation) return
    const { fileId } = run
    translationRunCount.current += 1
    setTranslationFileId(fileId)
    setTranslationNotice(null)
    setTranslationBack(null)
    setTranslationRun({ ...run, key: `${fileId}:${translationRunCount.current}` })
    analytics.capture(IMPORT_STARTED, {
      import_type: TRANSLATION_IMPORT_TYPE[run.way],
      entry: run.entry,
      suggested: run.suggested,
      project_id: projectId,
    })
    if (translation.activeFileId !== fileId) {
      translation.openFile(fileId)
      setOpening({ gate: { file: fileId, sawLoad: false }, state: "waiting" })
      setScreen("translationOpening")
      return
    }
    // Already open, and opened before this dialog was, so its load has had
    // its chance: a settled file with no lines counts as loaded instead of
    // waiting for a load that is not coming.
    const first = nextImportFileGate(
      { file: fileId, sawLoad: !translation.activeFileLoading },
      gateInput(fileId),
    )
    setOpening(first)
    setScreen(first.state === "ready" ? TRANSLATION_READY_SCREEN[run.way] : "translationOpening")
  }

  // AQU-1365: the source path's "Is this a translation?" check. Runs after
  // the uploads are parsed and before the preview, so nothing exists yet.
  // Resolves false (carry on as before) when nothing looks like one.
  function translationCheckFor(returnScreen: "upload" | "gdrive") {
    if (!translation) return undefined
    const host = translation
    return async (
      uploads: UploadForTranslationCheck[],
      resume: (choice: TranslationCheckResume) => Promise<void>,
      fileCount: number,
    ): Promise<boolean> => {
      const open = uploads.filter((upload) => !upload.resolved)
      if (open.length === 0 || translationFiles.length === 0) return false
      // The full language catalog knows a project's "Siberian Tatar" is `sty`.
      // It is loaded only when a header could name a language, and a failed
      // load falls back to the bundled list rather than skipping the check.
      const namesLanguage = host.targetLanguages.length > 0
        && open.some((upload) => upload.header.fields.length > 0 || upload.header.notes.length > 0)
      let catalog: readonly LanguageEntry[] = []
      if (namesLanguage) {
        catalog = peekFullLanguageCatalog() ?? await loadFullLanguageCatalog().catch(() => LANGUAGES)
      }
      const signals = translationSignals({
        uploads: open,
        existingFiles: translationFiles,
        sourceLanguage,
        targetLanguages: host.targetLanguages.map((lane) => lane.language),
        catalog,
      })
      if (signals.length === 0) return false
      setTranslationCheck({
        layout: translationCheckLayout(signals, fileCount),
        signals,
        uploads,
        fileCount,
        resume,
        returnScreen,
        catalog,
      })
      setScreen("translationCheck")
      return true
    }
  }

  function answerTranslationCheck(choice: TranslationCheckChoice) {
    const check = translationCheck
    if (!check) return
    analytics.capture(IMPORT_TRANSLATION_CHECK, {
      signal: translationCheckSignal(check.signals),
      file_count: check.fileCount,
      flagged_count: check.signals.length,
      choice,
      project_id: projectId,
    })
    const { layout } = check
    const flaggedFile = layout.kind === "many"
      ? undefined
      : check.uploads.find((upload) => upload.fileKey === layout.signal.fileKey)?.file
    switch (choice) {
      case "back":
        setTranslationCheck(null)
        setScreen(check.returnScreen)
        return
      case "translation":
        // "A translation of Jonah": the same File goes to the
        // review, so nothing is dropped twice. Choosing Jonah here is the
        // person's own choice, as if they had picked it.
        if (layout.kind !== "sameBook" || !flaggedFile) return
        setTranslationCheck(null)
        setIntent("translation")
        startTranslation(flaggedFile, layout.book.file.id, { suggested: false }, "translation-check")
        return
      case "choose-file":
        if (!flaggedFile) return
        setTranslationCheck(null)
        setIntent("translation")
        setTranslationRun(null)
        setTranslationNotice(null)
        // Nothing chosen yet. The picker would otherwise start on the open
        // file with Continue live, and a quick Continue sent the upload into
        // whatever file happened to be open: the one thing this screen exists
        // to stop. The person names the file, or takes the one the held box
        // offers for the upload's book.
        setTranslationFileId(null)
        setHeldTranslationFile(flaggedFile)
        setScreen("landing")
        return
      case "update": {
        // The collision screen's "Update existing": re-import in place, which
        // keeps the file's translations. Keyed by the same keys
        // `emitParsedFile` looks up: a USFM upload's result has no book code,
        // so its name is what finds Jonah (AQU-1365 review).
        if (layout.kind !== "sameBook" || !layout.book.file.bookCertain) return
        const flagged = check.uploads.find((upload) => upload.fileKey === layout.signal.fileKey)
        const keys = new Set([
          layout.book.bookCode,
          ...(flagged?.results ?? [])
            .filter((result) => result.books.includes(layout.book.bookCode))
            .flatMap((result) => result.reimportKeys),
        ])
        void check.resume({ reimportFileIds: new Map([...keys].map((key) => [key, layout.book.file.id])) })
        return
      }
      case "leave-out": {
        const flagged = new Set(check.signals.map((signal) => signal.fileKey))
        void check.resume({
          leaveOut: new Set(check.uploads.filter((upload) => flagged.has(upload.fileKey)).map((upload) => upload.file)),
        })
        return
      }
      case "separate":
      case "import-all":
        void check.resume({})
        return
    }
  }

  // AQU-1365 review: a language the check found, by the lane's own name (a
  // lane stored as "ru" reads "Russian"), and whether it is the lane open in
  // the editor, which is the only one a translation import fills.
  function describeCheckedLanguage(language: string): { name: string; active: boolean } {
    const lane = translation?.targetLanguages.find((entry) => entry.language === language)
      ?? translation?.targetLanguages.find((entry) => languagesEqual(entry.language, language))
    const lower = language.trim().toLowerCase()
    const named = translationCheck?.catalog.find((entry) => entry.code === lower || entry.altCode === lower)?.name
    return { name: lane?.label?.trim() || named || language, active: lane?.active ?? false }
  }

  // AQU-1365: the review's "Import into Ruth instead" offers a file only when
  // exactly one holds the book.
  function translationFileForBook(bookCode: string) {
    const matches = filesForBook(translationFiles, bookCode)
    return matches.length === 1 ? { id: matches[0].id, name: matches[0].name } : undefined
  }

  // Stable on purpose: the review reports its back arrow from an effect keyed
  // on this callback, and that report re-renders the dialog. A fresh function
  // every render would loop.
  const backToTranslationChooser = useCallback(() => {
    if (translationRun) {
      if (translationRun.file) setHeldTranslationFile(translationRun.file)
      setTranslationFileId(translationRun.fileId)
    }
    setTranslationRun(null)
    setTranslationBack(null)
    setScreen("landing")
  }, [translationRun])

  // AQU-1365: re-check the opening gate whenever the open file's state moves.
  const openingFileId = screen === "translationOpening" ? translationRun?.fileId ?? null : null
  const openingFileGone = openingFileId !== null && !translationFiles.some((file) => file.id === openingFileId)
  const hostActiveFileId = translation?.activeFileId ?? null
  const hostLoading = translation?.activeFileLoading ?? false
  const hostRefreshing = translation?.activeFileRefreshing ?? false
  const hostFailed = translation?.activeFileFailed ?? false
  const hostCellCount = translation?.activeFileCells.length ?? 0
  const hostFirstCellFileId = translation?.activeFileCells[0]?.fileId
  // Adjusted while rendering rather than in an effect: the gate is derived
  // from props, and the reducer hands back the same object once it settles,
  // so this converges in one extra pass instead of a commit per step.
  if (openingFileId !== null) {
    if (openingFileGone) {
      // Deleted while it opened: its lines are never coming, so hand the
      // upload back to the chooser with nothing chosen. (The other ways have
      // no upload of their own; a held one stays held.)
      if (translationRun?.file) setHeldTranslationFile(translationRun.file)
      setTranslationFileId(null)
      setTranslationRun(null)
      setTranslationNotice(t("importExport.translation.fileGone"))
      setScreen("landing")
    } else {
      const next = nextImportFileGate(opening.gate, {
        wantedFileId: openingFileId,
        activeFileId: hostActiveFileId,
        cellsLoading: hostLoading,
        cellsRefreshing: hostRefreshing,
        cellsError: hostFailed,
        cellCount: hostCellCount,
        firstCellFileId: hostFirstCellFileId,
      })
      if (next.gate !== opening.gate || next.state !== opening.state) setOpening(next)
      if (next.state === "ready" && translationRun) setScreen(TRANSLATION_READY_SCREEN[translationRun.way])
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className={cn("flex max-h-[90dvh] flex-col", screen === "recordingsReview" ? "sm:max-w-4xl" : "sm:max-w-2xl")}>
        <DialogHeader>
          <DialogTitle>
            {reimportTarget && (screen === "upload" || screen === "partner" || screen === "gdrive") ? (
              <div className="flex min-w-0 items-center gap-2">
                <ImportDialogBackButton
                  onClick={() => {
                    // The file may have been read by the wrong importer. Back
                    // returns to the chooser; the re-import of this file stays
                    // in effect for whichever importer is picked next.
                    setPartnerId(null)
                    setIntent("source")
                    setScreen("landing")
                  }}
                  label={t("importExport.dialog.backToImportTypes")}
                />
                <span className="min-w-0 truncate">
                  {t("importExport.reimport.title", { name: reimportTarget.name })}
                </span>
              </div>
            ) : reimportTarget && screen === "preview" ? (
              <div className="flex min-w-0 items-center gap-2">
                <ImportDialogBackButton
                  onClick={() => {
                    const returnScreen = previewState?.returnScreen ?? "upload"
                    setPreviewState(null)
                    setPreviewCommitError(null)
                    setScreen(returnScreen)
                  }}
                  label={t("importExport.dialog.backToFileSelection")}
                />
                <span className="min-w-0 truncate">
                  {t("importExport.reimport.title", { name: reimportTarget.name })}
                </span>
              </div>
            ) : reimportTarget && screen === "landing" ? (
              <span className="min-w-0 truncate">
                {t("importExport.reimport.title", { name: reimportTarget.name })}
              </span>
            ) : screen === "recordingsPick" || screen === "recordingsReview" ? (
              <div className="flex min-w-0 items-center gap-2">
                <ImportDialogBackButton
                  onClick={() => {
                    if (screen === "recordingsReview") setScreen(recordingsFile ? "recordingsPick" : "landing")
                    else onOpenChange(false)
                  }}
                  label={screen === "recordingsReview" ? t("importExport.dialog.backToFileSelection") : t("common.cancel")}
                />
                <span className="min-w-0 truncate">
                  {recordingsFile
                    ? t("recordingsUpload.titleInto", { fileName: recordingsFile.name })
                    : t("recordingsUpload.title")}
                </span>
              </div>
            ) : screen === "landing" ? (
              t("nav.workspaceActions.import")
            ) : screen === "direction" ? (
              t("importExport.dialog.titleDirection")
            ) : screen === "result" ? (
              t("importExport.dialog.titleResult")
            ) : screen === "collision" ? (
              t("importExport.dialog.titleCollision")
            ) : screen === "translationCheck" && translationCheck ? (
              <div className="flex min-w-0 items-center gap-2">
                <ImportDialogBackButton
                  onClick={() => answerTranslationCheck("back")}
                  label={t("importExport.dialog.backToFileSelection")}
                />
                <span className="min-w-0">{translationCheckTitle(t, translationCheck.layout)}</span>
              </div>
            ) : screen === "translationOpening" || screen === "translationReview"
              || screen === "translationEbible" || screen === "translationPaired" ? (
              <div className="flex min-w-0 items-center gap-2">
                {screen === "translationReview" && translationBack ? (
                  <ImportDialogBackButton
                    onClick={translationBack.onBack}
                    label={translationBack.label}
                    disabled={translationBack.disabled}
                  />
                ) : (
                  <ImportDialogBackButton
                    onClick={backToTranslationChooser}
                    label={t("importExport.translation.backToChooser")}
                  />
                )}
                <span className="min-w-0 truncate">
                  {t(
                    // AQU-1673: the title names the mode, so someone who ticked
                    // "Stage as proposals" sees it before the final button.
                    translationMode === "proposal"
                      ? "importExport.translation.titleProposalsInto"
                      : "importExport.translation.titleInto",
                    { fileName: translationDestination?.name ?? "" },
                  )}
                </span>
              </div>
            ) : screen === "preview" ? (
              <div className="flex items-center gap-2">
                <ImportDialogBackButton
                  onClick={() => {
                    const returnScreen = previewState?.returnScreen ?? "upload"
                    setPreviewState(null)
                    setPreviewCommitError(null)
                    setScreen(returnScreen)
                  }}
                  label={t("importExport.dialog.backToFileSelection")}
                />
                {t("importExport.dialog.titlePreview")}
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <ImportDialogBackButton
                  onClick={() => setScreen("landing")}
                  label={t("importExport.dialog.backToImportTypes")}
                />
                {screen === "partner" ? t(activePartner?.importScreen?.titleKey ?? "importExport.landing.upload.title")
                  : screen === "extension" ? (extensionImporter?.importer.label ?? "")
                  : t(SCREEN_TITLE_KEYS[screen] ?? "importExport.landing.ebible.title")}
              </div>
            )}
          </DialogTitle>
        </DialogHeader>

        {/* AQU-1365: the translation review owns its scroll and pins its footer,
            so it sits outside the scrolling body (below), not inside it. */}
        {screen !== "translationReview" && screen !== "recordingsReview" && (
        <DialogBody>

        {screen === "landing" && translation && !reimportTarget && (
          <div className="pt-1 pb-4">
            <ImportIntentChoice
              value={intent}
              onChange={(next) => {
                setIntent(next)
                setTranslationNotice(null)
              }}
              sourceDisabledReason={sourceDisabledReason}
              translationDisabledReason={translationDisabledReason}
              {...(recordings ? { recordingsDisabledReason: recordings.disabledReason } : {})}
            />
          </div>
        )}

        {/* AQU-981: Recordings — the drop zone right under the choice, as the
            translation's file chooser sits under its card. */}
        {screen === "landing" && intent === "recordings" && recordings && (
          <RecordingsPicker
            fileName={null}
            languageLabel={recordings.languageLabel}
            onFiles={(files) => {
              setRecordingsChosen(files)
              setScreen("recordingsReview")
            }}
          />
        )}
        {screen === "recordingsPick" && recordings && recordingsFile && (
          <RecordingsPicker
            fileName={recordingsFile.name}
            languageLabel={recordings.languageLabel}
            onFiles={(files) => {
              setRecordingsChosen(files)
              setScreen("recordingsReview")
            }}
          />
        )}

        {screen === "landing" && intent === "translation" && translation && (
          <div className="pb-2">
            <TranslationChooser
              files={translationFiles}
              value={translationFileId}
              onValueChange={(fileId) => {
                setTranslationFileId(fileId)
                setTranslationNotice(null)
              }}
              languageLabel={translation.languageLabel}
              heldFile={heldTranslationFile}
              onHeldFileChange={setHeldTranslationFile}
              onStart={startTranslation}
              notice={translationNotice}
              onOtherWay={startOtherWay}
              laneOptions={translation.laneOptions}
              lane={targetLang ?? ""}
              onLaneChange={translation.onLaneChange}
              mode={translationMode}
              onModeChange={setTranslationMode}
            />
          </div>
        )}

        {screen === "translationOpening" && translationRun && (
          opening.state === "failed" ? (
            <div className="space-y-3 py-2">
              <p className="text-sm text-destructive" role="alert">
                {t("importExport.translation.openFailed", { fileName: translationDestination?.name ?? "" })}
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
                <Button onClick={() => translation?.retryActiveFile()}>{t("importExport.translation.tryAgain")}</Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3 py-2" aria-busy="true">
              <p className="text-sm font-medium" role="status">
                {t("importExport.translation.opening", { fileName: translationDestination?.name ?? "" })}
              </p>
              <div className="space-y-2.5 rounded-md border p-3">
                <LoadingCursor />
              </div>
              <div className="flex justify-end">
                <Button variant="ghost" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
              </div>
            </div>
          )
        )}

        {screen === "landing" && intent === "source" && (
          <ImportLanding
            allowDcs={patchDcsCursor !== undefined}
            translationOnlyElsewhere={translation !== undefined}
            linkProject={
              linkSource
                ? {
                    alreadyLinked: linkSource.alreadyLinked,
                    canLink: (linkSource.roleLevel ?? 0) >= ROLE.PROJECT_LEAD,
                  }
                : null
            }
            onPickExtensionImporter={(pick) => {
              setExtensionImporter(pick)
              setScreen("extension")
            }}
            onBeforeBuildImporter={() => onOpenChange(false)}
            onSelect={(s, selectedPartnerId) => {
              analytics.capture(IMPORT_STARTED, {
                import_type: selectedPartnerId ?? s,
                project_id: projectId,
              })
              setPartnerId(selectedPartnerId ?? null)
              if (s === "spreadsheet") {
                setSpreadsheetSeedFile(null)
                setSpreadsheetReimportTarget(null)
                setSpreadsheetReturnScreen("landing")
              }
              setScreen(s)
            }}
          />
        )}

        {/* AQU-1527: the same flow the settings card mounts — one component, so
            the picker, the pre-link preview and the cycle refusal cannot
            diverge between the two entry points. */}
        {screen === "linkProject" && linkSource && (
          <div className="space-y-3 py-1">
            <LinkSourceFlow
              projectId={projectId}
              roleLevel={linkSource.roleLevel}
              intro={
                <p className="text-sm text-muted-foreground">
                  {t("projectSettings.linkSource.description")}
                </p>
              }
              onLinked={() => {
                // Refresh first, close second: the file list the user is sent
                // back to is the thing that must already know about the link.
                linkSource.onLinked()
                onOpenChange(false)
              }}
              // AQU-1544: the link is saved but its files did not arrive. The
              // host still has to learn the project is linked (or this tile
              // would offer to link it again), but the dialog stays open on
              // the flow's "try again" — closing here is the silent success
              // this slice removes.
              onLinkSavedWithoutFiles={() => linkSource.onLinked()}
            />
          </div>
        )}

        {screen === "youtube" && (
          <TranscribeChoiceContext.Provider value={prepareTranscribeChoice ?? null}>
          <YouTubeImportPanel
            ctx={{ projectId, author: username, sourceLanguage,
              targetLanguage, targetLang, getToken }}
            onImported={handleChildImported}
            mediaDisabledReason={mediaDisabledReason}
          />
          </TranscribeChoiceContext.Provider>
        )}

        {screen === "upload" && (
          <TranscribeChoiceContext.Provider value={prepareTranscribeChoice ?? null}>
          <UploadPanel
            projectId={projectId}
            username={username}
            sourceLanguage={sourceLanguage}
            targetLanguage={targetLanguage}
            targetLang={targetLang}
            identityToken={identityToken}
            getToken={getToken}
            ttsSettings={ttsSettings}
            onCastUpdated={onCastUpdated}
            existingFiles={existingFiles}
            onCollision={(collisions, proceed) => {
              analytics.capture(IMPORT_COLLISION_DETECTED, {
                collision_count: collisions.length,
                project_id: projectId,
              })
              setCollisionState({ collisions, proceed })
              setScreen("collision")
            }}
            onPreview={(results, commit, filmUrls) => {
              setPreviewUploadPhase("")
              setPreviewUploadProgress(null)
              setPreviewCommitError(null)
              setPreviewState({ results, commit, returnScreen: "upload", filmUrls })
              setScreen("preview")
            }}
            onSpreadsheetFile={(file, reimportTarget) => {
              setSpreadsheetSeedFile(file)
              setSpreadsheetReimportTarget(reimportTarget ?? null)
              setSpreadsheetReturnScreen("upload")
              setScreen("spreadsheet")
            }}
            onJsonFile={(file, reimportTarget) => {
              setJsonSeedFile(file)
              setJsonReimportTarget(reimportTarget ?? null)
              setJsonReturnScreen("upload")
              setScreen("jsonKeys")
            }}
            onCommitPhase={setPreviewUploadPhase}
            onCommitProgress={setPreviewUploadProgress}
            onCommitError={setPreviewCommitError}
            onImported={handleChildImported}
            excludeFrontMatter={excludeFrontMatter}
            cellUnit={cellUnit}
            alignReimportedIdml={alignReimportedIdml}
            reimportTarget={reimportTarget}
            onTranslationCheck={translationCheckFor("upload")}
            mediaDisabledReason={mediaDisabledReason}
            onDubEpisode={onDubEpisodeImport ? (episode) => {
              onOpenChange(false)
              onDubEpisodeImport(episode)
            } : undefined}
          />
          </TranscribeChoiceContext.Provider>
        )}

        {screen === "gdrive" && (
          <TranscribeChoiceContext.Provider value={prepareTranscribeChoice ?? null}>
          <UploadPanel
            variant="gdrive"
            projectId={projectId}
            username={username}
            sourceLanguage={sourceLanguage}
            targetLanguage={targetLanguage}
            targetLang={targetLang}
            identityToken={identityToken}
            getToken={getToken}
            ttsSettings={ttsSettings}
            onCastUpdated={onCastUpdated}
            existingFiles={existingFiles}
            onCollision={(collisions, proceed) => {
              analytics.capture(IMPORT_COLLISION_DETECTED, {
                collision_count: collisions.length,
                project_id: projectId,
              })
              setCollisionState({ collisions, proceed })
              setScreen("collision")
            }}
            onPreview={(results, commit, filmUrls) => {
              setPreviewUploadPhase("")
              setPreviewUploadProgress(null)
              setPreviewCommitError(null)
              setPreviewState({ results, commit, returnScreen: "gdrive", filmUrls })
              setScreen("preview")
            }}
            onSpreadsheetFile={(file, reimportTarget) => {
              setSpreadsheetSeedFile(file)
              setSpreadsheetReimportTarget(reimportTarget ?? null)
              setSpreadsheetReturnScreen("gdrive")
              setScreen("spreadsheet")
            }}
            onJsonFile={(file, reimportTarget) => {
              setJsonSeedFile(file)
              setJsonReimportTarget(reimportTarget ?? null)
              setJsonReturnScreen("gdrive")
              setScreen("jsonKeys")
            }}
            onCommitPhase={setPreviewUploadPhase}
            onCommitProgress={setPreviewUploadProgress}
            onCommitError={setPreviewCommitError}
            onImported={handleChildImported}
            excludeFrontMatter={excludeFrontMatter}
            cellUnit={cellUnit}
            alignReimportedIdml={alignReimportedIdml}
            reimportTarget={reimportTarget}
            onTranslationCheck={translationCheckFor("gdrive")}
            mediaDisabledReason={mediaDisabledReason}
            onDubEpisode={onDubEpisodeImport ? (episode) => {
              onOpenChange(false)
              onDubEpisodeImport(episode)
            } : undefined}
          />
          </TranscribeChoiceContext.Provider>
        )}

        {screen === "localFolder" && (
          <div className="space-y-4 py-1">
            <ImportDialogBackButton label={t("common.back")} onClick={() => setScreen("landing")} />
            <LocalFolderSyncCard
              projectId={projectId}
              username={username}
              sourceLanguage={sourceLanguage}
              targetLanguage={targetLanguage}
              existingFiles={(existingFiles ?? []).flatMap((f) => (f.id ? [{ id: f.id, name: f.name }] : []))}
              getToken={getToken}
              onSourcesSynced={() => {
                onImported([])
              }}
            />
          </div>
        )}

        {screen === "ebible" && (
          <EBiblePanel
            // AQU-1365: with a translation path, New source text means source:
            // eBible into an existing file's target lives under A translation.
            mode={translation ? "source" : undefined}
            projectId={projectId}
            username={username}
            sourceLanguage={sourceLanguage}
            targetLanguage={targetLanguage}
            targetLang={targetLang}
            getToken={getToken}
            sourceCells={sourceCells}
            onImported={async (refs, inferredLanguages) => {
              await handleChildImported(refs, inferredLanguages)
            }}
            onTargetImported={ids => {
              onTargetBooksImported?.(ids)
              onOpenChange(false)
            }}
          />
        )}

        {screen === "helloao" && (
          <HelloaoPanel
            projectId={projectId}
            username={username}
            sourceLanguage={sourceLanguage}
            targetLanguage={targetLanguage}
            getToken={getToken}
            onImported={async (refs, inferredLanguages) => {
              await handleChildImported(refs, inferredLanguages)
            }}
          />
        )}

        {screen === "obs" && (
          <ObsPanel
            projectId={projectId}
            username={username}
            sourceLanguage={sourceLanguage}
            targetLanguage={targetLanguage}
            getToken={getToken}
            onImported={async (ref, inferredLanguages) => {
              await handleChildImported([ref], inferredLanguages)
            }}
          />
        )}

        {screen === "extension" && extensionImporter && (
          <ExtensionImportPanel
            toolId={extensionImporter.toolId}
            toolName={extensionImporter.toolName}
            importer={extensionImporter.importer}
            onDone={() => onOpenChange(false)}
          />
        )}

        {screen === "dcs" && patchDcsCursor && (
          <DcsPanel
            projectId={projectId}
            getToken={getToken}
            defaultLang={sourceLanguage}
            patchDcsCursor={patchDcsCursor}
            onImported={async (refs, inferredLanguages, skipped) => {
              await handleChildImported(refs, inferredLanguages, skipped)
            }}
            excludeFrontMatter={excludeFrontMatter}
          />
        )}

        {screen === "macula" && (
          <MaculaPanel
            projectId={projectId}
            username={username}
            getToken={getToken}
            onImported={async (refs) => {
              // Macula imports carry per-file source_language overrides (hbo/grc).
              // Pass the first detected language as the project's inferred source
              // only when the project's current source language is unset.
              await handleChildImported(refs)
            }}
          />
        )}

        {screen === "tn" && (
          <TnPanel
            projectId={projectId}
            username={username}
            getToken={getToken}
            onImported={async (ref) => {
              await handleChildImported([ref])
            }}
          />
        )}

        {screen === "partner" && renderActivePartnerPanel?.({
          loadingLabel: t("common.loading"),
          projectId,
          username,
          ...(sourceLanguage ? { sourceLanguage } : {}),
          ...(targetLanguage ? { targetLanguage } : {}),
          getToken,
          ...(targetLang !== undefined ? { targetLang } : {}),
          ...(alignReimportedIdml ? { alignReimportedIdml } : {}),
          onImported: async (ref) => {
            await handleChildImported([ref])
          },
          ...(reimportTarget ? {
            reimport: {
              fileId: reimportTarget.fileId,
              ...(reimportTarget.importProfile ? { profileId: reimportTarget.importProfile } : {}),
              ...(reimportTarget.corpusMarker ? { corpusMarker: reimportTarget.corpusMarker } : {}),
              existingNames: (existingFiles ?? []).map((file) => file.name),
              ...(reimportSources ? { existingSource: reimportSources } : {}),
            },
          } : {}),
        })}

        {screen === "sdbh" && (
          <SdbhPanel
            projectId={projectId}
            username={username}
            getToken={getToken}
            onImported={async (refs, inferredLanguages, skipped) => {
              await handleChildImported(refs, inferredLanguages, skipped)
            }}
          />
        )}

        {/* AQU-316: Spreadsheet importer (CSV / XLSX) with on-the-fly column mapping */}
        {screen === "spreadsheet" && (
          <SpreadsheetImportPanel
            projectId={projectId}
            username={username}
            sourceLanguage={sourceLanguage}
            targetLanguage={targetLanguage}
            targetLang={targetLang}
            getToken={getToken}
            ttsSettings={ttsSettings}
            onCastUpdated={onCastUpdated}
            onPreview={(results, commit) => {
              setPreviewUploadPhase("")
              setPreviewUploadProgress(null)
              setPreviewCommitError(null)
              setPreviewState({ results, commit, returnScreen: "spreadsheet" })
              setScreen("preview")
            }}
            onCommitError={setPreviewCommitError}
            onImported={async (refs) => {
              await handleChildImported(refs)
            }}
            initialFile={spreadsheetSeedFile}
            reimportTarget={spreadsheetReimportTarget}
            onCancel={() => {
              setSpreadsheetSeedFile(null)
              setSpreadsheetReimportTarget(null)
              setScreen(spreadsheetReturnScreen)
            }}
          />
        )}

        {/* AQU-525: JSON source import — pick the translatable keys first. */}
        {screen === "jsonKeys" && (
          <JsonImportPanel
            projectId={projectId}
            username={username}
            sourceLanguage={sourceLanguage}
            targetLanguage={targetLanguage}
            targetLang={targetLang}
            getToken={getToken}
            onPreview={(results, commit) => {
              setPreviewUploadPhase("")
              setPreviewUploadProgress(null)
              setPreviewCommitError(null)
              setPreviewState({ results, commit, returnScreen: "jsonKeys" })
              setScreen("preview")
            }}
            onCommitError={setPreviewCommitError}
            onImported={async (refs) => {
              await handleChildImported(refs)
            }}
            initialFile={jsonSeedFile}
            reimportTarget={jsonReimportTarget}
            onCancel={() => {
              setJsonSeedFile(null)
              setJsonReimportTarget(null)
              setScreen(jsonReturnScreen)
            }}
          />
        )}

        {/* AQU-315: Paired source+target import (translation memory) */}
        {screen === "paired" && sourceCells && sourceCells.length > 0 && (
          <PairedImportPanel
            projectId={projectId}
            username={username}
            targetLang={targetLang}
            sourceCells={sourceCells}
            getToken={getToken}
            onImported={(committedCount, ids) => {
              if (committedCount) onTargetBooksImported?.(ids)
              analytics.capture(IMPORT_SUCCEEDED, { file_count: committedCount, project_id: projectId })
              onOpenChange(false)
            }}
            onCancel={() => setScreen("landing")}
          />
        )}
        {screen === "paired" && (!sourceCells || sourceCells.length === 0) && (
          <div className="py-4 text-center text-sm text-muted-foreground">
            {t("importExport.dialog.pairedNeedsSourceCells")}
          </div>
        )}

        {/* AQU-1365: the other ways into a chosen file, mounted once every
            line of it is loaded (the same opening gate as a dropped file):
            both match against the lines they are handed. The open file IS the
            destination by then, so its lines are the host's open-file lines. */}
        {(screen === "translationEbible" || screen === "translationPaired") && translationRun && translation
          && translation.activeFileCells.length === 0 && (
          <div className="space-y-3 py-2">
            <p className="text-sm text-muted-foreground">
              {t("importExport.translation.fileHasNoLines", { fileName: translationDestination?.name ?? "" })}
            </p>
            <div className="flex justify-end">
              <Button variant="outline" onClick={backToTranslationChooser}>{t("common.back")}</Button>
            </div>
          </div>
        )}
        {screen === "translationEbible" && translationRun && translation && translation.activeFileCells.length > 0 && (
          <EBiblePanel
            key={translationRun.key}
            mode="target"
            projectId={projectId}
            username={username}
            sourceLanguage={sourceLanguage}
            targetLanguage={targetLanguage}
            targetLang={targetLang}
            getToken={getToken}
            sourceCells={translation.activeFileCells}
            onImported={handleChildImported}
            onTargetImported={ids => {
              onTargetBooksImported?.(ids)
              analytics.capture(IMPORT_SUCCEEDED, {
                import_type: TRANSLATION_IMPORT_TYPE.ebible,
                entry: translationRun.entry,
                project_id: projectId,
              })
              onOpenChange(false)
            }}
          />
        )}
        {screen === "translationPaired" && translationRun && translation && translation.activeFileCells.length > 0 && (
          <PairedImportPanel
            key={translationRun.key}
            projectId={projectId}
            username={username}
            targetLang={targetLang}
            sourceCells={translation.activeFileCells}
            getToken={getToken}
            onImported={(committedCount, ids) => {
              if (committedCount) onTargetBooksImported?.(ids)
              analytics.capture(IMPORT_SUCCEEDED, {
                import_type: TRANSLATION_IMPORT_TYPE.paired,
                entry: translationRun.entry,
                file_count: committedCount,
                project_id: projectId,
              })
              onOpenChange(false)
            }}
            onCancel={backToTranslationChooser}
          />
        )}

        {screen === "direction" && (
          <DirectionPanel
            sourceLanguage={directionSource}
            targetLanguage={directionTarget}
            onSourceChange={setDirectionSource}
            onTargetChange={setDirectionTarget}
            onConfirm={handleDirectionConfirm}
            onSkip={handleDirectionSkip}
            confirming={confirming}
            error={confirmError}
          />
        )}

        {/* AQU-277: partial-import result screen */}
        {screen === "result" && importResult && (
          <ImportResultPanel
            importedCount={importResult.refs.length}
            skipped={importResult.skipped}
            onDismiss={handleResultDismiss}
            error={importResultError}
          />
        )}

        {/* AQU-310: preview — parsed cells waiting for user confirmation before upload */}
        {/* AQU-430: uploadPhase/uploadProgress surfaced from UploadPanel.doCommit */}
        {screen === "preview" && previewState && (
          <PreviewPanel
            results={previewState.results}
            onConfirm={async (options) => {
              setPreviewCommitError(null)
              await previewState.commit(options)
            }}
            onCancel={() => {
              const returnScreen = previewState.returnScreen
              setPreviewState(null)
              setPreviewCommitError(null)
              setScreen(returnScreen)
            }}
            uploadPhase={previewUploadPhase}
            uploadProgress={previewUploadProgress}
            error={previewCommitError}
            reimport={reimportTarget != null}
            reimportChanges={reimportChanges}
            filmUrls={previewState.filmUrls}
          />
        )}

        {screen === "translationCheck" && translationCheck && (
          <TranslationCheckPanel
            layout={translationCheck.layout}
            fileCount={translationCheck.fileCount}
            canImportTranslation={translation?.disabledReason === null}
            describeLanguage={describeCheckedLanguage}
            onChoose={answerTranslationCheck}
          />
        )}

        {/* AQU-287: collision guard — shown when re-importing into an existing project */}
        {screen === "collision" && collisionState && (
          <CollisionPanel
            collisions={collisionState.collisions}
            onResolve={async (resolution) => {
              const totalCount = collisionState.collisions.length
              const skippedCount = resolution.skipKeys.size
              const updatedCount = resolution.reimportFileIds.size
              const duplicatedCount = totalCount - skippedCount - updatedCount
              if (skippedCount > 0) {
                analytics.capture(IMPORT_COLLISION_SKIPPED, {
                  skipped_count: skippedCount,
                  duplicated_count: duplicatedCount,
                  updated_count: updatedCount,
                  project_id: projectId,
                })
              } else {
                analytics.capture(IMPORT_COLLISION_DUPLICATED, {
                  duplicated_count: duplicatedCount,
                  updated_count: updatedCount,
                  project_id: projectId,
                })
              }
              setCollisionState(null)
              setScreen("upload")
              await collisionState.proceed(resolution)
            }}
            onCancel={() => {
              setCollisionState(null)
              setScreen("upload")
            }}
          />
        )}
        </DialogBody>
        )}

        {/* AQU-981: where every recording goes; owns its scroll and footer. */}
        {screen === "recordingsReview" && recordings && recordingsChosen && (
          <div className="flex min-h-0 flex-1 flex-col">
            <RecordingsReview
              projectId={projectId}
              file={recordingsFile}
              projectFiles={recordings.files}
              getToken={getToken}
              lane={targetLang ?? ""}
              languageLabel={recordings.languageLabel}
              username={username}
              chosen={recordingsChosen}
              canAskAssistant={recordings.canAskAssistant ?? false}
              onStarted={() => {
                analytics.capture(IMPORT_STARTED, { import_type: "recordings", project_id: projectId, file_count: recordingsChosen.length })
                onOpenChange(false)
              }}
              onCancel={() => onOpenChange(false)}
            />
          </div>
        )}

        {/* AQU-1365: the existing target-import review, handed the dropped
            file so it starts matching straight away. Mounted only once every
            line of the destination is loaded (the opening gate above). */}
        {screen === "translationReview" && translationRun?.file && translation && (
          <div className="flex min-h-0 flex-1 flex-col">
            <FileTargetImportPanel
              key={translationRun.key}
              projectId={projectId}
              username={username}
              targetLang={targetLang}
              fileName={translationDestination?.name ?? ""}
              filmUrl={translationDestination?.coreMediaUrl}
              cells={translation.activeFileCells}
              getToken={getToken}
              applyOptimisticTargetEdits={translation.applyOptimisticTargetEdits}
              excludeFrontMatter={excludeFrontMatter}
              cellUnit={cellUnit}
              initialFile={translationRun.file}
              onBackToFileChoice={backToTranslationChooser}
              fileForBook={translationFileForBook}
              onUseFile={(fileId) => {
                if (!translationRun.file) return
                startTranslation(translationRun.file, fileId, { suggested: false }, "review-switch")
              }}
              onBackChange={setTranslationBack}
              mode={translationMode}
              jwt={identityToken ?? null}
              onProposalsStaged={(result) => {
                analytics.capture(IMPORT_SUCCEEDED, {
                  import_type: "file-target-proposals",
                  entry: translationRun.entry,
                  suggested: translationRun.suggested,
                  // Staged, NOT committed — a proposal import that reported
                  // `cell_count` the way the direct path does would read as
                  // written text in the same dashboards (AQU-1673).
                  staged_count: result.stagedCount,
                  skipped_unchanged_count: result.skippedUnchangedCount,
                  project_id: projectId,
                  target_lane: translationLaneProperty,
                })
                translation.onProposalsStaged?.(result)
                onOpenChange(false)
              }}
              onImported={(committedCount) => {
                if (committedCount && translation.activeFileCells[0]) onTargetBooksImported?.([translation.activeFileCells[0].fileId])
                analytics.capture(IMPORT_SUCCEEDED, {
                  import_type: "file-target",
                  entry: translationRun.entry,
                  suggested: translationRun.suggested,
                  // `file_count` has always carried the CELL count here; existing
                  // dashboards read it, so it stays and `cell_count` names the
                  // same number honestly for anything new (AQU-1669).
                  file_count: committedCount,
                  cell_count: committedCount,
                  project_id: projectId,
                  target_lane: translationLaneProperty,
                })
                onOpenChange(false)
              }}
              onError={(message, phase) => {
                analytics.capture(IMPORT_FAILED, {
                  import_type: translationMode === "proposal" ? "file-target-proposals" : "file-target",
                  entry: translationRun.entry,
                  phase,
                  project_id: projectId,
                  target_lane: translationLaneProperty,
                  error: message,
                })
              }}
              onCancel={() => onOpenChange(false)}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Beta badge — mirrors codex-editor's convention of flagging not-ready importers.
// AQU-310: shown on Macula and Translation Notes importers.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Import landing — grouped, scannable chooser
//
// Mirrors codex-editor's NewSourceUploader: two goal-named tiers (the formats
// most projects start with, then domain-specific workflows) instead of a flat
// wall of nine equally-weighted cards. Each option leads with an icon and a
// single-line purpose so the chooser scans fast. Built from shadcn Card/Badge
// so it inherits the app theme.
// ---------------------------------------------------------------------------

// AQU-832: title/hint/description are catalog keys, not English strings — this
// table is module-level, evaluated once before any I18nProvider exists, so it
// cannot call t() itself. OptionCard resolves each key at render time instead.
type ImportOption = {
  /** Screen to route to on select. Omitted for not-yet-available options. */
  id?: Screen
  titleKey: MessageKey
  /** Short qualifier shown in lighter weight after the title. */
  hintKey?: MessageKey
  descriptionKey: MessageKey
  icon: LucideIcon
  badge?: "beta" | "soon"
  disabled?: boolean
  /**
   * Why this option is disabled, when it is disabled for a reason other than
   * "not built yet" (AQU-1527). Replaces the coming-soon tooltip so a tile that
   * exists but cannot be used here says what would make it usable.
   */
  disabledReasonKey?: MessageKey
  /** Set on a tile contributed by a partner integration; routes to screen "partner". */
  partnerId?: string
}

const POPULAR_OPTIONS: ImportOption[] = [
  { id: "upload", titleKey: "importExport.landing.upload.title", icon: Upload,
    descriptionKey: "importExport.landing.upload.description" },
  { id: "gdrive", titleKey: "importExport.landing.gdrive.title", hintKey: "importExport.landing.gdrive.hint", icon: CloudDownload, badge: "beta",
    descriptionKey: "importExport.googleDrive.description" },
  { id: "localFolder", titleKey: "importExport.landing.localFolder.title", hintKey: "importExport.landing.localFolder.hint", icon: FolderSync, badge: "beta",
    descriptionKey: "importExport.landing.localFolder.description" },
  { id: "ebible", titleKey: "importExport.landing.ebible.title", hintKey: "importExport.landing.ebible.hint", icon: Library,
    descriptionKey: "importExport.landing.ebible.description" },
  { id: "helloao", titleKey: "importExport.landing.helloao.title", hintKey: "importExport.landing.helloao.hint", icon: Globe,
    descriptionKey: "importExport.landing.helloao.description" },
  { id: "spreadsheet", titleKey: "importExport.landing.spreadsheet.title", hintKey: "importExport.landing.spreadsheet.hint", icon: Table2, badge: "beta",
    descriptionKey: "importExport.landing.spreadsheet.description" },
  { id: "youtube", titleKey: "importExport.landing.youtube.title", icon: Video,
    descriptionKey: "importExport.landing.youtube.description" },
]

const SPECIALIZED_OPTIONS: ImportOption[] = [
  { id: "macula", titleKey: "importExport.landing.macula.title", icon: Languages, badge: "beta",
    descriptionKey: "importExport.landing.macula.description" },
  { id: "paired", titleKey: "importExport.landing.paired.title", icon: ArrowLeftRight, badge: "beta",
    descriptionKey: "importExport.landing.paired.description" },
  { id: "tn", titleKey: "importExport.landing.tn.title", hintKey: "importExport.landing.tn.hint", icon: StickyNote, badge: "beta",
    descriptionKey: "importExport.landing.tn.description" },
  { id: "obs", titleKey: "importExport.landing.obs.title", hintKey: "importExport.landing.obs.hint", icon: BookImage, badge: "beta",
    descriptionKey: "importExport.landing.obs.description" },
  { id: "dcs", titleKey: "importExport.landing.dcs.title", hintKey: "importExport.landing.dcs.hint", icon: Cloud, badge: "beta",
    descriptionKey: "importExport.landing.dcs.description" },
  { id: "sdbh", titleKey: "importExport.landing.sdbh.title", hintKey: "importExport.landing.sdbh.hint", icon: BookA, badge: "beta",
    descriptionKey: "importExport.landing.sdbh.description" },
  { id: "upload", titleKey: "importExport.landing.tm.title", hintKey: "importExport.landing.tm.hint", icon: Database,
    descriptionKey: "importExport.landing.tm.description" },
]

/**
 * Tiles contributed by the partner integrations that are present (AQU-1286).
 * Empty when the `partner-integrations` folders have been stripped, which is how
 * those importers "simply do not appear" rather than erroring.
 */
const PARTNER_OPTIONS: ImportOption[] = partnerIntegrations().flatMap((integration) => {
  const screen = integration.importScreen
  if (!screen) return []
  return [{
    id: "partner" as const,
    partnerId: integration.id,
    titleKey: screen.titleKey,
    ...(screen.hintKey ? { hintKey: screen.hintKey } : {}),
    descriptionKey: screen.descriptionKey,
    icon: screen.icon,
    ...(screen.badge ? { badge: screen.badge } : {}),
  }]
})

/**
 * One renderer per present partner, built once at module load.
 *
 * `lazy()` must be called once per partner rather than once per render — a fresh
 * lazy component each render would remount the panel and refetch its chunk. The
 * map holds element factories rather than components so the render site never
 * puts a locally-bound component into JSX; the component (`Panel`) is a stable
 * module-level binding, which is what keeps its identity — and the panel's state
 * — intact across renders.
 */
const PARTNER_PANEL_RENDERERS: ReadonlyMap<string, (props: PartnerPanelHostProps) => ReactNode> =
  new Map(partnerIntegrations().flatMap((integration) => {
    const screen = integration.importScreen
    if (!screen) return []
    const Panel = lazy(screen.panel)
    const render = ({ loadingLabel, ...props }: PartnerPanelHostProps) => (
      <Suspense fallback={<p className="py-4 text-sm text-muted-foreground">{loadingLabel}</p>}>
        <Panel {...props} />
      </Suspense>
    )
    return [[integration.id, render] as const]
  }))

interface PartnerPanelHostProps extends PartnerImportPanelProps {
  /** Resolved by the caller, which has the I18nProvider context this does not. */
  loadingLabel: string
}

function OptionBadge({ kind }: { kind: "beta" | "soon" }) {
  const t = useT()
  if (kind === "soon") {
    return <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-medium">{t("importExport.landing.badgeSoon")}</Badge>
  }
  return (
    <Badge
      variant="secondary"
      className="border border-amber-200 bg-amber-100 px-1.5 py-0 text-[10px] font-medium text-amber-700 dark:border-amber-800 dark:bg-amber-900/40 dark:text-amber-400"
    >
      {t("importExport.landing.badgeBeta")}
    </Badge>
  )
}

function OptionCard({ option, onSelect }: { option: ImportOption; onSelect: (s: Screen, partnerId?: string) => void }) {
  const t = useT()
  const title = t(option.titleKey)
  return (
    <ImportOptionCard
      icon={option.icon}
      title={title}
      hint={option.hintKey ? t(option.hintKey) : undefined}
      badge={option.badge ? <OptionBadge kind={option.badge} /> : undefined}
      description={t(option.descriptionKey)}
      disabled={option.disabled}
      disabledTooltip={
        !option.disabled
          ? undefined
          : option.disabledReasonKey
            ? t(option.disabledReasonKey)
            : t("importExport.landing.comingSoonTooltip", { title })
      }
      onSelect={() => {
        if (option.id) onSelect(option.id, option.partnerId)
      }}
    />
  )
}

function ImportSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <h3 className="px-0.5 text-xs font-medium text-muted-foreground/70">{label}</h3>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">{children}</div>
    </div>
  )
}

/**
 * AQU-1527: the "From another project" tile, built per render because its state
 * depends on this project — unlike every other option, which is the same for
 * everyone.
 *
 * It is offered rather than hidden in both unusable cases, because hiding it is
 * what sent people to the forums in the first place: the capability existed and
 * nothing on screen said so. Disabled-with-a-reason tells a Contributor who to
 * ask, and tells a lead on an already-linked project that the thing they are
 * looking for is in settings (a project has one upstream at a time, so the flow
 * would only be refused).
 */
function linkProjectOption({ alreadyLinked, canLink }: LinkProjectAvailability): ImportOption {
  const reasonKey: MessageKey | undefined = alreadyLinked
    ? "importExport.landing.linkProject.alreadyLinkedTooltip"
    : !canLink
      ? "importExport.landing.linkProject.roleTooltip"
      : undefined
  return {
    id: "linkProject",
    titleKey: "importExport.landing.linkProject.title",
    hintKey: "importExport.landing.linkProject.hint",
    descriptionKey: "importExport.landing.linkProject.description",
    icon: Link2,
    ...(reasonKey ? { disabled: true, disabledReasonKey: reasonKey } : {}),
  }
}

interface LinkProjectAvailability {
  /** The project already has an upstream; it may only have one at a time. */
  alreadyLinked: boolean
  /** The caller is project_lead or above on this project. */
  canLink: boolean
}

interface ImportLandingProps {
  onSelect: (screen: Screen, partnerId?: string) => void
  /** When false, the Door43 (DCS) option is hidden — its import needs a way to
   *  write the project settings cursor (patchDcsCursor), unavailable e.g. for
   *  unsynced local-only projects. */
  allowDcs: boolean
  /** AQU-1527: null when the host cannot offer linking at all. */
  linkProject: LinkProjectAvailability | null
  /**
   * AQU-1365: true when the dialog has an "A translation" path. Paired
   * translation only ever fills an existing file's translation, so it is
   * offered there instead of among the source importers.
   */
  translationOnlyElsewhere?: boolean
  /** AQU-1937: open an extension's import contribution. */
  onPickExtensionImporter?: (pick: { toolId: string; importer: ToolImporter; toolName: string }) => void
  /** AQU-2772: close the dialog before navigating to the extension builder. */
  onBeforeBuildImporter?: () => void
}

function ImportLanding({ onSelect, allowDcs, linkProject, translationOnlyElsewhere = false, onPickExtensionImporter, onBeforeBuildImporter }: ImportLandingProps) {
  const t = useT()
  // AQU-1937: import contributions from Smart Extensions (only when the
  // project has them switched on: the provider lists no tools otherwise).
  const toolsCtx = useToolsMount()
  const extensionImporters = (toolsCtx?.tools ?? []).flatMap((tool) => (tool.manifest.importers ?? []).map((importer) => ({ tool, importer })))
  const canBuildImporter = Boolean(toolsCtx && toolsCtx.extensionsEnabled === true)
  // The specialized tier is a growing catalogue of domain-specific importers —
  // filterable so it stays scannable as entries accumulate.
  const [filter, setFilter] = useState("")
  const q = filter.trim().toLowerCase()
  // AQU-1527: "From another project" sits in the popular tier — it is a first
  // answer to "bring that material in here", not a specialized format.
  const popular = linkProject
    ? [...POPULAR_OPTIONS, linkProjectOption(linkProject)]
    : POPULAR_OPTIONS
  // Hide DCS when the host can't persist the release cursor.
  const specializedOptions = [...SPECIALIZED_OPTIONS, ...PARTNER_OPTIONS]
    .filter((o) => !(translationOnlyElsewhere && o.id === "paired"))
  const available = allowDcs
    ? specializedOptions
    : specializedOptions.filter((o) => o.id !== "dcs")
  const specialized = q
    ? available.filter((o) =>
        [t(o.titleKey), o.hintKey ? t(o.hintKey) : "", t(o.descriptionKey)].some((s) => s.toLowerCase().includes(q)),
      )
    : available
  return (
    <div className="space-y-5 py-1">
      <p className="text-sm text-muted-foreground">{t("importExport.landing.intro")}</p>
      <ImportSection label={t("importExport.landing.popularSection")}>
        {popular.map((o) => (
          <OptionCard key={o.titleKey} option={o} onSelect={onSelect} />
        ))}
      </ImportSection>
      {((extensionImporters.length > 0 && onPickExtensionImporter) || canBuildImporter) && (
        <ImportSection label={t("extensions.import.section")}>
          <ExtensionStripe className="space-y-2">
          {onPickExtensionImporter && extensionImporters.map(({ tool, importer }) => (
            <button
              key={`${tool.id}:${importer.id}`}
              type="button"
              className="flex w-full flex-col items-start gap-0.5 rounded-xl border px-3 py-2.5 text-start hover:bg-muted/40"
              onClick={() => onPickExtensionImporter({ toolId: tool.id, importer, toolName: tool.name })}
              data-testid="extension-importer"
            >
              <span className="flex items-center gap-1.5 text-sm font-medium">{importer.label}<ExtensionMarker /></span>
              <span className="text-xs text-muted-foreground">{importer.description ?? tool.name}</span>
            </button>
          ))}
          {canBuildImporter && toolsCtx && (
            <BuildExtensionTrigger
              projectId={toolsCtx.projectId}
              where="importer"
              onBeforeNavigate={onBeforeBuildImporter}
              testId="build-extension-importer"
              className="flex w-full flex-col items-start gap-0.5 rounded-xl border border-dashed px-3 py-2.5 text-start text-muted-foreground transition-colors hover:border-foreground/30 hover:bg-muted/40 hover:text-foreground"
            >
              <span className="flex items-center gap-1.5 text-sm font-medium">
                <Plus className="size-3.5" aria-hidden />
                {t("extensions.buildFrom.importer")}
              </span>
              <span className="text-xs text-muted-foreground">{t("extensions.buildFrom.importerHint")}</span>
            </BuildExtensionTrigger>
          )}
          </ExtensionStripe>
        </ImportSection>
      )}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <h3 className="px-0.5 text-xs font-medium text-muted-foreground/70">{t("importExport.landing.specializedSection")}</h3>
          <InputGroup className="h-7 w-44">
            <InputGroupAddon>
              <Search className="text-muted-foreground/60" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t("importExport.landing.filterPlaceholder")}
              aria-label={t("importExport.landing.filterAriaLabel")}
              className="text-xs placeholder:text-muted-foreground/60"
            />
          </InputGroup>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {specialized.map((o) => (
            <OptionCard key={o.titleKey} option={o} onSelect={onSelect} />
          ))}
          {specialized.length === 0 && (
            <p className="col-span-full px-0.5 py-2 text-xs text-muted-foreground">
              {t("importExport.landing.noMatches", { filter })}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}

interface UploadPanelProps {
  projectId: string
  username: string
  sourceLanguage: string
  targetLanguage: string
  targetLang?: string
  identityToken?: string
  getToken: (fileId: string) => Promise<string | null>
  /** AQU-277: third argument carries skipped books for partial Paratext imports. */
  onImported: (refs: FileReference[], inferredLanguages?: { sourceLanguage?: string; targetLanguage?: string }, skipped?: { book: string; reason: string }[]) => void | Promise<void>
  ttsSettings?: ProjectTtsSettings
  onCastUpdated?: (settings: Partial<ProjectTtsSettings>) => void | Promise<void>
  /**
   * AQU-287: files already in the project. Passed to detectCollisions before
   * any import starts; on collision, onCollision is called instead of proceeding.
   */
  existingFiles?: { id?: string; name: string; bookCode?: string; coreMediaUrl?: string | null }[]
  /** AQU-287: called when collisions are detected; parent shows the collision screen. */
  onCollision?: (collisions: CollisionResult[], proceed: (resolution: CollisionResolution) => void | Promise<void>) => void
  /**
   * AQU-310: called after client-side parsing completes, before any upload.
   * Parent shows a preview screen; commit() triggers the actual bulk upload.
   * AQU-2197: `filmUrls` names the linked film of the existing file a result
   * updates (by result name), for the preview's frame check.
   */
  onPreview?: (
    results: ImportResult[],
    commit: (options?: PreviewConfirmOptions) => Promise<void>,
    filmUrls?: ReadonlyMap<string, string>,
  ) => void
  /**
   * AQU-430: callbacks for the parent to receive upload progress while the
   * preview screen is shown (UploadPanel is unmounted during preview). The
   * parent forwards these to PreviewPanel so an in-flight indicator is visible.
   */
  onCommitPhase?: (phase: string) => void
  onCommitProgress?: (progress: ImportUploadProgress | null) => void
  /** AQU-430 (fix): surface a commit failure to the parent so the unmounted
   *  UploadPanel's local error is still shown on the preview screen. */
  onCommitError?: (message: string | null) => void
  /** Spreadsheet-shaped files need explicit column mapping before preview.
   * Keep this handoff inside the unified Upload files entry point so users do
   * not have to know which specialized importer to choose.
   * AQU-2120: the handoff carries the re-import target the collision screen
   * resolved for this file, so "Update existing" updates instead of quietly
   * creating a second file with the same name. */
  onSpreadsheetFile: (file: File, reimportTarget?: ReimportTarget) => void
  /** AQU-525: a lone JSON file goes through the key picker, so the user says
   * which keys hold translatable text before any cell is created.
   * AQU-2120: carries the re-import target, as `onSpreadsheetFile` does. */
  onJsonFile: (file: File, reimportTarget?: ReimportTarget) => void
  /** AQU-634: per-project USFM front-matter opt-out (forwarded to parseFile /
   *  the Paratext preview). */
  excludeFrontMatter?: boolean
  /** AQU-1720: per-project import cell unit, forwarded into prepareImportFile
   *  so a dubbing project's paragraphs arrive as whole cells. */
  cellUnit?: CellUnit
  /** Sidebar re-import: one file, no collision panel, commit carries the choice. */
  reimportTarget?: { fileId: string; name: string; importProfile?: string; corpusMarker?: string } | null
  /** AQU-823: "gdrive" swaps the dropzone for the Google Drive picker while
   *  reusing this panel's preview/collision/commit machinery unchanged. */
  variant?: "upload" | "gdrive"
  /**
   * AQU-1365: after parsing and before the preview, the parent checks the
   * text uploads for a translation of a file already here. Resolves true when
   * it took over (it shows its question and later calls `resume`), false to
   * carry on to the preview as before.
   */
  onTranslationCheck?: (
    uploads: UploadForTranslationCheck[],
    resume: (choice: TranslationCheckResume) => Promise<void>,
    /** Every file in the batch, flagged or not, media included. */
    fileCount: number,
  ) => Promise<boolean>
  /** IDML re-import that keeps translations places them into the new style runs. */
  alignReimportedIdml?: IdmlReimportAlignHost
  /** AQU-2682: see ImportDialogProps.mediaDisabledReason. */
  mediaDisabledReason?: string | null
  /** COMEANDSEE slice 2: see ImportDialogProps.onDubEpisodeImport. */
  onDubEpisode?: (episode: DubEpisodeImport) => void
}

/** AQU-1365: one parsed text upload, as the translation check sees it. */
export interface UploadForTranslationCheck extends TranslationCheckUpload {
  file: File
  /** True when the person already answered about it on the collision screen. */
  resolved: boolean
  /** Each parsed result's books and the keys `emitParsedFile` looks it up by
   *  in `reimportFileIds`, so "A new version of Jonah's source text"
   *  re-imports in place. */
  results: { books: string[]; reimportKeys: string[] }[]
}

/** AQU-1365: how the import continues after the translation check. */
export interface TranslationCheckResume {
  /** Uploads to leave out of this import. */
  leaveOut?: ReadonlySet<File>
  /** Extra in-place re-imports ("A new version of Jonah's source text"):
   *  book code → file id. */
  reimportFileIds?: ReadonlyMap<string, string>
}

/** AQU-1365: the bytes a header can name its language in (USFM `\id`/`\rem`,
 *  the WebVTT header). Read separately from the parse, which keeps no text. */
const TRANSLATION_HEADER_BYTES = 8192

async function uploadsForTranslationCheck(
  files: readonly File[],
  preparedByFile: ReadonlyMap<File, PreparedImportFile>,
  answered: { names: ReadonlySet<string>; reimportFileIds?: ReadonlyMap<string, string> },
): Promise<UploadForTranslationCheck[]> {
  const uploads: UploadForTranslationCheck[] = []
  for (const file of files) {
    const prepared = preparedByFile.get(file)
    if (!prepared) continue
    // The real USFM parse carries no `bookCode`, so the books come off the
    // parsed lines (AQU-1365 review).
    const results = prepared.results.map((result) => ({
      books: parsedResultBooks(prepared.fileType, result),
      reimportKeys: reimportKeysFor(result),
    }))
    const bookIds = [...new Set(results.flatMap((result) => result.books))]
    let header = EMPTY_UPLOAD_HEADER
    if (hasLanguageHeader(file.name)) {
      try {
        const head = await file.slice(0, TRANSLATION_HEADER_BYTES).arrayBuffer()
        header = uploadHeaderText(file.name, decodeImportText(head, file.name))
      } catch {
        // Unreadable here means it parsed some other way: no header to check.
      }
    }
    // The keys the collision screen's choices and the re-import are keyed by
    // (see `emitParsedFile`): lowercased names, uppercased book codes.
    const importKeys = [...new Set([
      file.name.trim().toLowerCase(),
      ...results.flatMap((result) => result.reimportKeys),
      ...bookIds,
    ])]
    const resolved = answered.names.has(file.name.trim().toLowerCase())
      || importKeys.some((key) => answered.reimportFileIds?.has(key))
    uploads.push({ fileKey: file.name, fileName: file.name, bookIds, header, importKeys, file, resolved, results })
  }
  return uploads
}

/** Sorted, deduped extension list ("mp3,usfm") for import telemetry breakdowns. */
function fileExts(list: File[]): string {
  return [...new Set(list.map((f) => f.name.split(".").pop()?.toLowerCase() ?? ""))].sort().join(",")
}

// Outside React render (called from a progress callback passed into a plain
// lib helper), so this uses the standalone t() rather than useT() — see
// src/lib/i18n/standalone.ts.
/**
 * AQU-525: is this file small enough to read whole on the main thread? The
 * JSON key picker parses the document before anything is imported, so an
 * oversized file must not be read here at all — the ordinary import pipeline
 * rejects it against the same ceiling, with the usual message.
 */
function withinUploadCeiling(file: File): boolean {
  try {
    assertSourceUploadByteLength(file.size)
    return true
  } catch {
    return false
  }
}

function idmlParsePhase(
  fileName: string,
  progress: { phase: string; completed: number; total: number },
): string {
  const actionKey = progress.phase === "inspect"
    ? "importExport.upload.idmlChecking"
    : progress.phase === "unpack"
      ? "importExport.upload.idmlOpening"
      : "importExport.upload.idmlReading"
  const count = progress.total > 1
    ? tStandalone("importExport.upload.idmlCountSuffix", {
        completed: Math.min(progress.completed, progress.total),
        total: progress.total,
      })
    : ""
  return tStandalone("importExport.upload.idmlPhase", {
    action: tStandalone(actionKey),
    fileName,
    count,
  })
}

function UploadPanel({ projectId, username, sourceLanguage, targetLanguage, targetLang, identityToken, getToken, onImported, ttsSettings, onCastUpdated, existingFiles, onCollision, onPreview, onCommitPhase, onCommitProgress, onCommitError, onSpreadsheetFile, onJsonFile, excludeFrontMatter, cellUnit, variant = "upload", onTranslationCheck, alignReimportedIdml, reimportTarget: reimportTargetProp = null, mediaDisabledReason = null, onDubEpisode }: UploadPanelProps) {
  const analytics = useAccountAnalytics()
  const t = useT()
  // A recording or film can't replace a document's contents. Re-import says so
  // and offers to bring it in as a new file instead, through the ordinary
  // import (it used to skip every step and make that new file silently).
  const [mediaOnReimport, setMediaOnReimport] = useState<File | null>(null)
  const [importAsNew, setImportAsNew] = useState<File | null>(null)
  const [importedAsNew, setImportedAsNew] = useState(false)
  const reimportTarget = importedAsNew ? null : reimportTargetProp
  const [importing, setImporting] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [phase, setPhase] = useState<string>("")
  const [progress, setProgress] = useState<ImportUploadProgress | null>(null)
  const parseAbortRef = useRef<AbortController | null>(null)
  const [mediaReview, setMediaReview] = useState<{
    id: string
    mediaName: string
    /** The recording or film itself, for the frame check's rate. */
    media: File
    durationMs?: number
    sources: MediaTextSourceOption[]
  } | null>(null)
  const mediaReviewResolver = useRef<((source: MediaTextSource | undefined | null) => void) | null>(null)
  // AQU-2426: the last step for recordings with no subtitle file — whole, or
  // transcribed — asked once for all of them. null resolves = Cancel.
  const prepareTranscribeChoice = useContext(TranscribeChoiceContext)
  const [recordingChoice, setRecordingChoice] = useState<{
    id: string
    files: RecordingChoiceFile[]
    info: TranscribeChoiceInfo
  } | null>(null)
  const recordingChoiceResolver = useRef<((mode: "whole" | "transcribe" | null) => void) | null>(null)
  const askRecordingModes = useCallback(async (bare: readonly File[]): Promise<Map<File, "whole" | "transcribe"> | null> => {
    if (bare.length === 0) return new Map()
    // AQU-2426 (review, Nov 9): a browser recording has no length in its
    // header; it is measured by decoding, as the import itself does, so the
    // cost shown is for its real length.
    const durations = await Promise.all(bare.map((file) =>
      probeMediaDurationMs(file).catch(() => measureByDecodingMs(file)).catch(() => undefined)))
    const info = prepareTranscribeChoice
      ? await prepareTranscribeChoice(durations).catch(() => localTranscribeChoice(username, durations))
      : localTranscribeChoice(username, durations)
    const mode = await new Promise<"whole" | "transcribe" | null>((resolve) => {
      recordingChoiceResolver.current = resolve
      setRecordingChoice({
        id: uuidv7(),
        files: bare.map((file, i) => ({
          name: file.name,
          sizeBytes: file.size,
          durationMs: durations[i],
          isVideo: detectFileType(file.name) === "video",
          captionsNotRead: embeddedCaptionsUnread(file),
        })),
        info,
      })
    })
    if (mode === null) return null
    return new Map(bare.map((file) => [file, mode] as const))
  }, [prepareTranscribeChoice, username])
  // AQU-823: per-file Drive provenance (normalized name → origin), set by the
  // gdrive variant just before handleFiles and stamped into importManifest.
  const originsRef = useRef<Map<string, Record<string, unknown>> | null>(null)
  const finalizationCheckpointRef = useRef<{
    files: File[]
    refs: FileReference[]
    skipped?: { book: string; reason: string }[]
  } | null>(null)
  useEffect(() => () => {
    parseAbortRef.current?.abort()
    mediaReviewResolver.current?.(null)
    mediaReviewResolver.current = null
    recordingChoiceResolver.current?.(null)
    recordingChoiceResolver.current = null
  }, [])
  // COMEANDSEE slice 2 (board 78): a drop read as one dubbing episode, shown
  // as its own preview instead of today's file-by-file one.
  const [dubEpisode, setDubEpisode] = useState<(DubEpisodeDrop & { id: string }) | null>(null)
  const dubEpisodesOn = Boolean(onDubEpisode)
  // Set when a dropped/selected set is a Paratext project — we pause to ask
  // whether it's a source text or a translation-in-progress (target) before
  // importing.
  const [paratextChoice, setParatextChoice] = useState<{ entries: ProjectEntry[]; bookCount: number } | null>(null)

  const handleFiles = useCallback(
    async (files: FileList | File[]) => {
      setError(null)
      const list = Array.from(files)
      if (reimportTarget && list.length !== 1) {
        setError(t("importExport.reimport.oneFile"))
        return
      }
      // Work Review question 122: a recording over the media limit is refused
      // the moment it is picked, before the whole-or-transcribe step and
      // before anything is read, measured or uploaded (media-limit.ts).
      const tooLarge = mediaOverLimitMessage(list.filter(isMediaUpload))
      if (tooLarge) {
        setError(tooLarge)
        return
      }
      setMediaOnReimport(null)
      if (reimportTarget && isMediaUpload(list[0])) {
        setMediaOnReimport(list[0])
        return
      }
      // A Paratext project (zipped, or a folder/multi-select containing
      // Settings.xml) is imported as one unit — but first ask source vs target.
      // A selection the guards refuse says why; it used to fail silently on a
      // drop (AQU-2344).
      let entries: Awaited<ReturnType<typeof filesToProjectEntries>>
      try {
        entries = await filesToProjectEntries(list)
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : t("importExport.upload.parseFailed"))
        return
      }
      const detected = detectParatextProject(entries)
      if (detected) {
        if (reimportTarget) {
          setError(t("importExport.reimport.oneDocument"))
          return
        }
        setParatextChoice({ entries, bookCount: detected.sfmEntries.length })
        return
      }

      // COMEANDSEE slice 2 (board 78): a subtitle file and a VTT with a speaker
      // on every cue (plus, optionally, a character sheet and the film) are one
      // dubbing episode. Read locally, once; anything else carries on below.
      if (!reimportTarget && dubEpisodesOn && !(mediaDisabledReason && list.some(isMediaUpload))) {
        setImporting(true)
        const drop = await readDubEpisodeDrop(list, {
          prepare: (file) => prepareImportFile(file, {
            projectId, identityToken, sourceLanguage, targetLanguage, excludeFrontMatter, cellUnit,
          }),
          measureMs: (file) => probeMediaDurationMs(file),
          onReading: (file) => setPhase(t("importExport.upload.readingFile", { fileName: file.name })),
        }).finally(() => {
          setImporting(false)
          setPhase("")
        })
        if (drop) {
          setDubEpisode({ ...drop, id: uuidv7() })
          return
        }
      }

      // AQU-287: single-file collision check before parsing/uploading.
      // A sidebar re-import already named its file, so a different upload name
      // still updates that file and this panel is skipped.
      if (!reimportTarget && existingFiles && existingFiles.length > 0 && onCollision) {
        const incoming = list.map((f) => ({ name: f.name }))
        const collisions = detectCollisions(incoming, existingFiles)
        if (collisions.length > 0) {
          // Pause and ask the user; once resolved, re-run with a skipKeys set.
          onCollision(collisions, async (resolution) => {
            // Filter out skipped files and proceed with the rest.
            const filtered = list.filter((f) => !resolution.skipKeys.has(f.name.trim().toLowerCase()))
            if (filtered.length === 0) return
            // AQU-1365: whatever was chosen for a colliding file (update or
            // duplicate) was the person's answer; the translation check
            // doesn't ask about it again.
            await doImportFiles(
              filtered,
              resolution.reimportFileIds,
              new Set(collisions.map((collision) => collision.name.trim().toLowerCase())),
            )
          })
          return
        }
      }

      await doImportFiles(list)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId, username, sourceLanguage, targetLanguage, targetLang, identityToken, getToken, onImported, ttsSettings, onCastUpdated, existingFiles, onCollision, t, reimportTarget, dubEpisodesOn, mediaDisabledReason, excludeFrontMatter, cellUnit]
  )
  // Runs after the render that cleared the re-import target, so this is the
  // ordinary import: no target file, every usual step.
  useEffect(() => {
    if (!importAsNew || reimportTarget) return
    const file = importAsNew
    setImportAsNew(null)
    void handleFiles([file])
  }, [importAsNew, reimportTarget, handleFiles])

  /** Inner helper: import a resolved list of files (after collision resolution).
   *
   * AQU-310: when `onPreview` is provided, this splits into two phases:
   *   1. Parse phase — reads all files locally, shows a preview
   *   2. Commit phase — uploads after user confirms
   * Media with companion or embedded captions shows an editable cue preview.
   */
  const doImportFiles = useCallback(
    async (list: File[], reimportFileIds?: ReadonlyMap<string, string>, answeredNames?: ReadonlySet<string>) => {
      const spreadsheets = list.filter((file) => /\.(?:csv|tsv|xlsx)$/i.test(file.name))
      if (reimportTarget && spreadsheets.length > 0) {
        setError(t("importExport.reimport.oneDocument"))
        return
      }
      if (spreadsheets.length > 0) {
        if (list.length !== 1) {
          setError(t("importExport.upload.oneSpreadsheetAtATime"))
          return
        }
        onSpreadsheetFile(
          spreadsheets[0],
          reimportTargetFor(spreadsheets[0].name, reimportFileIds, existingFiles),
        )
        return
      }

      // AQU-525: a lone JSON file goes to the key picker, which asks which keys
      // hold translatable text and keeps the original document as the source
      // side-car for a keyed export. A multi-file drop keeps the previous
      // behavior (every string leaf of every file) so bulk imports still work,
      // and an unparseable .json still falls through to the normal pipeline,
      // which reports the parse error (or classifies the file).
      if (!reimportTarget && list.length === 1 && detectFileType(list[0].name) === "json" && withinUploadCeiling(list[0])) {
        const candidate = list[0]
        const parseable = await candidate.arrayBuffer().then((bytes) => {
          try {
            JSON.parse(decodeImportText(bytes, candidate.name))
            return true
          } catch {
            return false
          }
        })
        if (parseable) {
          onJsonFile(candidate, reimportTargetFor(candidate.name, reimportFileIds, existingFiles))
          return
        }
      }

      // ── Phase 1: parse ────────────────────────────────────────────────────
      // Separate text files (previewable) from media files (upload directly).
      const textFiles: File[] = []
      const mediaFiles: File[] = []
      for (const file of list) {
        const ft = detectFileType(file.name)
        if (ft && isMediaFileType(ft)) {
          mediaFiles.push(file)
        } else {
          textFiles.push(file)
        }
      }
      // AQU-2682: an audio or video file becomes the file's source audio,
      // which the server refuses from this caller; say why before anything
      // is read, staged or uploaded.
      if (mediaFiles.length > 0 && mediaDisabledReason) {
        setError(mediaDisabledReason)
        return
      }

      setImporting(true)
      setProgress(null)
      setError(null)

      // Parse text files client-side for the preview.
      const preparedByFile = new Map<File, PreparedImportFile>()
      if (onPreview && (textFiles.length > 0 || mediaFiles.some(file => /\.(mp4|m4a)$/i.test(file.name)))) {
        parseAbortRef.current?.abort()
        const parseController = new AbortController()
        parseAbortRef.current = parseController
        try {
          for (const file of textFiles) {
            const knownType = detectFileType(file.name)
            setPhase(
              knownType
                ? t("importExport.upload.readingFile", { fileName: file.name })
                : t("importExport.upload.analyzingFile", { fileName: file.name }),
            )
            const prepared = await prepareImportFile(file, {
              projectId,
              identityToken,
              sourceLanguage,
              targetLanguage,
              signal: parseController.signal,
              onIdmlProgress: (progress) => {
                setPhase(idmlParsePhase(file.name, progress))
              },
              excludeFrontMatter,
              cellUnit,
            })
            preparedByFile.set(file, prepared)
          }
        } catch (err) {
          if (parseController.signal.aborted) return
          analytics.captureException(err, { import_stage: "parse", project_id: projectId, file_exts: fileExts(list) })
          analytics.capture(IMPORT_FAILED, {
            import_stage: "parse",
            project_id: projectId,
            file_exts: fileExts(list),
            error_message: err instanceof Error ? err.message : String(err),
          })
          setError(err instanceof Error ? err.message : t("importExport.upload.parseFailed"))
          setImporting(false)
          setPhase("")
          return
        }
        setImporting(false)
        setPhase("")

        let reviewed: Awaited<ReturnType<typeof reviewMediaCompanions>>
        try {
        reviewed = await reviewMediaCompanions(list, async file => {
          const prepared = preparedByFile.get(file)
          const format = detectFileType(file.name)
          if (!prepared || (format !== "vtt" && format !== "srt" && format !== "sbv")) {
            throw new Error(t("importExport.upload.parseFailed"))
          }
          return {
            cues: prepared.results.flatMap(result => result.strings),
            artifact: { name: file.name, format,
              bytes: prepared.results[0]?.rawBytes ?? await file.arrayBuffer() },
          }
        }, async (media, sources) => {
          const durationMs = await probeMediaDurationMs(media).catch(() => undefined)
          if (parseController.signal.aborted) return null
          return new Promise(resolve => {
            mediaReviewResolver.current = resolve
            setMediaReview({ id: uuidv7(), mediaName: media.name, media, sources, durationMs })
          })
        }, async media => {
          if (!mayCarryEmbeddedCaptions(media.name)) return []
          parseController.signal.throwIfAborted()
          // Finding its captions reads the whole file into memory, so only a
          // file within the source ceiling is read for them. A larger one (a
          // whole episode) imports without its embedded captions instead of
          // being refused with the text-file limit (AQU-2344). Review, Nov 9:
          // the last step says it was not checked (`captionsNotRead` below).
          if (embeddedCaptionsUnread(media)) return []
          const bytes = await media.arrayBuffer()
          parseController.signal.throwIfAborted()
          return prepareEmbeddedSubtitleSources(bytes).map((source, index) => ({
            ...source, label: t(source.language
              ? "importExport.mediaPreview.embeddedLanguage" : "importExport.mediaPreview.embedded", {
              number: index + 1, language: source.language ?? "",
            }),
          }))
        })
        } catch (failure) {
          if (!parseController.signal.aborted) {
            setError(failure instanceof Error ? failure.message : t("importExport.upload.parseFailed"))
            setImporting(false)
          }
          return
        } finally {
          if (parseAbortRef.current === parseController) parseAbortRef.current = null
        }
        if (reviewed === null) return
        // AQU-2426: recordings with no wording chosen get the last step.
        const reviewedSources = reviewed.sources
        const recordingModes = await askRecordingModes(
          mediaFiles.filter((file) => !reviewedSources.has(file) && reviewed.files.includes(file)),
        )
        if (recordingModes === null) {
          setImporting(false)
          setPhase("")
          return
        }
        const toPreview = async (files: File[], fileIds: ReadonlyMap<string, string> | undefined) => {
          const remainingResults = files.flatMap(file => preparedByFile.get(file)?.results ?? [])
          if (reimportTarget && (remainingResults.length !== 1 || mediaFiles.length > 0)) {
            setError(t("importExport.reimport.oneDocument"))
            setImporting(false)
            return
          }
          if (remainingResults.length === 0 && mediaFiles.length > 0) {
            await doCommit(files, preparedByFile, fileIds, reviewed.sources, undefined, recordingModes)
            return
          }

          // AQU-2197: an update of a file with a linked film reads that film's
          // frame rate for the frame check.
          // A file ⋯ Re-import names its file up front, with no collision
          // answer to read it from.
          const filmUrls = new Map(remainingResults.flatMap((result) => {
            const id = reimportTarget?.fileId
              ?? reimportKeysFor(result).map((key) => fileIds?.get(key)).find(Boolean)
            const url = id ? existingFiles?.find((file) => file.id === id)?.coreMediaUrl : null
            return url ? [[result.name, url] as const] : []
          }))

          // Hand off to parent to show the preview screen.
          // The commit closure does the actual upload.
          onPreview(remainingResults, async (options) => {
            // AQU-2197: re-time the subtitle files whose cue times the person
            // chose to read as frame numbers, at the rate they picked.
            if (options?.frameRates && options.frameRates.size > 0) {
              for (const [file, prepared] of preparedByFile) {
                preparedByFile.set(file, {
                  ...prepared,
                  results: prepared.results.map((result) => {
                    const rate = result.framesAsHundredths ? options.frameRates!.get(result.name) : undefined
                    return rate ? { ...result, strings: convertFramesAsHundredths(result.strings, rate) } : result
                  }),
                })
              }
            }
            if (options?.skipMemberPaths && options.skipMemberPaths.size > 0) {
              for (const [file, prepared] of preparedByFile) {
                preparedByFile.set(file, {
                  ...prepared,
                  results: prepared.results.map((result) => ({
                    ...result,
                    strings: result.epubMembers
                      ? filterEpubStrings(result.strings, options.skipMemberPaths!)
                      : result.strings,
                  })),
                })
              }
            }
            await doCommit(files, preparedByFile, fileIds, reviewed.sources, options?.reimportChoice, recordingModes)
          }, filmUrls)
        }

        // AQU-1365: before any cell exists, ask about an upload that looks
        // like a translation of a file already here (its book is here, or it
        // says it's in the target language). The parent shows the question
        // and resumes with the person's answer.
        if (onTranslationCheck && !reimportTarget) {
          const textUploads = reviewed.files.filter(file => !mediaFiles.includes(file))
          const uploads = await uploadsForTranslationCheck(textUploads, preparedByFile, {
            names: answeredNames ?? new Set(),
            reimportFileIds,
          })
          const tookOver = uploads.length > 0 && await onTranslationCheck(uploads, async ({ leaveOut, reimportFileIds: extra }) => {
            const files = leaveOut?.size ? reviewed.files.filter(file => !leaveOut.has(file)) : reviewed.files
            const fileIds = extra?.size ? new Map([...(reimportFileIds ?? []), ...extra]) : reimportFileIds
            await toPreview(files, fileIds)
          }, reviewed.files.length)
          if (tookOver) return
        }
        await toPreview(reviewed.files, reimportFileIds)
        return
      }

      // No preview (media-only batch, or no onPreview callback) — commit after
      // the last step (AQU-2426): whole, or transcribed.
      const recordingModes = await askRecordingModes(mediaFiles)
      if (recordingModes === null) {
        setImporting(false)
        setPhase("")
        return
      }
      await doCommit(list, undefined, reimportFileIds, undefined, undefined, recordingModes)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId, username, sourceLanguage, targetLanguage, identityToken, getToken, onImported, ttsSettings, onCastUpdated, existingFiles, onPreview, onSpreadsheetFile, onJsonFile, onTranslationCheck, t, reimportTarget, analytics, askRecordingModes, mediaDisabledReason]
  )

  /** Upload all files (called after preview confirmation, or directly for media). */
  const doCommit = useCallback(
    async (
      list: File[],
      preparedByFile?: ReadonlyMap<File, PreparedImportFile>,
      reimportFileIds?: ReadonlyMap<string, string>,
      mediaSources?: ReadonlyMap<File, MediaTextSource>,
      reimportChoice?: "update" | "updated-copy" | "blank",
      mediaModes?: ReadonlyMap<File, "whole" | "transcribe">,
    ) => {
      setImporting(true)
      setProgress(null)
      setPhase("")
      onCommitProgress?.(null)
      onCommitError?.(null)
      const checkpoint = finalizationCheckpointRef.current
      if (checkpoint?.files === list) {
        const finishPhase = t("importExport.upload.finishingUp")
        setPhase(finishPhase)
        onCommitPhase?.(finishPhase)
        try {
          await onImported(checkpoint.refs, undefined, checkpoint.skipped)
          finalizationCheckpointRef.current = null
        } catch (err) {
          const message = err instanceof Error ? err.message : t("importExport.upload.finalizationFailed")
          setError(message)
          onCommitError?.(message)
        } finally {
          setImporting(false)
          setProgress(null)
          onCommitProgress?.(null)
          setPhase("")
          onCommitPhase?.("")
        }
        return
      }
      const allRefs: FileReference[] = []
      const allSkipped: { book: string; reason: string }[] = []
      // Accumulate speaker pairs across all subtitle files in this batch.
      const allSpeakerPairs: SpeakerAssignment[] = []
      // AQU-520: byte totals so the progress UI can show "X / Y MB", not just a
      // cell count/percentage that "feels stalled" on large partner imports.
      // Totals come from the real File.size; within a file we scale by the cell
      // fraction. `bytesTotal === 0` (media with no size, etc.) hides the readout.
      const bytesTotal = list.reduce((sum, f) => sum + (f.size || 0), 0)
      let bytesBefore = 0
      let currentFileIndex = 0
      let castAttempted = false
      let handoffAttempted = false
      const persistCastAdditions = async () => {
        castAttempted = true
        if (onCastUpdated && allSpeakerPairs.some((p) => p.speaker)) {
          // AQU-2125: a line the import named is cast by its character.
          const cast = buildSpeakerCastWrite(allSpeakerPairs, ttsSettings, uuidv7)
          await onCastUpdated({ voices: cast.voices, castAssignments: cast.castAssignments })
        }
      }
      try {
        for (; currentFileIndex < list.length; currentFileIndex++) {
          const file = list[currentFileIndex]
          const filePhase = t("importExport.upload.uploadingFile", { fileName: file.name })
          setPhase(filePhase)
          // AQU-430: surface phase to parent so PreviewPanel can show progress.
          onCommitPhase?.(filePhase)
          setProgress(null)
          onCommitProgress?.(null)
          // importFile returns speakerPairs from the SAME buildBulkCellsWithSpeakers
          // call that minted the uploaded cells — cellIds are guaranteed to match.
          const { refs, speakerPairs, skipped } = await importFile(file, {
            projectId,
            author: username,
            sourceLanguage,
            targetLanguage,
            targetLang,
            identityToken,
            reimportFileIds,
            ...(reimportTarget && reimportChoice ? {
              sidebarReimport: {
                mode: reimportChoice,
                targetFileId: reimportTarget.fileId,
                existingNames: (existingFiles ?? []).map((entry) => entry.name),
                suffix: t(reimportChoice === "blank"
                  ? "importExport.reimport.nameBlank"
                  : "importExport.reimport.nameUpdated"),
              },
            } : {}),
            mediaTextSource: mediaSources?.get(file),
            ...(mediaModes?.get(file) ? { mediaMode: mediaModes.get(file) } : {}),
            origins: originsRef.current ?? undefined,
            getToken,
            alignReimportedIdml,
            onPhase: (phase) => {
              setPhase(phase)
              onCommitPhase?.(phase)
            },
            onAlignProgress: (count, total) => {
              const frac = total > 0 ? Math.min(count / total, 1) : 0
              const next: ImportUploadProgress = {
                count,
                total,
                bytesReceived: bytesBefore + Math.round(frac * (file.size || 0)),
                bytesTotal,
              }
              setProgress(next)
              onCommitProgress?.(next)
            },
            onCellEnqueued: (count, total) => {
              const p = t("importExport.upload.uploadingFile", { fileName: file.name })
              setPhase(p)
              onCommitPhase?.(p)
              const frac = total > 0 ? Math.min(count / total, 1) : 0
              const bytesReceived = bytesBefore + Math.round(frac * (file.size || 0))
              const next: ImportUploadProgress = { count, total, bytesReceived, bytesTotal }
              setProgress(next)
              onCommitProgress?.(next)
            },
          }, preparedByFile?.get(file))
          bytesBefore += file.size || 0
          allRefs.push(...refs)
          allSpeakerPairs.push(...speakerPairs)
          if (skipped) allSkipped.push(...skipped)
        }
        // Apply cast additions if any subtitle speakers were found.
        await persistCastAdditions()
        const finishPhase = t("importExport.upload.finishingUp")
        setPhase(finishPhase)
        onCommitPhase?.(finishPhase)
        handoffAttempted = true
        const skipped = allSkipped.length ? allSkipped : undefined
        finalizationCheckpointRef.current = { files: list, refs: allRefs, skipped }
        await onImported(allRefs, undefined, skipped)
        finalizationCheckpointRef.current = null
      } catch (err) {
        const message = err instanceof Error ? err.message : t("importExport.errors.importFailed")
        analytics.captureException(err, { import_stage: "upload", project_id: projectId, file_exts: fileExts(list) })
        analytics.capture(IMPORT_FAILED, {
          import_stage: "upload",
          project_id: projectId,
          file_exts: fileExts(list),
          error_message: message,
        })
        if (allRefs.length > 0 && !handoffAttempted) {
          const failedAndUnattempted = [
            ...allSkipped,
            ...list.slice(currentFileIndex).map((file, index) => ({
              book: file.name,
              reason: index === 0 ? message : t("importExport.upload.notAttempted"),
            })),
          ]
          // Speakers from files that did succeed must not disappear merely
          // because a later file failed. Report a cast write failure separately
          // from file failures instead of retrying the file publication.
          if (!castAttempted) {
            try {
              await persistCastAdditions()
            } catch (castError) {
              failedAndUnattempted.push({
                book: t("importExport.upload.castAssignmentsLabel"),
                reason: castError instanceof Error ? castError.message : String(castError),
              })
            }
          }
          if (failedAndUnattempted.length === 0) {
            failedAndUnattempted.push({ book: t("importExport.upload.importFinalizationLabel"), reason: message })
          }
          handoffAttempted = true
          finalizationCheckpointRef.current = {
            files: list,
            refs: allRefs,
            skipped: failedAndUnattempted,
          }
          try {
            await onImported(allRefs, undefined, failedAndUnattempted)
            finalizationCheckpointRef.current = null
          } catch (handoffError) {
            const handoffMessage = handoffError instanceof Error ? handoffError.message : t("importExport.upload.finalizationFailed")
            setError(handoffMessage)
            onCommitError?.(handoffMessage)
          }
        } else {
          setError(message)
          // AQU-430 (fix): also surface to the parent — during the preview screen
          // this UploadPanel is unmounted, so its local error would never show.
          onCommitError?.(message)
        }
      } finally {
        // AQU-823: one-shot Drive provenance — a later plain upload must not
        // inherit origins from a previous Google Drive batch.
        originsRef.current = null
        setImporting(false)
        setProgress(null)
        onCommitProgress?.(null)
        setPhase("")
        onCommitPhase?.("")
      }
    },
    [projectId, username, sourceLanguage, targetLanguage, targetLang, identityToken, getToken, onImported, ttsSettings, onCastUpdated, onCommitPhase, onCommitProgress, onCommitError, alignReimportedIdml, t, reimportTarget, existingFiles, analytics]
  )

  function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragOver(false)
    if (e.dataTransfer.files.length > 0) {
      handleFiles(e.dataTransfer.files)
    }
  }

  function handleFileInput(e: React.ChangeEvent<HTMLInputElement>) {
    if (e.target.files && e.target.files.length > 0) {
      handleFiles(e.target.files)
    }
  }

  if (paratextChoice) {
    return (
      <ParatextChoice
        entries={paratextChoice.entries}
        bookCount={paratextChoice.bookCount}
        projectId={projectId}
        username={username}
        sourceLanguage={sourceLanguage}
        targetLanguage={targetLanguage}
        targetLang={targetLang}
        getToken={getToken}
        onImported={onImported}
        onCancel={() => setParatextChoice(null)}
        existingFiles={existingFiles}
        onCollision={onCollision}
        excludeFrontMatter={excludeFrontMatter}
      />
    )
  }

  // AQU-823: Google Drive variant — same panel state machine (importing,
  // progress, error, Paratext choice above), different file source.
  if (mediaReview) {
    const finishReview = (source: MediaTextSource | undefined | null) => {
      const resolve = mediaReviewResolver.current
      mediaReviewResolver.current = null
      setMediaReview(null)
      resolve?.(source)
    }
    // AQU-2426: with a subtitle file there is no question; "Transcribe audio"
    // is gone from Text source (to transcribe instead, import the recording
    // on its own).
    return <MediaImportPreviewDialog key={mediaReview.id}
      mediaName={mediaReview.mediaName} sources={mediaReview.sources}
      durationMs={mediaReview.durationMs} allowAutomatic={false} frameCheck={{ filmFile: mediaReview.media }}
      onConfirm={source => finishReview(source)} onCancel={() => finishReview(null)} />
  }
  if (dubEpisode && onDubEpisode) {
    return <DubEpisodeImportPreview key={dubEpisode.id} inputs={dubEpisode.inputs} initialRoles={dubEpisode.roles}
      onCancel={() => setDubEpisode(null)}
      onImport={(plan, roles) => {
        setDubEpisode(null)
        // Today's subtitle import of that one file, with this panel's own
        // context (what doCommit passes), renamed by the preview.
        onDubEpisode(dubEpisodeImportFrom(dubEpisode, plan, roles, async (file, prepared, onProgress) => {
          const { refs } = await importFile(file, {
            projectId, author: username, sourceLanguage, targetLanguage, targetLang, identityToken, getToken,
            ...(onProgress ? { onCellEnqueued: onProgress } : {}),
          }, prepared)
          if (!refs[0]) throw new Error(t("importExport.errors.importFailed"))
          return refs[0]
        }))
      }} />
  }
  if (recordingChoice) {
    const finishChoice = (mode: "whole" | "transcribe" | null) => {
      const resolve = recordingChoiceResolver.current
      recordingChoiceResolver.current = null
      setRecordingChoice(null)
      resolve?.(mode)
    }
    return <RecordingImportChoiceDialog key={recordingChoice.id}
      files={recordingChoice.files} block={recordingChoice.info.block} cost={recordingChoice.info.cost}
      languageTag={recordingChoice.info.languageTag} credits={recordingChoice.info.credits}
      onWhole={() => finishChoice("whole")} onTranscribe={() => finishChoice("transcribe")}
      onCancel={() => finishChoice(null)} />
  }
  // A recording or film given to Re-import can't replace the file: say so, and
  // offer it as a new file. AQU-2461 (review, Nov 9): drawn by both ways in.
  // Only Upload files drew it, so the same pick through Google Drive said and
  // did nothing at all.
  const reimportMediaNotice = mediaOnReimport && reimportTargetProp && !importing ? (
    <div className="mt-3 flex max-w-sm flex-col items-center gap-2 text-center" data-testid="reimport-media-notice">
      <p className="text-sm">
        {t("importExport.reimport.mediaCannotReplace", { fileName: mediaOnReimport.name, name: reimportTargetProp.name })}
      </p>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setImportAsNew(mediaOnReimport)
          setMediaOnReimport(null)
          setImportedAsNew(true)
        }}
      >
        {t("importExport.reimport.importMediaAsNew")}
      </Button>
    </div>
  ) : null
  if (variant === "gdrive" && !importing) {
    return (
      <div className="flex flex-col items-center">
        <div className="w-full">
          <GoogleDrivePanel
            onFiles={async (files, origins) => {
              // Cleared in doCommit's finally — the preview flow commits later
              // from a closure, so clearing here would race the actual upload.
              originsRef.current = origins
              await handleFiles(files)
            }}
          />
          {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
        </div>
        {reimportMediaNotice}
      </div>
    )
  }

  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-lg border-2 border-dashed p-8 transition-colors",
        dragOver ? "border-primary bg-primary/5" : "border-muted"
      )}
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {importing ? (
        <div className="w-full max-w-sm text-center">
          <p className="text-sm font-medium">{phase || t("importExport.action.importing")}</p>
          {progress && progress.total > 0 ? (
            <>
              <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full bg-primary transition-all"
                  style={{ width: `${Math.round((progress.count / progress.total) * 100)}%` }}
                />
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">
                {t("importExport.upload.cellsProgress", {
                  count: progress.count.toLocaleString(),
                  total: progress.total.toLocaleString(),
                })}
                {progress.bytesTotal ? (
                  <>
                    {" · "}
                    <span data-testid="upload-bytes">
                      {formatBytesProgress(progress.bytesReceived, progress.bytesTotal)}
                    </span>
                  </>
                ) : null}
              </p>
            </>
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">{t("importExport.action.working")}</p>
          )}
        </div>
      ) : (
        <>
          <p className="mb-2 text-sm text-muted-foreground">
            {t("importExport.upload.dragDropHint")}
          </p>
          <div className="flex items-center gap-2">
            <Button variant="outline" nativeButton={false} render={<label />}>
              {t("importExport.upload.chooseFiles")}
              <input
                type="file"
                multiple={!reimportTarget}
                className="hidden"
                onChange={handleFileInput}
              />
            </Button>
            {!reimportTarget && (
            <Button variant="outline" nativeButton={false} render={<label />}>
              {t("importExport.upload.chooseFolder")}
              {/* Folder picker for an unzipped Paratext project. */}
              <input
                type="file"
                className="hidden"
                // @ts-expect-error — webkitdirectory is a non-standard but widely supported attr
                webkitdirectory=""
                directory=""
                onChange={handleFileInput}
              />
            </Button>
            )}
          </div>
          <div className="mt-3 space-y-1 text-xs text-muted-foreground">
            <p><span className="font-medium text-foreground/70">{t("importExport.upload.categoryScripture")}</span> — USFM, USX, SFM</p>
            <p><span className="font-medium text-foreground/70">{t("importExport.upload.categoryTranslation")}</span> — {t("importExport.upload.formatsTranslation")}</p>
            <p><span className="font-medium text-foreground/70">{t("importExport.upload.categoryDocuments")}</span> — {t("importExport.upload.formatsDocuments")}</p>
            <p><span className="font-medium text-foreground/70">{t("importExport.upload.categoryLocalization")}</span> — {t("importExport.upload.formatsLocalization")}</p>
            <p><span className="font-medium text-foreground/70">{t("importExport.upload.categorySubtitles")}</span> — {t("importExport.upload.formatsSubtitles")}</p>
            <p><span className="font-medium text-foreground/70">{t("importExport.upload.categoryParatextProject")}</span> — {t("importExport.upload.zipOrFolder")}</p>
            <p><span className="font-medium text-foreground/70">{t("importExport.upload.categoryOtherFormats")}</span> — {t("importExport.upload.otherFormatsHint")}</p>
            {mediaDisabledReason && <p data-testid="upload-media-disabled">{mediaDisabledReason}</p>}
          </div>
        </>
      )}
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      {reimportMediaNotice}
    </div>
  )
}

/** An audio or video upload, by the importer's own reading of its name. */
function isMediaUpload(file: File): boolean {
  const type = detectFileType(file.name)
  return !!type && isMediaFileType(type)
}

interface ParatextChoiceProps {
  entries: ProjectEntry[]
  bookCount: number
  projectId: string
  username: string
  sourceLanguage: string
  targetLanguage: string
  targetLang?: string
  getToken: (fileId: string) => Promise<string | null>
  /** AQU-277: third argument carries skipped books from a partial import so the
   *  parent can show the result screen before closing. */
  onImported: (refs: FileReference[], inferredLanguages?: { sourceLanguage?: string; targetLanguage?: string }, skipped?: { book: string; reason: string }[]) => void | Promise<void>
  onCancel: () => void
  /** AQU-287: files already in the project; used for collision detection. */
  existingFiles?: { id?: string; name: string; bookCode?: string }[]
  /** AQU-287: called when collisions are detected before running the import. */
  onCollision?: (collisions: CollisionResult[], proceed: (resolution: CollisionResolution) => void | Promise<void>) => void
  /** AQU-634: per-project USFM front-matter opt-out (forwarded to
   *  prepareParatextProject). */
  excludeFrontMatter?: boolean
}

/** Preview + source-vs-target choice for a detected Paratext project (AQU-310:
 *  everything parses client-side up front; nothing uploads until the user
 *  confirms). Source imports the books as a reference text; target pairs the
 *  consultant's in-progress translation against an eBible source picked here
 *  (aligned by verse ref). */
function ParatextChoice({
  entries, bookCount, projectId, username, sourceLanguage, targetLanguage, targetLang, getToken, onImported, onCancel,
  existingFiles, onCollision, excludeFrontMatter,
}: ParatextChoiceProps) {
  const analytics = useAccountAnalytics()
  const t = useT()
  const [mode, setMode] = useState<"choose" | "pickSource" | "importing">("choose")
  const [plan, setPlan] = useState<ParatextPlan | null>(null)
  const [phase, setPhase] = useState("")
  const [progress, setProgress] = useState<{ count: number; total: number; bookLabel: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [translations, setTranslations] = useState<EBibleTranslation[] | null>(null)
  const [query, setQuery] = useState("")
  // Books left unchecked in the preview (uppercase bookIds → skipKeys).
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set())
  const [expandedBook, setExpandedBook] = useState<string | null>(null)

  const ctx = { projectId, author: username, sourceLanguage, targetLanguage, targetLang, getToken }

  // AQU-310: parse the whole project client-side on mount — fast (no network),
  // so the preview appears immediately and the user confirms before any upload.
  useEffect(() => {
    let cancelled = false
    prepareParatextProject(entries, { excludeFrontMatter })
      .then((p) => {
        if (cancelled) return
        setPlan(p)
        // Opt-in: every book starts unchecked; the user picks what to bring in.
        setExcluded(new Set(p.books.map((b) => b.book.bookId.toUpperCase())))
      })
      .catch((err) => {
        if (cancelled) return
        analytics.captureException(err, { import_stage: "paratext-parse", project_id: projectId })
        analytics.capture(IMPORT_FAILED, {
          import_stage: "paratext-parse",
          project_id: projectId,
          error_message: err instanceof Error ? err.message : String(err),
        })
        setError(err instanceof Error ? err.message : t("importExport.paratext.couldNotReadProject"))
      })
    return () => { cancelled = true }
  }, [entries, projectId, excludeFrontMatter, t, analytics])

  function onProgress(p: ParatextImportProgress) {
    const bookLabel = p.book
      ? t("importExport.paratext.bookProgressLabel", {
          book: p.book,
          done: Math.min(p.booksDone + 1, p.booksTotal),
          total: p.booksTotal,
        })
      : t("importExport.paratext.booksProgressLabel", { done: p.booksDone, total: p.booksTotal })
    setPhase(p.book ? t("importExport.paratext.uploadingBook", { book: p.book }) : t("common.uploading"))
    // Prefer the per-chunk cell counts (smooth bar); fall back to books.
    if (p.cellsTotal != null && p.cellsTotal > 0) {
      setProgress({ count: p.cellsDone ?? 0, total: p.cellsTotal, bookLabel })
    } else {
      setProgress({ count: p.booksDone, total: p.booksTotal, bookLabel })
    }
  }

  /** Preview exclusions + collision-prompt skips, merged. */
  function mergedSkipKeys(collisionSkips: ReadonlySet<string>): ReadonlySet<string> {
    return new Set([...excluded, ...collisionSkips])
  }

  /** Collision candidates: included books only, from the parsed plan. */
  function detectPlanCollisions(p: ParatextPlan): CollisionResult[] {
    if (!existingFiles || existingFiles.length === 0) return []
    const incoming = p.books
      .filter((b) => !excluded.has(b.book.bookId.toUpperCase()))
      .map((b) => ({ name: b.book.displayName, bookCode: b.book.bookId }))
    return detectCollisions(incoming, existingFiles)
  }

  async function runSourceWithResolution(resolution: CollisionResolution) {
    if (!plan) return
    setMode("importing"); setError(null); setPhase(t("common.uploading")); setProgress(null)
    try {
      const { refs, settings, skipped } = await commitParatextProject(plan, {
        ...ctx,
        skipKeys: mergedSkipKeys(resolution.skipKeys),
        reimportFileIds: resolution.reimportFileIds,
      }, onProgress)
      const inferredLang = settings.languageIsoCode || settings.language
      await onImported(refs, inferredLang ? { sourceLanguage: inferredLang } : undefined, skipped.length ? skipped : undefined)
    } catch (err) {
      analytics.captureException(err, { import_stage: "paratext-upload", project_id: projectId })
      analytics.capture(IMPORT_FAILED, {
        import_stage: "paratext-upload",
        project_id: projectId,
        error_message: err instanceof Error ? err.message : String(err),
      })
      setError(err instanceof Error ? err.message : t("importExport.errors.importFailed")); setMode("choose")
    }
  }

  async function runSource() {
    if (!plan) return
    // AQU-287: collision check before running the import.
    if (onCollision) {
      const collisions = detectPlanCollisions(plan)
      if (collisions.length > 0) {
        onCollision(collisions, runSourceWithResolution)
        return
      }
    }
    await runSourceWithResolution({ skipKeys: new Set(), reimportFileIds: new Map() })
  }

  async function startTarget() {
    setMode("pickSource"); setError(null)
    if (!translations) {
      try {
        setTranslations(await fetchTranslationsList())
      } catch (err) {
        setError(err instanceof Error ? err.message : t("importExport.paratext.couldNotLoadSourceList"))
      }
    }
  }

  async function runTargetWithResolution(sel: EBibleTranslation, resolution: CollisionResolution) {
    if (!plan) return
    setMode("importing"); setError(null); setPhase(t("importExport.paratext.fetchingSource", { title: sel.title })); setProgress(null)
    try {
      const corpus = await fetchTranslationText(sel.id, () => {})
      const sourceVerses: SourceVerse[] = parseEBibleCorpus(corpus).map((s) => ({
        ref: s.globalReferences?.[0] ?? s.context,
        text: s.original,
      }))
      const selSourceLang = sel.languageCode || sel.id
      const { refs, settings, skipped } = await importParatextAsTarget(plan, sourceVerses, {
        ...ctx,
        sourceLanguage: selSourceLang,
        skipKeys: mergedSkipKeys(resolution.skipKeys),
        reimportFileIds: resolution.reimportFileIds,
      }, onProgress)
      const inferredTargetLang = settings.languageIsoCode || settings.language
      await onImported(
        refs,
        { sourceLanguage: selSourceLang, targetLanguage: inferredTargetLang || undefined },
        skipped.length ? skipped : undefined,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : t("importExport.errors.importFailed")); setMode("pickSource")
    }
  }

  async function runTarget(sel: EBibleTranslation) {
    if (!plan) return
    // AQU-287: collision check before fetching source corpus.
    if (onCollision) {
      const collisions = detectPlanCollisions(plan)
      if (collisions.length > 0) {
        onCollision(collisions, (resolution) => runTargetWithResolution(sel, resolution))
        return
      }
    }
    await runTargetWithResolution(sel, { skipKeys: new Set(), reimportFileIds: new Map() })
  }

  const filtered = useMemo(() => {
    if (!translations) return []
    const q = query.trim().toLowerCase()
    const base = q
      ? translations.filter(
          (tr) =>
            tr.id.toLowerCase().includes(q) ||
            tr.title.toLowerCase().includes(q) ||
            tr.languageNameInEnglish.toLowerCase().includes(q),
        )
      : translations
    return base.slice(0, 200)
  }, [translations, query])

  if (mode === "importing") {
    return (
      <div className="mx-auto w-full max-w-sm py-8 text-center">
        <p className="text-sm font-medium">{phase || t("importExport.action.importing")}</p>
        {progress && progress.total > 0 && (
          <>
            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-muted">
              <div className="h-full bg-primary transition-all" style={{ width: `${Math.round((progress.count / progress.total) * 100)}%` }} />
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              {t("importExport.paratext.cellsProgress", {
                count: progress.count.toLocaleString(),
                total: progress.total.toLocaleString(),
                bookLabel: progress.bookLabel,
              })}
            </p>
          </>
        )}
        {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      </div>
    )
  }

  if (mode === "pickSource") {
    return (
      <div className="flex flex-col gap-3 py-2">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium">{t("importExport.paratext.pickSourceTitle")}</p>
          <Button variant="ghost" onClick={() => setMode("choose")}>{t("common.back")}</Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("importExport.paratext.pickSourceHint")}
        </p>
        <InputGroup>
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            placeholder={t("importExport.paratext.searchTranslationsPlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t("importExport.paratext.searchTranslationsAriaLabel")}
          />
        </InputGroup>
        <ScrollArea className="h-64 rounded border">
          {!translations ? (
            <p className="p-3 text-sm text-muted-foreground">{t("importExport.paratext.loadingSourceList")}</p>
          ) : filtered.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">{t("common.noMatches")}</p>
          ) : (
            <ul className="divide-y">
              {filtered.map((tr) => (
                <li key={tr.id}>
                  <button type="button" onClick={() => runTarget(tr)} className="flex w-full flex-col items-start px-3 py-2 text-left hover:bg-accent">
                    <span className="text-sm">{tr.title}</span>
                    <span className="text-xs text-muted-foreground">{tr.languageNameInEnglish} · {tr.id}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </ScrollArea>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
    )
  }

  // Preview screen (AQU-310): everything below is parsed, nothing is uploaded.
  const includedBooks = plan?.books.filter((b) => !excluded.has(b.book.bookId.toUpperCase())) ?? []
  const includedCells = includedBooks.reduce((n, b) => n + b.cellCount, 0)
  const language = plan ? (plan.project.settings.language || plan.project.settings.languageIsoCode || "") : ""

  function toggleBook(bookId: string) {
    const key = bookId.toUpperCase()
    setExcluded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <div className="flex flex-col gap-3 py-2">
      <div>
        <p className="text-sm font-medium">
          {t("importExport.paratext.projectDetected", { count: plan ? plan.books.length : bookCount })}
        </p>
        <p className="text-xs text-muted-foreground">
          {plan
            ? (
              <>
                {language && <>{t("importExport.paratext.languageLabel", { language })} · </>}
                {t("importExport.paratext.cellsParsedHint", { count: includedCells.toLocaleString() })}
              </>
            )
            : t("importExport.paratext.readingProject")}
        </p>
      </div>
      {plan && (
        <div className="flex justify-end">
          <button
            type="button"
            className="text-xs text-muted-foreground underline hover:text-foreground"
            onClick={() =>
              setExcluded(excluded.size === 0 ? new Set(plan.books.map((b) => b.book.bookId.toUpperCase())) : new Set())
            }
          >
            {excluded.size === 0 ? t("importExport.review.deselectAll") : t("common.selectAll")}
          </button>
        </div>
      )}
      {plan && (
        // Native overflow scroll: ScrollArea's size-full viewport can't resolve
        // against a max-h-only root, so long book lists paint past the border.
        <div className="max-h-56 overflow-y-auto rounded border">
          <ul className="divide-y">
            {plan.books.map((b) => {
              const key = b.book.bookId.toUpperCase()
              const included = !excluded.has(key)
              const expanded = expandedBook === key
              return (
                <li key={key}>
                  <div className="flex items-center gap-2 px-3 py-1.5">
                    <Checkbox
                      checked={included}
                      onCheckedChange={() => toggleBook(b.book.bookId)}
                      aria-label={t("importExport.paratext.includeBookAriaLabel", { book: b.book.displayName })}
                    />
                    <button
                      type="button"
                      onClick={() => setExpandedBook(expanded ? null : key)}
                      className="flex min-w-0 flex-1 items-baseline gap-2 text-left"
                      aria-label={t("importExport.paratext.showParsedCellsAriaLabel")}
                    >
                      <span className={`truncate text-sm ${included ? "" : "text-muted-foreground line-through"}`}>{b.book.displayName}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {t("importExport.paratext.bookCellsCount", { bookId: b.book.bookId, count: b.cellCount.toLocaleString() })}
                        {b.duplicateRefs.length > 0 && (
                          <span className="text-amber-600">
                            {" · "}
                            {t("importExport.paratext.duplicateRefsCount", { count: b.duplicateRefs.length })}
                          </span>
                        )}
                      </span>
                    </button>
                  </div>
                  {b.structureFindings.length > 0 && (
                    <div className="px-3 pb-2 ps-9">
                      <UsfmStructureFindings findings={b.structureFindings} />
                    </div>
                  )}
                  {expanded && (
                    <ul className="space-y-1 px-3 pb-2 pl-9">
                      {b.strings.slice(0, 4).map((s) => (
                        <li key={s.id} className="truncate text-xs text-muted-foreground">
                          {/* AQU-580: Paratext books are raw USFM — strip the
                              intra-cell markers (\add, \nd, \f…\f*, \w…\w*, …)
                              for the preview so translators never see backslash
                              codes. Stored cell text (s.original) is untouched;
                              only this display is cleaned. */}
                          <span className="font-medium">{s.context}</span> {usfmDisplayText(s.original)}
                        </li>
                      ))}
                      {b.strings.length > 4 && (
                        <li className="text-xs text-muted-foreground/70">
                          {t("importExport.paratext.moreCells", { count: (b.strings.length - 4).toLocaleString() })}
                        </li>
                      )}
                    </ul>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}
      <p className="text-xs text-muted-foreground">{t("importExport.paratext.howToBringIn")}</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <button type="button" onClick={runSource} disabled={!plan || includedBooks.length === 0} className="rounded-lg border p-3 text-left transition-colors hover:border-primary hover:bg-primary/5 disabled:cursor-not-allowed disabled:opacity-50">
          <p className="text-sm font-medium">{t("importExport.paratext.sourceTextTitle")}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t("importExport.paratext.sourceTextDescription")}</p>
        </button>
        <button type="button" onClick={startTarget} disabled={!plan || includedBooks.length === 0} className="rounded-lg border p-3 text-left transition-colors hover:border-primary hover:bg-primary/5 disabled:cursor-not-allowed disabled:opacity-50">
          <p className="text-sm font-medium">{t("importExport.paratext.translationInProgressTitle")}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t("importExport.paratext.translationInProgressDescription")}</p>
        </button>
      </div>
      <div>
        <Button variant="ghost" onClick={onCancel}>{t("common.cancel")}</Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  )
}

interface EBiblePanelProps {
  projectId: string
  username: string
  sourceLanguage: string
  targetLanguage: string
  targetLang?: string
  getToken: (fileId: string) => Promise<string | null>
  /** AQU-1187: a whole-Bible eBible import lands as one file per book, so this
   *  takes the full list rather than a single reference. */
  onImported: (refs: FileReference[], inferredLanguages?: { sourceLanguage?: string; targetLanguage?: string }) => void | Promise<void>
  /** When provided, enables the "into target" mode toggle (AQU-191). */
  sourceCells?: SourceCellRef[]
  /** Called after a successful target-column import (no new FileReference). */
  onTargetImported?: (fileIds: string[]) => void
  /**
   * AQU-1365: fixes the mode and hides the "New source file / Into target
   * column" tabs, because the Import dialog's "What are you importing?" has
   * already said which. Absent, the tabs show whenever `sourceCells` has lines.
   */
  mode?: EBiblePanelMode
}

type EBiblePanelMode = "source" | "target"
type EBibleTargetStep = "pick" | "review" | "applying" | "done"

function EBiblePanel({ projectId, username, sourceLanguage, targetLanguage, targetLang, getToken, sourceCells, onImported, onTargetImported, mode: fixedMode }: EBiblePanelProps) {
  const t = useT()
  const [chosenMode, setMode] = useState<EBiblePanelMode>("source")
  const mode = fixedMode ?? chosenMode
  const [importedTargetIds, setImportedTargetIds] = useState<string[]>([])
  const [targetStep, setTargetStep] = useState<EBibleTargetStep>("pick")
  const [matchResult, setMatchResult] = useState<EBibleMatchResult | null>(null)
  const [targetProgress, setTargetProgress] = useState<EBibleTargetProgress | null>(null)
  const [targetErr, setTargetErr] = useState<string | null>(null)

  const [translations, setTranslations] = useState<EBibleTranslation[] | null>(null)
  const [loadErr, setLoadErr] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [selected, setSelected] = useState<EBibleTranslation | null>(null)
  const [progress, setProgress] = useState<EBibleProgress | null>(null)
  const [importing, setImporting] = useState(false)
  const [importErr, setImportErr] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  // Load on first mount
  useEffect(() => {
    let cancelled = false
    fetchTranslationsList()
      .then((list) => {
        if (!cancelled) setTranslations(list)
      })
      .catch((err) => {
        if (!cancelled) setLoadErr(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [])

  const filtered = useMemo(() => {
    if (!translations) return []
    const q = query.trim().toLowerCase()
    if (!q) return translations.slice(0, 200)
    return translations
      .filter(
        (tr) =>
          tr.id.toLowerCase().includes(q) ||
          tr.title.toLowerCase().includes(q) ||
          tr.languageNameInEnglish.toLowerCase().includes(q) ||
          (tr.languageName ?? "").toLowerCase().includes(q)
      )
      .slice(0, 200)
  }, [translations, query])

  async function handleImport() {
    if (!selected || importing) return
    setImporting(true)
    setImportErr(null)
    setProgress({ phase: "download", received: 0, total: 0 })
    abortRef.current = new AbortController()

    try {
      const refs = await importEBible(
        selected,
        {
          projectId,
          author: username,
          sourceLanguage,
          targetLanguage,
          getToken,
        },
        setProgress,
        abortRef.current.signal
      )
      // Propagate the eBible translation's language code as the inferred
      // sourceLanguage so the project can seed it when unset (AQU-249).
      await onImported(refs, { sourceLanguage: selected.languageCode || selected.id })
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : t("importExport.errors.importFailed"))
    } finally {
      setImporting(false)
      abortRef.current = null
    }
  }

  // Cancel any in-flight download when panel unmounts (e.g. dialog closed)
  useEffect(() => {
    return () => abortRef.current?.abort()
  }, [])

  // ---------------------------------------------------------------------------
  // Target-import handlers (AQU-191)
  // ---------------------------------------------------------------------------

  async function handlePrepareTarget() {
    if (!selected || !sourceCells || importing) return
    setImporting(true)
    setTargetErr(null)
    setTargetProgress({ phase: "download", received: 0, total: 0 })
    abortRef.current = new AbortController()
    try {
      const result = await prepareEBibleTargetImport(
        selected,
        sourceCells,
        setTargetProgress,
        abortRef.current.signal,
      )
      setMatchResult(result)
      setTargetStep("review")
    } catch (err) {
      setTargetErr(err instanceof Error ? err.message : t("importExport.ebible.preparationFailed"))
    } finally {
      setImporting(false)
      abortRef.current = null
    }
  }

  async function handleApplyTarget(selectedCellIds: Set<string>) {
    if (!matchResult || !selected) return
    setTargetStep("applying")
    setTargetErr(null)
    try {
      await applyEBibleTargetImport(
        matchResult,
        selectedCellIds,
        { projectId, author: username, getToken, targetLang },
        setTargetProgress,
      )
      setImportedTargetIds([...new Set(matchResult.matched.filter(cell => selectedCellIds.has(cell.cellId)).map(cell => cell.fileId))])
      setTargetStep("done")
    } catch (err) {
      setTargetErr(err instanceof Error ? err.message : t("importExport.ebible.applyFailed"))
      setTargetStep("review")
    }
  }

  // ── Target: "applying" spinner ──────────────────────────────────────────────
  if (mode === "target" && targetStep === "applying") {
    return (
      <div className="mx-auto w-full max-w-sm py-8 text-center">
        <p className="text-sm font-medium">
          {targetProgress?.phase === "save" && targetProgress.cellsTotal
            ? t("importExport.ebible.committingVerses", {
                enqueued: (targetProgress.cellsEnqueued ?? 0).toLocaleString(),
                total: targetProgress.cellsTotal.toLocaleString(),
              })
            : t("importExport.ebible.committingVersesIndeterminate")}
        </p>
        {targetProgress?.phase === "save" && targetProgress.cellsTotal ? (
          <div className="mx-auto mt-3 h-2 w-full max-w-xs overflow-hidden rounded-full bg-muted">
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${Math.round(((targetProgress.cellsEnqueued ?? 0) / targetProgress.cellsTotal) * 100)}%` }}
            />
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">{t("importExport.action.working")}</p>
        )}
      </div>
    )
  }

  // ── Target: "done" confirmation ─────────────────────────────────────────────
  if (mode === "target" && targetStep === "done") {
    return (
      <div className="flex flex-col items-center gap-4 py-8 text-center">
        <p className="text-sm font-medium">{t("importExport.ebible.targetCommitted")}</p>
        <p className="text-xs text-muted-foreground">
          {t("importExport.ebible.targetCommittedHint")}
        </p>
        <Button onClick={() => onTargetImported?.(importedTargetIds)}>{t("common.close")}</Button>
      </div>
    )
  }

  // ── Target: "review" step ──────────────────────────────────────────────────
  if (mode === "target" && targetStep === "review" && matchResult && selected) {
    return (
      <EBibleTargetReviewPanel
        translation={selected}
        matchResult={matchResult}
        onApply={handleApplyTarget}
        onCancel={() => {
          setTargetStep("pick")
          setMatchResult(null)
        }}
      />
    )
  }

  // ── Shared translation picker ────────────────────────────────────────────────
  return (
    <div className="flex flex-col gap-3">
      {/* Mode toggle — only shown when target-import is possible and the
          dialog hasn't already fixed the mode (AQU-1365) */}
      {!fixedMode && sourceCells && sourceCells.length > 0 && (
        <Tabs
          value={mode}
          onValueChange={(value) => setMode(value as EBiblePanelMode)}
          className="gap-0"
        >
          <TabsList size="lg" className="w-full" aria-label={t("importExport.ebible.modeTabsAriaLabel")}>
            <TabsTrigger value="source">{t("importExport.ebible.modeSource")}</TabsTrigger>
            <TabsTrigger value="target">{t("importExport.ebible.modeTarget")}</TabsTrigger>
          </TabsList>
        </Tabs>
      )}

      <p className="text-xs text-muted-foreground">
        {mode === "source" ? (
          <RichMessage
            k="importExport.ebible.sourceDescription"
            values={{
              link: (
                <a href="https://github.com/BibleNLP/ebible" target="_blank" rel="noreferrer" className="underline">
                  {t("importExport.ebible.corpusLinkText")}
                </a>
              ),
            }}
          />
        ) : (
          t("importExport.ebible.targetDescription")
        )}
      </p>

      <InputGroup>
        <InputGroupAddon>
          <Search />
        </InputGroupAddon>
        <InputGroupInput
          placeholder={t("importExport.ebible.searchPlaceholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          disabled={!translations || importing}
          aria-label={t("importExport.ebible.searchAriaLabel")}
        />
      </InputGroup>

      {loadErr ? (
        <p className="text-sm text-destructive">{t("importExport.helloao.failedToLoadList", { error: loadErr })}</p>
      ) : !translations ? (
        <p className="text-sm text-muted-foreground">{t("importExport.helloao.loadingTranslations")}</p>
      ) : (
        <ScrollArea className="h-72 rounded-md border">
          <ul className="divide-y">
            {filtered.length === 0 && (
              <li className="p-3 text-sm text-muted-foreground">{t("common.noMatches")}</li>
            )}
            {filtered.map((tr) => {
              const isSelected = selected?.id === tr.id
              return (
                <li key={tr.id}>
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => setSelected(tr)}
                    className={cn(
                      "flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left text-sm transition-colors hover:bg-accent",
                      isSelected && "bg-accent"
                    )}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="font-medium">{tr.title}</span>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">
                        {tr.id}
                      </span>
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {tr.languageNameInEnglish || tr.languageName}
                      {tr.otBooks + tr.ntBooks > 0 && (
                        <> · {t("importExport.ebible.otBooks", { count: tr.otBooks })} · {t("importExport.ebible.ntBooks", { count: tr.ntBooks })}</>
                      )}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </ScrollArea>
      )}

      {selected && (
        <div className="rounded-md border bg-muted/30 p-3 text-xs">
          <div className="font-medium text-sm">{selected.title}</div>
          <div className="text-muted-foreground">{selected.copyright || t("importExport.ebible.noCopyrightInfo")}</div>
        </div>
      )}

      {/* Source mode: show source-upload progress */}
      {mode === "source" && progress && (
        <div className="text-xs text-muted-foreground">
          <p>
            {progress.phase === "download"
              ? t("importExport.ebible.downloading", {
                  id: selected?.id ?? "",
                  progress: formatProgress(progress.received, progress.total),
                })
              : progress.phase === "parse"
                ? t("importExport.helloao.parsingVerses")
                : progress.cellsTotal
                  ? t("importExport.helloao.uploadingVerses", {
                      enqueued: (progress.cellsEnqueued ?? 0).toLocaleString(),
                      total: progress.cellsTotal.toLocaleString(),
                    })
                  : t("importExport.obs.uploadingToProject")}
          </p>
          {progress.phase === "save" && progress.cellsTotal ? (
            <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-primary transition-all"
                style={{
                  width: `${Math.round(((progress.cellsEnqueued ?? 0) / progress.cellsTotal) * 100)}%`,
                }}
              />
            </div>
          ) : null}
        </div>
      )}

      {/* Target mode: show prepare-step progress */}
      {mode === "target" && targetProgress && (
        <div className="text-xs text-muted-foreground">
          <p>
            {targetProgress.phase === "download"
              ? t("importExport.ebible.downloading", {
                  id: selected?.id ?? "",
                  progress: formatProgress(targetProgress.received, targetProgress.total),
                })
              : targetProgress.phase === "parse"
                ? t("importExport.helloao.parsingVerses")
                : t("importExport.ebible.matchingVerses")}
          </p>
        </div>
      )}

      {importErr && <p className="text-sm text-destructive">{importErr}</p>}
      {targetErr && <p className="text-sm text-destructive">{targetErr}</p>}

      <div className="flex justify-end">
        {mode === "source" ? (
          <Button onClick={handleImport} loading={importing} disabled={!selected}>
            {importing ? t("importExport.action.importing") : t("nav.workspaceActions.import")}
          </Button>
        ) : (
          <Button onClick={handlePrepareTarget} loading={importing} disabled={!selected || !sourceCells?.length}>
            {importing ? t("importExport.ebible.preparing") : t("importExport.ebible.nextReviewMatches")}
          </Button>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Hello AO Free Use Bible API panel — pick a translation, then choose books
// (whole bible / testament / per-book), then import. One bulk complete.json
// request per import; selection filters client-side (never per-chapter calls).
// ---------------------------------------------------------------------------

interface HelloaoPanelProps {
  projectId: string
  username: string
  sourceLanguage: string
  targetLanguage: string
  getToken: (fileId: string) => Promise<string | null>
  /** AQU-1187: a Hello AO import lands as one file per selected book. */
  onImported: (refs: FileReference[], inferredLanguages?: { sourceLanguage?: string; targetLanguage?: string }) => void | Promise<void>
}

function HelloaoPanel({ projectId, username, sourceLanguage, targetLanguage, getToken, onImported }: HelloaoPanelProps) {
  const t = useT()
  const [translations, setTranslations] = useState<HelloaoTranslation[] | null>(null)
  const [loadErr, setLoadErr] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [selected, setSelected] = useState<HelloaoTranslation | null>(null)

  // Book-selection step: loaded when a translation is chosen.
  const [books, setBooks] = useState<HelloaoBook[] | null>(null)
  const [booksErr, setBooksErr] = useState<string | null>(null)
  const [checkedBooks, setCheckedBooks] = useState<Set<string>>(new Set())
  // "custom" = no preset highlighted (the opt-in default, or after Deselect all).
  const [bookPreset, setBookPreset] = useState<"all" | "OT" | "NT" | "custom">("custom")

  const [progress, setProgress] = useState<EBibleProgress | null>(null)
  const [importing, setImporting] = useState(false)
  const [importErr, setImportErr] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    let cancelled = false
    fetchHelloaoTranslations()
      .then((list) => {
        if (!cancelled) setTranslations(list)
      })
      .catch((err) => {
        if (!cancelled) setLoadErr(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Cancel any in-flight download when panel unmounts (e.g. dialog closed)
  useEffect(() => {
    return () => abortRef.current?.abort()
  }, [])

  const filtered = useMemo(() => {
    if (!translations) return []
    const q = query.trim().toLowerCase()
    if (!q) return translations.slice(0, 200)
    return translations
      .filter(
        (tr) =>
          tr.id.toLowerCase().includes(q) ||
          tr.name.toLowerCase().includes(q) ||
          tr.englishName.toLowerCase().includes(q) ||
          (tr.languageEnglishName ?? "").toLowerCase().includes(q) ||
          (tr.languageName ?? "").toLowerCase().includes(q)
      )
      .slice(0, 200)
  }, [translations, query])

  function handleSelect(tr: HelloaoTranslation) {
    setSelected(tr)
    setBooks(null)
    setBooksErr(null)
    setCheckedBooks(new Set())
    setBookPreset("custom")
    fetchHelloaoBooks(tr.id)
      .then((list) => {
        // Opt-in: nothing is checked until the user picks books or a preset.
        setBooks(list)
      })
      .catch((err) => {
        setBooksErr(err instanceof Error ? err.message : String(err))
      })
  }

  function applyPreset(preset: "all" | "OT" | "NT" | "custom") {
    if (!books) return
    setBookPreset(preset)
    if (preset === "custom") {
      setCheckedBooks(new Set())
    } else if (preset === "all") {
      setCheckedBooks(new Set(books.map((b) => b.id)))
    } else {
      setCheckedBooks(new Set(books.filter((b) => getTestament(b.id) === preset).map((b) => b.id)))
    }
  }

  function toggleBook(id: string) {
    setCheckedBooks((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function handleImport() {
    if (!selected || !books || checkedBooks.size === 0 || importing) return
    setImporting(true)
    setImportErr(null)
    setProgress({ phase: "download", received: 0, total: 0 })
    abortRef.current = new AbortController()

    try {
      // Whole-bible selection passes null so the parser skips no books.
      const selection = checkedBooks.size === books.length ? null : checkedBooks
      const refs = await importHelloao(
        selected,
        selection,
        {
          projectId,
          author: username,
          sourceLanguage,
          targetLanguage,
          getToken,
        },
        setProgress,
        abortRef.current.signal
      )
      await onImported(refs, { sourceLanguage: selected.language || undefined })
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : t("importExport.errors.importFailed"))
    } finally {
      setImporting(false)
      abortRef.current = null
    }
  }

  const selectedVerseCount = useMemo(() => {
    if (!books) return 0
    return books.reduce((sum, b) => sum + (checkedBooks.has(b.id) ? b.totalNumberOfVerses : 0), 0)
  }, [books, checkedBooks])

  // ── Book-selection step ─────────────────────────────────────────────────────
  if (selected) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <ImportDialogBackButton
            disabled={importing}
            onClick={() => setSelected(null)}
            label={t("importExport.helloao.backToList")}
          />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{selected.englishName || selected.name}</p>
            <p className="text-xs text-muted-foreground">
              {selected.languageEnglishName || selected.languageName} ·{" "}
              <a href={selected.licenseUrl} target="_blank" rel="noreferrer" className="underline">
                {t("importExport.helloao.license")}
              </a>
            </p>
          </div>
        </div>

        {booksErr ? (
          <p className="text-sm text-destructive">{t("importExport.helloao.failedToLoadBooks", { error: booksErr })}</p>
        ) : !books ? (
          <p className="text-sm text-muted-foreground">{t("importExport.helloao.loadingBooks")}</p>
        ) : (
          <>
            <div className="flex items-center gap-1.5">
              <SegmentTabs
                aria-label={t("importExport.helloao.presetAriaLabel")}
                value={bookPreset}
                onValueChange={(preset) => {
                  if (!importing) applyPreset(preset)
                }}
                options={[
                  { value: "all", label: t("importExport.helloao.presetWholeBible"), disabled: importing },
                  { value: "OT", label: t("importExport.helloao.presetOldTestament"), disabled: importing },
                  { value: "NT", label: t("importExport.helloao.presetNewTestament"), disabled: importing },
                ]}
              />
              <span className="ml-auto text-xs text-muted-foreground">
                {t("importExport.helloao.booksSelected", { checked: checkedBooks.size, total: books.length })}
              </span>
              <button
                type="button"
                className="text-xs text-muted-foreground underline hover:text-foreground disabled:opacity-50"
                disabled={importing || checkedBooks.size === 0}
                onClick={() => applyPreset("custom")}
              >
                {t("importExport.review.deselectAll")}
              </button>
            </div>

            <ScrollArea className="h-64 rounded-md border">
              <ul className="grid grid-cols-2 gap-x-2 p-2 sm:grid-cols-3">
                {books.map((b) => (
                  <li key={b.id}>
                    <label className="flex items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-accent">
                      <Checkbox
                        checked={checkedBooks.has(b.id)}
                        disabled={importing}
                        onCheckedChange={() => toggleBook(b.id)}
                      />
                      <span className="truncate">{b.commonName || b.name}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </ScrollArea>
          </>
        )}

        {progress && (
          <div className="text-xs text-muted-foreground">
            <p>
              {progress.phase === "download"
                ? t("importExport.ebible.downloading", {
                    id: selected.id,
                    progress: formatProgress(progress.received, progress.total),
                  })
                : progress.phase === "parse"
                  ? t("importExport.helloao.parsingVerses")
                  : progress.cellsTotal
                    ? t("importExport.helloao.uploadingVerses", {
                        enqueued: (progress.cellsEnqueued ?? 0).toLocaleString(),
                        total: progress.cellsTotal.toLocaleString(),
                      })
                    : t("importExport.obs.uploadingToProject")}
            </p>
            {progress.phase === "save" && progress.cellsTotal ? (
              <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full bg-primary transition-all"
                  style={{
                    width: `${Math.round(((progress.cellsEnqueued ?? 0) / progress.cellsTotal) * 100)}%`,
                  }}
                />
              </div>
            ) : null}
          </div>
        )}

        {importErr && <p className="text-sm text-destructive">{importErr}</p>}

        <div className="flex items-center justify-end gap-3">
          {books && checkedBooks.size > 0 && (
            <span className="text-xs text-muted-foreground">
              {t("importExport.helloao.approxVerseCount", { count: selectedVerseCount.toLocaleString() })}
            </span>
          )}
          <Button onClick={handleImport} disabled={!books || checkedBooks.size === 0 || importing}>
            {importing ? t("importExport.action.importing") : t("nav.workspaceActions.import")}
          </Button>
        </div>
      </div>
    )
  }

  // ── Translation picker step ─────────────────────────────────────────────────
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">
        <RichMessage
          k="importExport.helloao.description"
          values={{
            link: (
              <a href="https://bible.helloao.org/docs/" target="_blank" rel="noreferrer" className="underline">
                {t("importExport.helloao.apiLinkText")}
              </a>
            ),
          }}
        />
      </p>

      <InputGroup>
        <InputGroupAddon>
          <Search />
        </InputGroupAddon>
        <InputGroupInput
          placeholder={t("importExport.helloao.searchPlaceholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          disabled={!translations}
          aria-label={t("importExport.helloao.searchAriaLabel")}
        />
      </InputGroup>

      {loadErr ? (
        <p className="text-sm text-destructive">{t("importExport.helloao.failedToLoadList", { error: loadErr })}</p>
      ) : !translations ? (
        <p className="text-sm text-muted-foreground">{t("importExport.helloao.loadingTranslations")}</p>
      ) : (
        <ScrollArea className="h-72 rounded-md border">
          <ul className="divide-y">
            {filtered.length === 0 && (
              <li className="p-3 text-sm text-muted-foreground">{t("common.noMatches")}</li>
            )}
            {filtered.map((tr) => (
              <li key={tr.id}>
                <button
                  type="button"
                  onClick={() => handleSelect(tr)}
                  className="flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left text-sm transition-colors hover:bg-accent"
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="font-medium">{tr.englishName || tr.name}</span>
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      {tr.id}
                    </span>
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {t("importExport.helloao.languageAndBookCount", {
                      language: tr.languageEnglishName || tr.languageName || tr.language,
                      count: tr.numberOfBooks,
                    })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </ScrollArea>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Direction prompt — shown once when source/target are ambiguous (AQU-249)
// ---------------------------------------------------------------------------

interface DirectionPanelProps {
  sourceLanguage: string
  targetLanguage: string
  onSourceChange: (v: string) => void
  onTargetChange: (v: string) => void
  onConfirm: () => void
  onSkip: () => void
  confirming?: boolean
  /** AQU-249: shown inline when onImported throws so the user can retry. */
  error?: string | null
}

/** One-time prompt shown after import when source==target or target is unset.
 *  The user enters source and target language so back-translation and QA rules
 *  operate against the correct language pair.
 *
 *  WARN c: both fields are editable — explicit user input always wins over the
 *  project's existing values (consistent with BLOCKER 1 explicit-wins fix). */
function DirectionPanel({
  sourceLanguage,
  targetLanguage,
  onSourceChange,
  onTargetChange,
  onConfirm,
  onSkip,
  confirming = false,
  error = null,
}: DirectionPanelProps) {
  const t = useT()
  // WARN e: use normalizer so "French"=="fra" registers as same and blocks confirm.
  const targetTrimmed = targetLanguage.trim()
  const sourceTrimmed = sourceLanguage.trim()
  const confirmDisabled =
    confirming ||
    !targetTrimmed ||
    languagesEqual(targetTrimmed, sourceTrimmed)

  return (
    <div className="flex flex-col gap-4 py-2">
      <p className="text-sm text-muted-foreground">{t("importExport.direction.intro")}</p>
      <FieldGroup className="grid grid-cols-2 gap-4">
        <Field>
          <FieldLabel htmlFor="dl-source">{t("projectSettings.info.sourceLanguageLabel")}</FieldLabel>
          <Input
            id="dl-source"
            value={sourceLanguage}
            onChange={(e) => onSourceChange(e.target.value)}
            placeholder={t("importExport.direction.sourcePlaceholder")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="dl-target">
            {t("importExport.direction.targetLabel")} <span className="text-destructive">*</span>
          </FieldLabel>
          <Input
            id="dl-target"
            value={targetLanguage}
            onChange={(e) => onTargetChange(e.target.value)}
            placeholder={t("importExport.direction.targetPlaceholder")}
            autoFocus
          />
        </Field>
      </FieldGroup>
      <p className="text-xs text-muted-foreground">
        <RichMessage
          k="importExport.direction.changeLaterHint"
          values={{ path: <strong>{t("importExport.direction.settingsBreadcrumb")}</strong> }}
        />
      </p>
      {/* AQU-249: restore direction screen on failure so the user can retry */}
      {error && <FieldError role="alert">{error}</FieldError>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onSkip} disabled={confirming}>
          {t("onboarding.common.skipForNow")}
        </Button>
        <Button
          onClick={onConfirm}
          disabled={confirmDisabled}
        >
          {confirming ? t("importExport.direction.setting") : t("importExport.direction.setDirection")}
        </Button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Import result panel — AQU-277
// Shows the full skip report after a partial Paratext import. The user must
// explicitly dismiss (or copy and then dismiss) before the dialog closes.
// ---------------------------------------------------------------------------

interface ImportResultPanelProps {
  importedCount: number
  skipped: { book: string; reason: string }[]
  onDismiss: () => void | Promise<void>
  error?: string | null
}

function ImportResultPanel({ importedCount, skipped, onDismiss, error }: ImportResultPanelProps) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const [dismissing, setDismissing] = useState(false)

  // Two independent counts (imported vs. skipped) can't share one plural
  // template — English "1 item imported, 2 skipped" hides that "item" and
  // "skipped" each agree with a different number, which breaks for a locale
  // with real plural agreement. Resolved as two separately-pluralized
  // sub-phrases and interpolated into the header, so each stays grammatical.
  const importedPhrase = t("importExport.result.reportImportedCount", { count: importedCount })
  const skippedPhrase = t("importExport.result.reportSkippedCount", { count: skipped.length })
  const reportText = [
    t("importExport.result.reportHeader", { imported: importedPhrase, skipped: skippedPhrase }),
    "",
    t("importExport.result.reportSkippedListLabel"),
    ...skipped.map((s) => `  ${s.book}: ${s.reason}`),
  ].join("\n")

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(reportText)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard not available — ignore
    }
  }

  async function handleDismiss() {
    if (dismissing) return
    setDismissing(true)
    try {
      await onDismiss()
    } finally {
      setDismissing(false)
    }
  }

  return (
    <div className="flex flex-col gap-4 py-2">
      <p className="text-sm text-muted-foreground">
        <RichMessage
          k="importExport.result.summaryImported"
          count={importedCount}
          values={{ count: <span className="font-medium text-foreground">{importedCount}</span> }}
        />{" "}
        <RichMessage
          k="importExport.result.summarySkipped"
          values={{ count: <span className="font-medium text-amber-600">{skipped.length}</span> }}
        />{" "}
        {t("importExport.result.summaryReviewHint")}
      </p>
      <ScrollArea className="h-56 rounded-md border bg-muted/30 p-3">
        <ul className="space-y-1">
          {skipped.map((s, i) => (
            <li key={i} className="text-xs">
              <span className="font-medium">{s.book}</span>
              <span className="text-muted-foreground"> — {s.reason}</span>
            </li>
          ))}
        </ul>
      </ScrollArea>
      {error ? <FieldError role="alert">{error}</FieldError> : null}
      <div className="flex justify-between gap-2">
        <Button variant="outline" onClick={handleCopy} disabled={dismissing}>
          {copied ? t("nav.report.copied") : t("nav.report.copyReport")}
        </Button>
        <Button onClick={handleDismiss} disabled={dismissing}>
          {dismissing ? t("importExport.result.closing") : t("common.close")}
        </Button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Collision guard panel — AQU-287
// Shown when re-importing into a project that already has matching files.
// Offers safe identity-based update, Skip, or Import as duplicate per collision. Apply-to-all lets
// the user resolve the whole batch in one click.
// ---------------------------------------------------------------------------

type CollisionChoice = "update" | "skip" | "duplicate"

interface CollisionPanelProps {
  collisions: CollisionResult[]
  onResolve: (resolution: CollisionResolution) => void | Promise<void>
  onCancel: () => void
}

/** Per-collision prompt with apply-to-all toggle. */
function CollisionPanel({ collisions, onResolve, onCancel }: CollisionPanelProps) {
  const t = useT()
  // Updating preserves logical cell ids and is the safe default when the
  // existing project listing supplied an id. Legacy name-only callers fall
  // back to Skip because they cannot address an existing file safely.
  const [choices, setChoices] = useState<Map<string, CollisionChoice>>(() => {
    const m = new Map<string, CollisionChoice>()
    for (const c of collisions) m.set(c.name, c.existingId ? "update" : "skip")
    return m
  })
  const [resolving, setResolving] = useState(false)

  function setAll(choice: CollisionChoice) {
    setChoices((prev) => {
      const next = new Map(prev)
      for (const key of next.keys()) next.set(key, choice)
      return next
    })
  }

  function setChoice(name: string, choice: CollisionChoice) {
    setChoices((prev) => {
      const next = new Map(prev)
      next.set(name, choice)
      return next
    })
  }

  async function handleConfirm() {
    if (resolving) return
    setResolving(true)
    try {
      // Build skipKeys: normalized keys for every item the user chose to skip.
      const skipKeys = new Set<string>()
      const reimportFileIds = new Map<string, string>()
      for (const [name, choice] of choices) {
        const collision = collisions.find((c) => c.name === name)
        const key = collision?.bookCode
          ? collision.bookCode.toUpperCase()
          : name.trim().toLowerCase()
        if (choice === "skip") {
          // Key must match what importFile / importParatextProject checks.
          // bookCode (uppercase) or normalized name (lowercase trimmed).
          skipKeys.add(key)
        } else if (choice === "update" && collision?.existingId) {
          reimportFileIds.set(key, collision.existingId)
        }
      }
      await onResolve({ skipKeys, reimportFileIds })
    } finally {
      setResolving(false)
    }
  }

  const allSkip = [...choices.values()].every((v) => v === "skip")
  const allDup = [...choices.values()].every((v) => v === "duplicate")
  const allUpdate = [...choices.values()].every((v) => v === "update")
  const canUpdateAll = collisions.every((collision) => collision.existingId)

  return (
    <div className="flex flex-col gap-4 py-2">
      <p className="text-sm text-muted-foreground">
        {t("importExport.collision.intro", { count: collisions.length })}
      </p>
      <p className="text-xs text-muted-foreground">
        {t("importExport.collision.updateHint")}
      </p>
      {collisions.some((collision) => collision.ambiguous) && (
        <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">
          {t("importExport.collision.ambiguousWarning")}
        </p>
      )}
      {/* AQU-2120: media has no in-place re-import, so say so rather than
          leaving a disabled button unexplained. */}
      {collisions.some((collision) => collision.updateUnsupported) && (
        <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">
          {t("importExport.collision.mediaUpdateUnavailable")}
        </p>
      )}

      {/* Apply-to-all row */}
      <div className="flex items-center gap-2 text-xs">
        <span className="text-muted-foreground">{t("importExport.collision.applyToAll")}</span>
        <button
          type="button"
          onClick={() => setAll("update")}
          disabled={!canUpdateAll}
          className={cn(
            "rounded border px-2 py-0.5 transition-colors disabled:cursor-not-allowed disabled:opacity-40",
            allUpdate ? "border-primary bg-primary/10 text-primary" : "border-muted text-muted-foreground hover:border-foreground/40",
          )}
        >
          {t("importExport.collision.updateAll")}
        </button>
        <button
          type="button"
          onClick={() => setAll("skip")}
          className={cn(
            "rounded border px-2 py-0.5 transition-colors",
            allSkip ? "border-primary bg-primary/10 text-primary" : "border-muted text-muted-foreground hover:border-foreground/40",
          )}
        >
          {t("importExport.collision.skipAll")}
        </button>
        <button
          type="button"
          onClick={() => setAll("duplicate")}
          className={cn(
            "rounded border px-2 py-0.5 transition-colors",
            allDup ? "border-primary bg-primary/10 text-primary" : "border-muted text-muted-foreground hover:border-foreground/40",
          )}
        >
          {t("importExport.collision.duplicateAll")}
        </button>
      </div>

      {/* Per-collision rows. Native overflow scroll — see PreviewPanel note on
          the ScrollArea max-h footgun. */}
      <div className="max-h-64 overflow-y-auto rounded-md border">
        <ul className="divide-y">
          {collisions.map((c) => {
            const choice = choices.get(c.name) ?? "skip"
            return (
              <li key={c.name} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{c.name}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {t("importExport.collision.existing", { name: c.existingName })}
                    {c.bookCode ? ` (${c.bookCode})` : ""}
                  </p>
                </div>
                {/* Explicit three-way resolution; update never replaces target data. */}
                <div className="flex shrink-0 gap-1 text-xs">
                  <button
                    type="button"
                    disabled={!c.existingId}
                    onClick={() => setChoice(c.name, "update")}
                    className={cn(
                      "rounded border px-2 py-0.5 transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                      choice === "update"
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-muted text-muted-foreground hover:border-foreground/40",
                    )}
                  >
                    {t("importExport.collision.updateExisting")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setChoice(c.name, "skip")}
                    className={cn(
                      "rounded border px-2 py-0.5 transition-colors",
                      choice === "skip"
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-muted text-muted-foreground hover:border-foreground/40",
                    )}
                  >
                    {t("importExport.collision.skip")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setChoice(c.name, "duplicate")}
                    className={cn(
                      "rounded border px-2 py-0.5 transition-colors",
                      choice === "duplicate"
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-muted text-muted-foreground hover:border-foreground/40",
                    )}
                  >
                    {t("importExport.collision.duplicate")}
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      </div>

      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel} disabled={resolving}>
          {t("common.cancel")}
        </Button>
        <Button onClick={handleConfirm} disabled={resolving}>
          {resolving ? t("importExport.collision.continuing") : t("onboarding.common.continue")}
        </Button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Open Bible Stories (OBS) panel — one-click download of English OBS from
// unfoldingWord/door43. Each frame becomes a cell carrying its reference image
// in metadata.attachments. Flows through the SAME bulk path as importEBible.
// ---------------------------------------------------------------------------

interface ObsPanelProps {
  projectId: string
  username: string
  sourceLanguage: string
  targetLanguage: string
  getToken: (fileId: string) => Promise<string | null>
  onImported: (ref: FileReference, inferredLanguages?: { sourceLanguage?: string; targetLanguage?: string }) => void | Promise<void>
}

function ObsPanel({ projectId, username, sourceLanguage, targetLanguage, getToken, onImported }: ObsPanelProps) {
  const t = useT()
  const [progress, setProgress] = useState<EBibleProgress | null>(null)
  const [importing, setImporting] = useState(false)
  const [importErr, setImportErr] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  // Cancel any in-flight download when panel unmounts (e.g. dialog closed)
  useEffect(() => {
    return () => abortRef.current?.abort()
  }, [])

  async function handleImport() {
    if (importing) return
    setImporting(true)
    setImportErr(null)
    setProgress({ phase: "download", received: 0, total: 0 })
    abortRef.current = new AbortController()

    try {
      // Mirrors importEBible's call: same ImportContext, progress, and signal.
      const ref = await importObs(
        {
          projectId,
          author: username,
          sourceLanguage,
          targetLanguage,
          getToken,
        },
        undefined,
        setProgress,
        abortRef.current.signal,
      )
      // English OBS — seed the project source language when unset.
      await onImported(ref, { sourceLanguage: "en" })
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : t("importExport.errors.importFailed"))
    } finally {
      setImporting(false)
      abortRef.current = null
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">
        <RichMessage
          k="importExport.obs.description"
          values={{
            link: (
              <a href="https://git.door43.org/unfoldingWord/en_obs" target="_blank" rel="noreferrer" className="underline">
                {/* i18n-exempt organisation/repository name */}
                unfoldingWord/door43
              </a>
            ),
          }}
        />
      </p>

      {progress && (
        <div className="text-xs text-muted-foreground">
          <p>
            {progress.phase === "download"
              ? t("importExport.obs.downloading", {
                  progress: formatProgress(progress.received, progress.total),
                })
              : progress.phase === "parse"
                ? t("importExport.obs.parsingFrames")
                : progress.cellsTotal
                  ? t("importExport.obs.uploadingFrames", {
                      enqueued: (progress.cellsEnqueued ?? 0).toLocaleString(),
                      total: progress.cellsTotal.toLocaleString(),
                    })
                  : t("importExport.obs.uploadingToProject")}
          </p>
          {progress.phase === "save" && progress.cellsTotal ? (
            <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-primary transition-all"
                style={{
                  width: `${Math.round(((progress.cellsEnqueued ?? 0) / progress.cellsTotal) * 100)}%`,
                }}
              />
            </div>
          ) : null}
        </div>
      )}

      {importErr && <p className="text-sm text-destructive">{importErr}</p>}

      <div className="flex justify-end">
        <Button onClick={handleImport} disabled={importing}>
          {importing ? t("importExport.action.importing") : t("importExport.obs.downloadAndImport")}
        </Button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Door43 (DCS) panel — the catalog browser + import-as-source flow (spec §9).
// Browse released Door43 resources, pick one, import it into the CURRENT
// project as source cells via the DCS adapter (importDcsResource → the same
// bulkUploadSource front door the other importers use), then pin the project
// to that release by writing the `dcsUpstream` cursor to project settings.
// This turns the current project into a DCS-linked source/"adapter" project;
// downstream language projects link to it via the existing linked-projects
// create flow (NOT built here).
// ---------------------------------------------------------------------------

interface DcsPanelProps {
  projectId: string
  getToken: (fileId: string) => Promise<string | null>
  defaultLang?: string
  /** Persist the pinned-release cursor to the project settings. Returns true on save. */
  patchDcsCursor: (cursor: DcsCursor) => Promise<boolean>
  /** Signal the parent to refresh after a successful or partial import. */
  onImported: (
    refs: FileReference[],
    inferredLanguages?: { sourceLanguage?: string; targetLanguage?: string },
    skipped?: { book: string; reason: string }[],
  ) => void | Promise<void>
  /** AQU-634: per-project USFM front-matter opt-out (forwarded to
   *  importDcsResource). */
  excludeFrontMatter?: boolean
}

type DcsPanelStage = "browse" | "importing" | "done"

function DcsPanel({ projectId, getToken, defaultLang, patchDcsCursor, onImported, excludeFrontMatter }: DcsPanelProps) {
  const t = useT()
  const [stage, setStage] = useState<DcsPanelStage>("browse")
  const [selected, setSelected] = useState<DcsCatalogEntry | null>(null)
  const [progress, setProgress] = useState<{ uploaded: number; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [summary, setSummary] = useState<{ files: number; cells: number; ref: string; pinned: boolean } | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  // Cancel any in-flight import when the panel unmounts (dialog closed).
  useEffect(() => () => abortRef.current?.abort(), [])

  const runImport = useCallback(async (entry: DcsCatalogEntry) => {
    setSelected(entry)
    setStage("importing")
    setError(null)
    setProgress(null)
    abortRef.current = new AbortController()
    try {
      const result = await importDcsResource({
        entry,
        projectId,
        client: new DcsClient(),
        getToken,
        trackMode: "release",
        excludeFrontMatter,
        onProgress: (uploaded, total) => setProgress({ uploaded, total }),
        signal: abortRef.current.signal,
      })
      // Pin the project to the imported release (spec §8). A failed patch is
      // surfaced but does NOT undo the source cells that already landed.
      let pinned = false
      try {
        pinned = await patchDcsCursor(result.cursor)
      } catch (err) {
        console.warn("[DcsPanel] failed to persist dcsUpstream cursor:", err)
      }
      setSummary({ files: result.files, cells: result.cells, ref: result.cursor.ref, pinned })
      setStage("done")
      // AQU-2487 (import sweep, Nov 2): the summary below is replaced as soon
      // as `onImported` closes the dialog or moves it on, and it carried the
      // only word that the release was not pinned. Say it where it lasts.
      if (!pinned) toast.add({ type: "warning", title: t("importExport.dcs.couldNotPin") })
      // Refresh the project and retain a per-file report if only part landed.
      await onImported(
        result.refs,
        entry.language ? { sourceLanguage: entry.language } : undefined,
        result.skipped,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : t("importExport.errors.importFailed"))
      setStage("browse")
    } finally {
      abortRef.current = null
    }
  }, [projectId, getToken, patchDcsCursor, onImported, excludeFrontMatter, t])

  if (stage === "browse") {
    return (
      <div className="flex flex-col gap-2">
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DcsCatalogBrowser
          onPick={(entry) => void runImport(entry)}
          {...(defaultLang ? { defaultLang } : {})}
        />
      </div>
    )
  }

  if (stage === "importing") {
    const pct = progress && progress.total > 0
      ? Math.round((progress.uploaded / progress.total) * 100)
      : 0
    return (
      <div className="mx-auto w-full max-w-sm py-8 text-center">
        <p className="text-sm font-medium">
          {t("importExport.dcs.importingResource", {
            resource: selected?.fullName ?? t("importExport.dcs.genericResource"),
            ref: selected?.ref ? ` @ ${selected.ref}` : "",
          })}
        </p>
        {progress && progress.total > 0 ? (
          <>
            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-muted">
              <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              {t("importExport.dcs.filesProgress", {
                uploaded: progress.uploaded.toLocaleString(),
                total: progress.total.toLocaleString(),
              })}
            </p>
          </>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">{t("importExport.dcs.fetchingAndParsing")}</p>
        )}
      </div>
    )
  }

  // stage === "done"
  return (
    <div className="mx-auto w-full max-w-sm py-8 text-center">
      <p className="text-sm font-medium">{t("importExport.dcs.importComplete")}</p>
      {summary && (
        <div className="mt-2 space-y-1 text-xs text-muted-foreground">
          <p>{selected?.fullName}</p>
          <p>
            {/* Two independent counts (files, cells) — each pluralized on its own and
             *  joined, rather than one template agreeing with two numbers at once. */}
            {t("search.expanded.fileCount", { count: summary.files })}
            {" · "}
            {t("common.cellCount", { count: summary.cells })}
          </p>
          <p>
            {summary.pinned
              ? (
                <RichMessage
                  k="importExport.dcs.pinnedToRelease"
                  values={{ ref: <span className="font-medium text-foreground/80">{summary.ref}</span> }}
                />
              )
              : <span className="text-amber-600 dark:text-amber-400">{t("importExport.dcs.couldNotPin")}</span>}
          </p>
        </div>
      )}
    </div>
  )
}

// The SDBH Hebrew Lexicon panel lives in ./import/SdbhPanel. AQU-2487 (import
// sweep, Nov 2): a second copy used to sit here, and AQU-1369's "Some reference
// lists will not be imported" question was added to the other one only.

// ---------------------------------------------------------------------------
// Macula Hebrew + Greek panel (AQU-178)
// ---------------------------------------------------------------------------

interface MaculaPanelProps {
  projectId: string
  username: string
  getToken: (fileId: string) => Promise<string | null>
  onImported: (refs: FileReference[]) => void | Promise<void>
}

function MaculaPanel({ projectId, username, getToken, onImported }: MaculaPanelProps) {
  const t = useT()
  const [importing, setImporting] = useState(false)
  const [progress, setProgress] = useState<MaculaProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [file, setFile] = useState<File | null>(null)

  async function handleImport() {
    if (!file || importing) return
    setImporting(true)
    setError(null)
    setProgress({ phase: "parse" })
    try {
      const refs = await importMacula(file, { projectId, author: username, getToken }, setProgress)
      await onImported(refs)
    } catch (err) {
      setError(err instanceof Error ? err.message : t("importExport.errors.importFailed"))
    } finally {
      setImporting(false)
      setProgress(null)
    }
  }

  return (
    <div className="flex flex-col gap-4 py-2">
      <p className="text-xs text-muted-foreground">
        <RichMessage
          k="importExport.macula.description"
          values={{
            link: (
              <a
                href="https://github.com/Clear-Bible/macula-hebrew"
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                {t("importExport.macula.linkText")}
              </a>
            ),
          }}
        />
      </p>
      <div className="flex flex-col gap-2">
        <Button variant="outline" nativeButton={false} render={<label />}>
          {file ? file.name : t("importExport.macula.chooseFile")}
          <input
            type="file"
            className="hidden"
            accept=".tsv,.txt,.csv"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null
              setFile(f)
              setError(null)
            }}
            disabled={importing}
          />
        </Button>
        {file && !importing && (
          <p className="text-xs text-muted-foreground">{file.name} — {(file.size / 1024).toFixed(0)} KB</p>
        )}
      </div>
      {progress && (
        <div className="text-xs text-muted-foreground">
          {progress.phase === "parse" && t("importExport.macula.parsing")}
          {progress.phase === "save" && progress.cellsTotal && (
            <>
              <p>
                {t("importExport.macula.uploadingCells", {
                  enqueued: (progress.cellsEnqueued ?? 0).toLocaleString(),
                  total: progress.cellsTotal.toLocaleString(),
                })}
              </p>
              <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full bg-primary transition-all"
                  style={{ width: `${Math.round(((progress.cellsEnqueued ?? 0) / progress.cellsTotal) * 100)}%` }}
                />
              </div>
            </>
          )}
        </div>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end">
        <Button onClick={handleImport} disabled={!file || importing}>
          {importing ? t("importExport.action.importing") : t("nav.workspaceActions.import")}
        </Button>
      </div>
    </div>
  )
}


// ---------------------------------------------------------------------------
// Translation Notes (TSV) panel (AQU-179)
// ---------------------------------------------------------------------------

interface TnPanelProps {
  projectId: string
  username: string
  getToken: (fileId: string) => Promise<string | null>
  onImported: (ref: FileReference) => void | Promise<void>
}

function TnPanel({ projectId, username, getToken, onImported }: TnPanelProps) {
  const t = useT()
  const [importing, setImporting] = useState(false)
  const [progress, setProgress] = useState<TnProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [file, setFile] = useState<File | null>(null)

  async function handleImport() {
    if (!file || importing) return
    setImporting(true)
    setError(null)
    setProgress({ phase: "parse" })
    try {
      const ref = await importTranslationNotes(
        file,
        { projectId, author: username, getToken },
        setProgress,
      )
      await onImported(ref)
    } catch (err) {
      setError(err instanceof Error ? err.message : t("importExport.errors.importFailed"))
    } finally {
      setImporting(false)
      setProgress(null)
    }
  }

  return (
    <div className="flex flex-col gap-4 py-2">
      <p className="text-xs text-muted-foreground">
        <RichMessage
          k="importExport.tn.description"
          values={{
            link: (
              <a
                href="https://door43.org/u/Door43-Catalog/en_tn/"
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                {t("importExport.tn.linkText")}
              </a>
            ),
          }}
        />
      </p>
      <div className="flex flex-col gap-2">
        <Button variant="outline" nativeButton={false} render={<label />}>
          {file ? file.name : t("importExport.tn.chooseFile")}
          <input
            type="file"
            className="hidden"
            accept=".tsv,.txt,.csv"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null
              setFile(f)
              setError(null)
            }}
            disabled={importing}
          />
        </Button>
        {file && !importing && (
          <p className="text-xs text-muted-foreground">{file.name} — {(file.size / 1024).toFixed(0)} KB</p>
        )}
      </div>
      {progress && (
        <div className="text-xs text-muted-foreground">
          {progress.phase === "parse" && t("importExport.tn.parsing")}
          {progress.phase === "save" && progress.cellsTotal && (
            <>
              <p>
                {t("importExport.tn.uploadingNotes", {
                  enqueued: (progress.cellsEnqueued ?? 0).toLocaleString(),
                  total: progress.cellsTotal.toLocaleString(),
                })}
              </p>
              <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full bg-primary transition-all"
                  style={{ width: `${Math.round(((progress.cellsEnqueued ?? 0) / progress.cellsTotal) * 100)}%` }}
                />
              </div>
              {progress.skippedCount ? (
                <p className="mt-1 text-yellow-600">
                  {t("importExport.tn.rowsSkipped", { count: progress.skippedCount })}
                </p>
              ) : null}
            </>
          )}
        </div>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end">
        <Button onClick={handleImport} disabled={!file || importing}>
          {importing ? t("importExport.action.importing") : t("nav.workspaceActions.import")}
        </Button>
      </div>
    </div>
  )
}

function ImportDialogBackButton({
  label,
  onClick,
  disabled,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      disabled={disabled}
      onClick={onClick}
      aria-label={label}
      className="-ml-2"
    >
      <ArrowLeft />
    </Button>
  )
}

// AQU-520: byte-transfer progress is formatted by the shared `formatBytesProgress`
// helper (src/lib/format-bytes.ts) — kept as a thin alias so the download-phase
// call sites below read the same and the behaviour is unit-tested in one place.
const formatProgress = formatBytesProgress
