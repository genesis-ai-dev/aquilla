/**
 * Org data egress orchestrator — builds the single org zip + manifest from the
 * user's file selection. Sequential per project (memory-friendly), with a
 * per-project IndexedDB export cache keyed on freshness + options + account.
 *
 * Failure policy is "complete with what succeeded, fail loud in the manifest":
 * per-file failures land as skips inside buildProjectExport, per-project
 * failures (token mint denied, file list unreachable) land in report.errors —
 * only an abort rejects the whole run.
 *
 * See src/lib/egress/types.ts for the contract shared with the UI.
 */

import { ROLE } from "@/lib/frontier/roles"
import { fetchSyncToken, SyncTokenError } from "@/lib/sync/sync-token"
import { fetchProjectFiles } from "@/lib/sync/cells-read"
import { fetchProjectSettings } from "@/lib/sync/project-settings"
import { fetchFileAudioAttachments } from "@/lib/sync/cell-audio-read"
import { entryKey } from "@/lib/export/safe-names"
import { audioValidationRequirementOf } from "@/lib/progress/read-validation-count"
import type { FileAudioAttachmentsResponse } from "@/lib/sync/cell-audio-read-types"
import type {
  EgressManifest,
  EgressProgressUpdate,
  EgressProjectReport,
  RunOrgEgressArgs,
  RunOrgEgressResult,
} from "./types"
import {
  combineFreshness,
  computeAudioFreshness,
  computeProjectFreshness,
  computeSettingsFreshness,
} from "./freshness"
import { computeOptionsHash } from "./options-hash"
import { readEgressCache, writeEgressCache } from "./export-cache"
import {
  LinesReadOnce,
  audioListingKey,
  buildProjectExport,
  egressSlug,
  projectInputsDigest,
  type BuildProjectExportDeps,
  type EgressZipEntry,
} from "./build-project-export"
import {
  createEgressZipPacker,
  type EgressZipPacker,
  type ZipWorkerFactory,
} from "./zip-worker-client"

export interface RunOrgEgressDeps {
  fetchToken?: typeof fetchSyncToken
  fetchFiles?: typeof fetchProjectFiles
  fetchSettings?: typeof fetchProjectSettings
  fetchAudioAttachments?: typeof fetchFileAudioAttachments
  buildExport?: typeof buildProjectExport
  /** AQU-2488 (second review, Nov 9): the cells read, for the cache key's
   *  digest of what the export is built from and for the build itself. */
  loadCellFiles?: BuildProjectExportDeps["loadCellFiles"]
  inputsDigest?: typeof projectInputsDigest
  readCache?: typeof readEgressCache
  writeCache?: typeof writeEgressCache
  now?: () => Date
  /** Injection seam for the zip packaging worker (AQU-1269). Omitted in
   *  production; a run with no worker available packs inline. */
  createZipWorker?: ZipWorkerFactory
}

/** Mirror makeSyncTokenMinter's refresh window (sync-token.ts). */
const REFRESH_SAFETY_MS = 30_000

/**
 * Project-level failure copy. A sync-token 403 does NOT always mean org
 * policy — the server's body carries the actual reason (frozen, archived, no
 * access) as `{error}` JSON, so surface that; the fixed org-policy copy is
 * reserved for file-level SourceExportError 403s in build-project-export.
 */
function projectErrorMessage(err: unknown): string {
  if (err instanceof SyncTokenError) {
    try {
      const parsed = JSON.parse(err.body) as { error?: unknown }
      if (typeof parsed.error === "string" && parsed.error) return parsed.error
    } catch {
      /* non-JSON body — fall through to the generic message */
    }
    return err.message
  }
  return err instanceof Error ? err.message : String(err)
}

export async function runOrgEgress(
  args: RunOrgEgressArgs,
  deps: RunOrgEgressDeps = {},
): Promise<RunOrgEgressResult> {
  // One worker for the whole run — packaging happens once per cached project
  // plus once for the org zip, and spinning a worker up per call would cost
  // more than it saves. Disposed even on abort so no worker outlives the run.
  const packer = createEgressZipPacker(deps.createZipWorker)
  try {
    return await runWithPacker(args, deps, packer)
  } finally {
    packer.dispose()
  }
}

