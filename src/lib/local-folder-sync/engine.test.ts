import { describe, expect, it, vi } from "vitest"
import type { LocalFileEntry, LocalFolderAdapter } from "./adapter"
import { runLocalFolderSyncPass } from "./engine"
import { DEFAULT_OUTPUT_TEMPLATE } from "./path-template"
import type { LocalFolderLink } from "./types"

function createMemoryAdapter(initialFiles: Record<string, { content: string; mtimeMs: number }>) {
  const files = new Map<string, { bytes: Uint8Array; mtimeMs: number }>()
  for (const [k, v] of Object.entries(initialFiles)) {
    files.set(k, { bytes: new TextEncoder().encode(v.content), mtimeMs: v.mtimeMs })
  }
  const readSpy = vi.fn(async (relPath: string) => {
    const f = files.get(relPath)
    if (!f) throw new Error(`ENOENT: ${relPath}`)
    return f.bytes
  })
  const writeSpy = vi.fn(async (relPath: string, bytes: Uint8Array) => {
    files.set(relPath, { bytes, mtimeMs: Date.now() })
  })

  const adapter: LocalFolderAdapter = {
    backend: "web-fsa",
    ensurePermission: async () => "granted",
    async listFiles({ includeSubfolders, isIgnored }) {
      const out: LocalFileEntry[] = []
      for (const [relPath, f] of files.entries()) {
        if (!includeSubfolders && relPath.includes("/")) continue
        if (isIgnored(relPath)) continue
        out.push({ relPath, size: f.bytes.byteLength, mtimeMs: f.mtimeMs })
      }
      return out.sort((a, b) => a.relPath.localeCompare(b.relPath))
    },
    readFile: readSpy,
    writeFile: writeSpy,
    watch: () => () => {},
  }

  return { adapter, files, readSpy, writeSpy }
}

function makeLink(overrides: Partial<LocalFolderLink> = {}): LocalFolderLink {
  return {
    id: "link-1",
    projectId: "proj-1",
    projectName: "Genesis Project",
    folderName: "MyFolder",
    backend: "web-fsa",
    enabled: true,
    includeSubfolders: true,
    writeBackEnabled: true,
    outputTemplate: DEFAULT_OUTPUT_TEMPLATE,
    validatedOnly: false,
    targetLangs: [],
    fileMappings: {},
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  }
}

