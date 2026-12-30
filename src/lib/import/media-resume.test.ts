// AQU-2837 review: resume never worked for a film imported as a new file,
// because each pick made a new project file and the resume record was keyed
// on it. The record is now keyed on the project and the picked file, and an
// import carries on into the earlier pick's project file.
import { afterEach, describe, expect, it, vi } from "vitest"
import { createMediaFileCommit, mediaResumeTag } from "../import"
import { idbUploadResumeStore, purgeUploadResumeStore, uploadResumeKey } from "../audio/upload-resume"

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await purgeUploadResumeStore()
})

/** A media element whose length reads as 2 s. */
function stubDuration() {
  const createElement = document.createElement.bind(document)
  vi.spyOn(document, "createElement").mockImplementation((tag, options) => {
    const element = createElement(tag, options)
    if (tag === "audio" || tag === "video") {
      Object.defineProperty(element, "duration", { value: 2 })
      Object.defineProperty(element, "src", {
        set() {
          queueMicrotask(() => element.dispatchEvent(new Event("loadedmetadata")))
        },
      })
    }
    return element
  })
}

const film = () => new File(["film bytes"], "Episode 1.mp3", { type: "audio/mpeg", lastModified: 1_700_000_000_000 })

/** What the earlier pick's upload left: its project file and the lines it was making. */
async function keepEarlierUpload(file: File, fileId: string) {
  await idbUploadResumeStore.put({
    key: uploadResumeKey("p1", file),
    projectId: "p1", fileId, audioId: "audio-earlier", ext: "mp3", uploadId: "up-1", partSize: 4,
    parts: [{ partNumber: 1, etag: "e1" }], name: file.name, size: file.size, lastModified: file.lastModified,
    savedAt: Date.now(),
    tag: mediaResumeTag([{ cellId: "any", startMs: 0, endMs: 2000 }], false),
  })
}

function recordRequests(answer?: (url: string, body: Record<string, unknown>) => Response | null) {
  const posts: Array<{ url: string; body: Record<string, unknown> }> = []
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const body = init.method === "POST" ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
    if (init.method === "POST") posts.push({ url: String(url), body })
    return answer?.(String(url), body) ?? Response.json({ accepted: 1 })
  }))
  return posts
}

describe("picking a file whose upload stopped (AQU-2837)", () => {
  it("carries on into the earlier pick's project file, with the same lines", async () => {
    stubDuration()
    const posts = recordRequests()
    const file = film()
    await keepEarlierUpload(file, "0198abc1-2345-7def-89ab-0123456789ab")

    const result = await createMediaFileCommit(file, "audio", { projectId: "p1", author: "dev", getToken: async () => "token" })()

    expect(result.id).toBe("0198abc1-2345-7def-89ab-0123456789ab")
    const staged = posts.find((p) => p.body.file)!
    expect(staged.body.fileId).toBe("0198abc1-2345-7def-89ab-0123456789ab")
    expect(posts.at(-1)!.body.fileId).toBe("0198abc1-2345-7def-89ab-0123456789ab")
  })

  it("sends the very same import each time for one project file (the server keeps one)", async () => {
    stubDuration()
    const first = recordRequests()
    const file = film()
    await keepEarlierUpload(file, "0198abc1-2345-7def-89ab-0123456789ab")
    await createMediaFileCommit(file, "audio", { projectId: "p1", author: "dev", getToken: async () => "token" })()
    const ids = (posts: typeof first) => {
      const staged = posts.find((p) => p.body.file)!.body as { file: { id: string }; cells?: Array<{ id: string; cellId: string }>; units?: Array<{ cellId?: string }> }
      return { file: staged.file.id, attachments: (posts.at(-1)!.body.attachments as Array<{ cellId: string }>).map((a) => a.cellId) }
    }
    const once = ids(first)

    vi.unstubAllGlobals()
    const second = recordRequests()
    await keepEarlierUpload(file, "0198abc1-2345-7def-89ab-0123456789ab")
    await createMediaFileCommit(file, "audio", { projectId: "p1", author: "dev", getToken: async () => "token" })()
    expect(ids(second)).toEqual(once)
  })

  it("starts over as a new file when the earlier one is gone (the server refuses its lines)", async () => {
    stubDuration()
    const earlier = "0198abc1-2345-7def-89ab-0123456789ab"
    const posts = recordRequests((_url, body) =>
      body.fileId === earlier && Array.isArray(body.attachments)
        ? new Response("media attachment refers to a cell outside this file", { status: 409 })
        : null)
    const file = film()
    await keepEarlierUpload(file, earlier)

    const result = await createMediaFileCommit(file, "audio", { projectId: "p1", author: "dev", getToken: async () => "token" })()

    expect(result.id).not.toBe(earlier)
    expect(posts.filter((p) => p.body.file).map((p) => p.body.fileId)).toEqual([earlier, result.id])
    expect(await idbUploadResumeStore.get(uploadResumeKey("p1", file))).toBeNull()
  })

  it("a pick that would make other lines is a new file", async () => {
    stubDuration()
    const posts = recordRequests()
    const file = film()
    await keepEarlierUpload(file, "0198abc1-2345-7def-89ab-0123456789ab")
    await idbUploadResumeStore.put({ ...(await idbUploadResumeStore.get(uploadResumeKey("p1", file)))!, tag: "media:text:other" })

    const result = await createMediaFileCommit(file, "audio", { projectId: "p1", author: "dev", getToken: async () => "token" })()

    expect(result.id).not.toBe("0198abc1-2345-7def-89ab-0123456789ab")
    expect(posts.find((p) => p.body.file)!.body.fileId).toBe(result.id)
  })
})