async function runWithPacker(
  args: RunOrgEgressArgs,
  deps: RunOrgEgressDeps,
  packer: EgressZipPacker,
): Promise<RunOrgEgressResult> {
  const fetchToken = deps.fetchToken ?? fetchSyncToken
  const fetchFiles = deps.fetchFiles ?? fetchProjectFiles
  const fetchSettings = deps.fetchSettings ?? fetchProjectSettings
  const fetchAudioAttachments = deps.fetchAudioAttachments ?? fetchFileAudioAttachments
  const buildExport = deps.buildExport ?? buildProjectExport
  const inputsDigest = deps.inputsDigest ?? projectInputsDigest
  const readCache = deps.readCache ?? readEgressCache
  const writeCache = deps.writeCache ?? writeEgressCache
  const now = deps.now ?? (() => new Date())

  const throwIfAborted = (): void => {
    if (args.signal?.aborted) {
      const reason: unknown = args.signal.reason
      throw reason ?? new DOMException("Aborted", "AbortError")
    }
  }
  const rethrowIfAborted = (err: unknown): void => {
    if (args.signal?.aborted) throw err
    if (err instanceof DOMException && err.name === "AbortError") throw err
  }

  const selections = args.selections.filter((s) => s.files.length > 0)
  const projectCount = selections.length
  const progress = (p: Omit<EgressProgressUpdate, "projectCount">): void =>
    args.onProgress?.({ ...p, projectCount })

  // Entries accumulate uncompressed and are DEFLATEd once at the end, in the
  // worker — JSZip's .file() never compressed, so this costs no extra memory.
  //
  // AQU-1862: they accumulate as Blobs, never as strings or typed arrays. The
  // org zip holds every selected project's output, and a few projects' worth
  // of bytes on the JS heap is what used to crash the tab before the download
  // started; as blobs the browser owns them (and spills them to disk), so the
  // run's heap stays at about one project. It also makes the hand-off to the
  // packaging worker a reference pass instead of a copy.
  const orgEntries: EgressZipEntry[] = []
  const pushOrgEntry = (path: string, data: EgressZipEntry["data"]): void => {
    orgEntries.push({ path, data: data instanceof Blob ? data : new Blob([data as BlobPart]) })
  }
  const reports: EgressProjectReport[] = []
  // Project folder names dedupe with _2/_3 like every other egress slug.
  const usedSlugs = new Map<string, number>()
  const claimSlug = (name: string): string => {
    const base = egressSlug(name, "project")
    // AQU-2488 (review, Nov 9): case- and accent-encoding-blind, as an
    // unpacked zip is on macOS and Windows.
    const key = entryKey(base)
    const seen = usedSlugs.get(key) ?? 0
    usedSlugs.set(key, seen + 1)
    return seen === 0 ? base : `${base}_${seen + 1}`
  }

  for (let i = 0; i < selections.length; i++) {
    const selection = selections[i]
    const options = selection.lanes
      ? { ...args.options, lanes: args.options.lanes.filter((lane) => selection.lanes!.includes(lane)) }
      : args.options
    throwIfAborted()
    // None of the ticked languages is one this project has: its files would come
    // out with no translation in them, so say so instead of writing them.
    // Original files belong to no language, so they are still written.
    const noneOfItsLanguages = args.options.lanes.length > 0 && (selection.lanes?.length ?? 0) > 0 && options.lanes.length === 0
    const laneNotes = noneOfItsLanguages && options.includeSourceDocs
      ? ["none of the chosen languages is in this project, so only its original files were exported"]
      : []
    if (noneOfItsLanguages && !options.includeSourceDocs) {
      reports.push({
        projectId: selection.projectId,
        projectName: selection.projectName,
        freshnessKey: "",
        fromCache: false,
        files: [],
        errors: ["none of the chosen languages is in this project, so nothing was exported from it"],
      })
      continue
    }
    progress({ phase: "preparing", projectName: selection.projectName, projectIndex: i, done: 0, total: 0 })
    const projectSlug = claimSlug(selection.projectName)

    try {
      // Per-file, expiry-aware token minting: the sync-worker's /audio and
      // cells routes verify the token's fileId claim against the URL, so ONE
      // frozen token cannot cover a whole project — and a >15-min project
      // pass would outlive it anyway. Mirrors makeSyncTokenMinter's cache.
      const tokenCache = new Map<string, { token: string; mintedAtMs: number; expiresInS: number }>()
      /** The person's role in the project, as the first token carries it. */
      let roleLevel: number | null = null
      const mintToken = async (fileId: string): Promise<string> => {
        const cached = tokenCache.get(fileId)
        const nowMs = Date.now()
        if (cached && cached.mintedAtMs + cached.expiresInS * 1000 > nowMs + REFRESH_SAFETY_MS) {
          return cached.token
        }
        const res = await fetchToken(args.jwt, selection.projectId, fileId)
        tokenCache.set(fileId, { token: res.token, mintedAtMs: nowMs, expiresInS: res.expiresIn })
        roleLevel ??= res.role?.level ?? null
        return res.token
      }
      const getToken = async (fileId: string): Promise<string | null> => mintToken(fileId)

      // Eager first mint: a project-level denial (frozen/archived/no access)
      // fails loud here instead of surfacing as N per-file skips.
      const firstToken = await mintToken(selection.files[0].id)
      const files = await fetchFiles(selection.projectId, firstToken)

      // Existence check before any fetching keyed on selected files: files
      // deleted since the table loaded are reported, not silently dropped.
      const present = new Set(files.map((f) => f.fileId))
      const missing = selection.files.filter((f) => !present.has(f.id))
      const exportable = selection.files.filter((f) => present.has(f.id))

      // Settings BEFORE the cache probe: ttsSettings (cast/voice names) and
      // lane config shape output bytes but never touch the files projection,
      // so they must be part of the freshness key. A miss degrades to null —
      // consistently, so the digest stays stable for callers without access.
      const settings = await fetchSettings(args.jwt, selection.projectId)
      const settingsDigest = await computeSettingsFreshness({
        ttsSettings: settings?.settings.ttsSettings ?? null,
        targetLanes: settings?.settings.targetLanes ?? null,
        sourceLanguage: selection.sourceLanguage,
        targetLanguage: selection.targetLanguage,
        // AQU-2488 (review, Nov 9): how each file plays decides its audio —
        // its own Timing choice, its film, its track list — and so does the
        // project's old project-wide timing for a file that never chose. None
        // of them moves the files projection.
        audioTimingMode: settings?.settings.audioTimingMode ?? null,
        files: [...selection.files]
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          .map((f) => ({
            id: f.id,
            timingMode: f.timingMode ?? null,
            coreMediaUrl: f.coreMediaUrl ?? null,
            trackOverrides: f.trackOverrides ?? null,
            hasAudioCues: f.hasAudioCues === true,
            // AQU-2488 (fifth review, Nov 10): whether an original is
            // stored, as the files listing says: without one the export
            // route has no document to give (404).
            hasOriginalSource: files.find((s) => s.fileId === f.id)?.hasOriginalSource === true,
          })),
        // AQU-2488 (fifth review, Nov 10): WHAT THE PERSON MAY EXPORT, from
        // what the run already holds, with no request of its own: their role
        // in the project (the token's) and the organization's export floor
        // (the settings' `orgPolicy`; the export route's own default,
        // maintainer, when the organization set none; null when the settings
        // did not say). Below the floor the route blocks every document
        // (403), so a promotion or a lowered floor rebuilds the project.
        exportAccess: {
          role: roleLevel,
          floor: settings?.orgPolicy ? (settings.orgPolicy.exportMinRole ?? ROLE.MAINTAINER) : null,
        },
      })

      // Audio-attachments listings BEFORE the cache probe: audio mutations
      // (attach, trim, take select) move no files-projection field, so the
      // listings themselves are the only freshness signal audio exports have.
      // A failed listing poisons the digest → bypass the cache entirely for
      // this project (no read, no write) and say so in the manifest.
      const audioListings =
        options.audioMode !== "none" ? new Map<string, FileAudioAttachmentsResponse>() : null
      // AQU-1591: the lanes this run writes audio for. Empty would mean no
      // listing and therefore no audio freshness at all, so the default lane
      // stands in — the same lane buildProjectExport falls back to.
      const exportLanes = options.lanes.length > 0 ? options.lanes : [""]
      const projectErrors: string[] = []
      let cacheBypassed = false
      if (audioListings) {
        for (const f of exportable) {
          throwIfAborted()
          try {
            // AQU-1591: one listing per (file, LANE) being exported, under the
            // key buildProjectExport memoizes on, so the pre-fetch is still a
            // hit rather than a second request. This is also what keeps the
            // freshness digest honest: it now covers exactly the takes this
            // run will write, so a recording in a lane nobody asked for stops
            // busting a cache entry whose bytes it cannot change.
            const token = await mintToken(f.id)
            for (const lane of exportLanes) {
              audioListings.set(
                audioListingKey(f.id, lane),
                await fetchAudioAttachments(selection.projectId, f.id, token, lane),
              )
            }
          } catch (err) {
            rethrowIfAborted(err)
            cacheBypassed = true
            projectErrors.push(
              `audio attachments for ${f.name} couldn't be listed (cache bypassed this run): ${
                err instanceof Error ? err.message : String(err)
              }`,
            )
          }
        }
      }

      const keyParts = [
        await computeProjectFreshness(files),
        settingsDigest,
        ...(audioListings ? [await computeAudioFreshness(audioListings)] : []),
      ]
      const optionsHash = await computeOptionsHash(
        options,
        selection.files.map((f) => f.id),
      )

      // AQU-2488 (third review, Nov 10): when the cache is asked, the lines its
      // probe reads are handed to the build (bounded: `LinesReadOnce`), so a
      // project that is rebuilt reads its lines once, not twice.
      const probing = options.useCache && !cacheBypassed
      const linesRead = probing ? new LinesReadOnce() : undefined
      const buildDeps: BuildProjectExportDeps = {
        jwt: args.jwt,
        getToken,
        freshnessKey: "",
        ttsSettings: settings?.settings.ttsSettings,
        // AQU-2488 (review, Nov 9): what the workspace reads to decide how a
        // file that never chose its Timing plays.
        projectAudioTimingMode: settings?.settings.audioTimingMode ?? null,
        // AQU-2488 (second review, Nov 9): the project's own requirement for
        // an approved take, read as the app reads it.
        approvalsNeeded: audioValidationRequirementOf(settings?.settings, settings?.orgValidationCountAudio),
        audioListings: audioListings ?? undefined,
        ...(deps.loadCellFiles ? { loadCellFiles: deps.loadCellFiles } : {}),
        ...(linesRead ? { linesRead } : {}),
        signal: args.signal,
        onProgress: (phase, done, total) =>
          progress({ phase, projectName: selection.projectName, projectIndex: i, done, total }),
      }

      // AQU-2488 (second review, Nov 9): THE KEY COVERS EVERYTHING THE EXPORT
      // IS BUILT FROM. Beside the files listing, the settings and the takes'
      // listings, it is a digest of each file's lines and takes as the build
      // will read them (`projectInputsDigest`): a line moved on the timeline,
      // given a character, retimed in one language, given room, hidden or
      // moved to another chapter moves no files-listing field, and used to
      // replay the zip from before. Asked only when a cached zip could be
      // replayed.
      let freshnessKey = ""
      if (probing) {
        freshnessKey = await combineFreshness([...keyParts, await inputsDigest({ ...selection, files: exportable }, options, buildDeps)])
        const cached = await readCache(selection.projectId)
        if (
          cached &&
          cached.freshnessKey === freshnessKey &&
          cached.optionsHash === optionsHash &&
          // Account partition: the zip holds what ITS user could read. Purge
          // covers sign-out; this covers in-place account switch (AQU-616).
          cached.username === args.username
        ) {
          // Replay the cached per-project zip into the org zip verbatim.
          // (The lines read for the key are not needed: let go.)
          linesRead?.clear()
          const cachedEntries = await packer.unpack(await cached.zipBlob.arrayBuffer())
          for (const entry of cachedEntries) {
            pushOrgEntry(`${projectSlug}/${entry.path}`, entry.data)
          }
          reports.push({ ...cached.report, errors: [...cached.report.errors, ...laneNotes], fromCache: true, folder: projectSlug })
          progress({
            phase: "zipping",
            projectName: selection.projectName,
            projectIndex: i,
            done: cachedEntries.length,
            total: cachedEntries.length,
            fromCache: true,
          })
          continue
        }
      }

      const { entries, report, hadTransientFailures, inputsDigest: built } = await buildExport(
        { ...selection, files: exportable },
        options,
        { ...buildDeps, freshnessKey },
      )
      // Whatever the build did not take (nothing, normally) is let go.
      linesRead?.clear()
      // Stored under the digest of what THIS build read, so an edit made
      // between the probe and the build is never stored under the older key.
      if (built != null) {
        freshnessKey = await combineFreshness([...keyParts, built])
        report.freshnessKey = freshnessKey
      }
      for (const m of missing) {
        report.files.push({
          fileId: m.id,
          fileName: m.name,
          entries: [],
          skipped: [{ scope: m.name, reason: "file no longer exists in this project" }],
        })
      }
      report.errors.push(...projectErrors)

      // One "this project is zipped" tick — a fractional 0/N here would walk
      // the overall bar BACKWARDS a project width right after the build phase.
      progress({
        phase: "zipping",
        projectName: selection.projectName,
        projectIndex: i,
        done: 1,
        total: 1,
      })
      for (const entry of entries) {
        pushOrgEntry(`${projectSlug}/${entry.path}`, entry.data)
      }
      // Cache only complete builds: transient holes (network/5xx/decode) could
      // fill on retry, so caching them would replay the gaps until the project
      // happens to change. Persistent skips (404 no sidecar, policy 403,
      // no-audio files) are stable states and cache fine: AQU-2488 (fifth
      // review, Nov 10) what decides them is in the key (`exportAccess`,
      // `hasOriginalSource`), so a lifted block or a new original rebuilds.
      if (!cacheBypassed && !hadTransientFailures) {
        const zipBlob = await packer.pack(entries)
        await writeCache({
          projectId: selection.projectId,
          username: args.username,
          freshnessKey,
          optionsHash,
          zipBlob,
          report,
          sizeBytes: zipBlob.size,
          cachedAt: now().getTime(),
        })
      }
      reports.push({ ...report, errors: [...report.errors, ...laneNotes], folder: projectSlug })
    } catch (err) {
      // Aborts cancel the whole run; anything else is a per-project failure
      // recorded in the manifest so the export completes with what succeeded.
      if (args.signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        throw err
      }
      reports.push({
        projectId: selection.projectId,
        projectName: selection.projectName,
        freshnessKey: "",
        fromCache: false,
        files: [],
        errors: [projectErrorMessage(err)],
      })
    }
  }
  // A cancel during the last project's tail must still reject, not "finish".
  throwIfAborted()

  const generatedAt = now()
  const manifest: EgressManifest = {
    generatedAt: generatedAt.toISOString(),
    org: args.org,
    options: args.options,
    projects: reports,
  }
  pushOrgEntry("manifest.json", JSON.stringify(manifest, null, 2))

  progress({ phase: "zipping", projectName: "", projectIndex: projectCount, done: 0, total: 0 })
  const blob = await packer.pack(orgEntries)
  // Final packaging can take seconds on big orgs — cancel must win over it.
  throwIfAborted()

  const pad = (n: number): string => String(n).padStart(2, "0")
  const yyyymmdd = `${generatedAt.getFullYear()}${pad(generatedAt.getMonth() + 1)}${pad(generatedAt.getDate())}`
  const filename = `${egressSlug(args.org.name, "org")}-egress-${yyyymmdd}.zip`

  progress({
    phase: "done",
    projectName: "",
    projectIndex: projectCount,
    done: projectCount,
    total: projectCount,
  })
  return { blob, manifest, filename }
}