describe("runLocalFolderSyncPass", () => {
  it("imports new sources, writes translations to subfolder, short-circuits unchanged passes, and revises on source edit", async () => {
    const { adapter, files, readSpy, writeSpy } = createMemoryAdapter({
      "books/genesis.md": { content: "# Genesis\nIn the beginning.", mtimeMs: 1000 },
      "~$temp.docx": { content: "lock", mtimeMs: 1000 },
    })

    let persistedLink = makeLink()
    let currentTranslation = { fr: "Au commencement.", es: "En el principio." }

    const importOrReviseSource = vi.fn(async ({ relPath, existingFileId }: { relPath: string; bytes: Uint8Array; existingFileId?: string }) => [
      {
        fileId: existingFileId ?? "file-gen",
        fileName: relPath.endsWith(".md") ? "genesis.md" : relPath,
        revised: Boolean(existingFileId),
      },
    ])

    const exportTranslation = vi.fn(async ({ lane }: { lane: { lang: string } }) => {
      const text = currentTranslation[lane.lang as "fr" | "es"]
      if (!text) return null
      return { bytes: new TextEncoder().encode(text), ext: ".md" }
    })

    const lanes = [
      { lang: "fr", laneParam: "" },
      { lang: "es", laneParam: "es" },
    ]

    // Pass 1: initial import + multi-language write-back
    const pass1 = await runLocalFolderSyncPass(
      persistedLink,
      adapter,
      {
        importOrReviseSource,
        exportTranslation,
        saveLink: async (next) => { persistedLink = next },
        now: () => "2026-12-02T10:00:00.000Z",
      },
      { projectTargetLanes: lanes },
    )

    expect(pass1.stats.sourcesImported).toBe(1)
    expect(pass1.stats.sourcesRevised).toBe(0)
    expect(pass1.stats.translationsWritten).toBe(2)
    expect(pass1.stats.errors).toEqual([])
    expect(files.has("translations/genesis_fr.md")).toBe(true)
    expect(files.has("translations/genesis_es.md")).toBe(true)
    expect(new TextDecoder().decode(files.get("translations/genesis_fr.md")!.bytes)).toBe("Au commencement.")

    // Pass 2: nothing changed — skips source read AND skips disk write AND ignores translations/
    readSpy.mockClear()
    writeSpy.mockClear()
    importOrReviseSource.mockClear()

    const pass2 = await runLocalFolderSyncPass(
      persistedLink,
      adapter,
      {
        importOrReviseSource,
        exportTranslation,
        saveLink: async (next) => { persistedLink = next },
        now: () => "2026-12-02T10:01:00.000Z",
      },
      { projectTargetLanes: lanes },
    )

    expect(pass2.stats.sourcesSkipped).toBe(1)
    expect(pass2.stats.sourcesImported).toBe(0)
    expect(pass2.stats.sourcesRevised).toBe(0)
    expect(pass2.stats.translationsWritten).toBe(0)
    expect(pass2.stats.translationsSkipped).toBe(2)
    expect(readSpy).not.toHaveBeenCalled()
    expect(writeSpy).not.toHaveBeenCalled()
    expect(importOrReviseSource).not.toHaveBeenCalled()

    // Pass 3: source edited on disk + French translation updated
    files.set("books/genesis.md", {
      bytes: new TextEncoder().encode("# Genesis\nIn the beginning God created."),
      mtimeMs: 2000,
    })
    currentTranslation = { fr: "Au commencement, Dieu créa.", es: "En el principio." }

    const pass3 = await runLocalFolderSyncPass(
      persistedLink,
      adapter,
      {
        importOrReviseSource,
        exportTranslation,
        saveLink: async (next) => { persistedLink = next },
        now: () => "2026-12-02T10:02:00.000Z",
      },
      { projectTargetLanes: lanes },
    )

    expect(pass3.stats.sourcesRevised).toBe(1)
    expect(importOrReviseSource).toHaveBeenCalledWith(
      expect.objectContaining({ relPath: "books/genesis.md", existingFileId: "file-gen" }),
    )
    // Only French changed; Spanish skipped!
    expect(pass3.stats.translationsWritten).toBe(1)
    expect(pass3.stats.translationsSkipped).toBe(1)
    expect(new TextDecoder().decode(files.get("translations/genesis_fr.md")!.bytes)).toBe(
      "Au commencement, Dieu créa.",
    )
  })

  it("honors validatedOnly flag and custom nested output templates", async () => {
    const { adapter, files } = createMemoryAdapter({
      "ot/01GEN.usfm": { content: "\\id GEN\n\\c 1\n\\v 1 In the beginning", mtimeMs: 500 },
    })

    let persistedLink = makeLink({
      outputTemplate: "translations/{lang}/{dir}/{file}",
      validatedOnly: true,
    })

    const exportTranslation = vi.fn(async ({ validatedOnly }: { validatedOnly: boolean }) => {
      expect(validatedOnly).toBe(true)
      return { bytes: new TextEncoder().encode("\\id GEN\n\\c 1\n\\v 1 Validated"), ext: ".usfm" }
    })

    const res = await runLocalFolderSyncPass(
      persistedLink,
      adapter,
      {
        importOrReviseSource: async () => [{ fileId: "f-gen", fileName: "GEN", revised: false }],
        exportTranslation,
        saveLink: async (next) => { persistedLink = next },
      },
      { projectTargetLanes: [{ lang: "fr", laneParam: "" }] },
    )

    expect(res.stats.translationsWritten).toBe(1)
    expect(files.has("translations/fr/ot/01GEN.usfm")).toBe(true)
  })
  // QA walk on PR #2283: a template changed after linking to `books/{stem}{ext}`
  // points write-back at the tracked source itself. The pass must refuse and
  // leave the source bytes alone, whatever the UI let through.
  it("never writes a translation over a tracked source file", async () => {
    const source = "\\id GEN\n\\c 1\n\\v 1 In the beginning"
    const { adapter, files, writeSpy } = createMemoryAdapter({
      "books/genesis.usfm": { content: source, mtimeMs: 500 },
    })
    const link = makeLink({
      outputTemplate: "books/{stem}{ext}",
      fileMappings: {
        "books/genesis.usfm": {
          fileId: "f-gen",
          fileName: "Genesis",
          sourceExt: ".usfm",
          lastSourceSha256: "",
          lastSourceMtimeMs: 500,
          lastSourceSize: source.length,
          lastExportHashByLang: {},
          writtenOutputPaths: [],
          lastSyncedAt: "2026-12-01T00:00:00.000Z",
        },
      },
    })

    const res = await runLocalFolderSyncPass(
      link,
      adapter,
      {
        importOrReviseSource: async () => [{ fileId: "f-gen", fileName: "Genesis", revised: false }],
        exportTranslation: async () => ({ bytes: new TextEncoder().encode("\\id GEN\n\\v 1 Au commencement"), ext: ".usfm" }),
        saveLink: async () => {},
      },
      { projectTargetLanes: [{ lang: "fr", laneParam: "" }] },
    )

    expect(writeSpy).not.toHaveBeenCalled()
    expect(res.stats.translationsWritten).toBe(0)
    expect(res.stats.errors.join("\n")).toContain("books/genesis.usfm")
    expect(new TextDecoder().decode(files.get("books/genesis.usfm")!.bytes)).toBe(source)
  })

  it("re-exports only the revised file when writeBackRevisedOnly is set with skipWriteBack", async () => {
    const { adapter, files } = createMemoryAdapter({
      "books/a.usfm": { content: "\\id GEN\n\\v 1 Old layout", mtimeMs: 100 },
      "books/b.usfm": { content: "\\id EXO\n\\v 1 Untouched", mtimeMs: 100 },
    })
    let persistedLink = makeLink({
      fileMappings: {
        "books/a.usfm": {
          fileId: "file-a",
          fileName: "a.usfm",
          sourceExt: ".usfm",
          lastSourceSha256: "old-sha-a",
          lastSourceMtimeMs: 100,
          lastSourceSize: 20,
          lastExportHashByLang: { fr: "old-export-a" },
          writtenOutputPaths: ["translations/a_fr.usfm"],
          lastSyncedAt: "2026-12-01T00:00:00.000Z",
        },
        "books/b.usfm": {
          fileId: "file-b",
          fileName: "b.usfm",
          sourceExt: ".usfm",
          lastSourceSha256: "old-sha-b",
          lastSourceMtimeMs: 100,
          lastSourceSize: 21,
          lastExportHashByLang: { fr: "old-export-b" },
          writtenOutputPaths: ["translations/b_fr.usfm"],
          lastSyncedAt: "2026-12-01T00:00:00.000Z",
        },
      },
    })

    // Layout changed in books/a.usfm; books/b.usfm is unchanged.
    files.set("books/a.usfm", {
      bytes: new TextEncoder().encode("\\id GEN\n\\s1 New Heading\n\\v 1 Old layout"),
      mtimeMs: 200,
    })

    const exportedIds: string[] = []
    const res = await runLocalFolderSyncPass(
      persistedLink,
      adapter,
      {
        importOrReviseSource: async ({ existingFileId }) => [
          { fileId: existingFileId ?? "file-a", fileName: "a.usfm", revised: true },
        ],
        exportTranslation: async ({ fileId }) => {
          exportedIds.push(fileId)
          return {
            bytes: new TextEncoder().encode("\\id GEN\n\\s1 New Heading\n\\v 1 Traduit"),
            ext: ".usfm",
          }
        },
        saveLink: async (next) => { persistedLink = next },
      },
      {
        onlySourcePaths: ["books/a.usfm"],
        skipWriteBack: true,
        writeBackRevisedOnly: true,
        projectTargetLanes: [{ lang: "fr", laneParam: "" }],
      },
    )

    expect(res.stats.sourcesRevised).toBe(1)
    expect(res.stats.translationsWritten).toBe(1)
    expect(exportedIds).toEqual(["file-a"])
    expect(new TextDecoder().decode(files.get("translations/a_fr.usfm")!.bytes)).toContain("\\s1 New Heading")
    expect(files.has("translations/b_fr.usfm")).toBe(false)
  })
})
