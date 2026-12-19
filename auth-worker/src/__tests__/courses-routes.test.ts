import { env } from "cloudflare:test"
import { describe, it, expect } from "vitest"
import app from "../index"
import { seedUser, jwtFor, authHeader } from "./helpers/db"
import { ALL_COURSE_LESSON_IDS, COURSE_TRACKS } from "../lib/courses-catalog"

interface CourseProgressResponse {
  version: number
  account: { id: string; username: string; displayName: string }
  lessons: Record<
    string,
    {
      videoWatched: boolean
      videoWatchedAt?: string
      quizPassed: boolean
      quizPassedAt?: string
      completed: boolean
      completedAt?: string
    }
  >
  certificates: Array<{
    id: string
    scope: string
    title: string
    badgeName: string
    isMastery: boolean
    recipientName: string
    issuedAt: string
    issuer: { name: string; url: string }
  }>
  newlyIssued?: Array<{
    id: string
    scope: string
    title: string
    badgeName: string
    isMastery: boolean
    recipientName: string
    issuedAt: string
  }>
}

async function getProgress(token: string): Promise<Response> {
  return app.request(
    "/api/v2/courses/progress",
    { method: "GET", headers: authHeader(token) },
    env,
  )
}

async function recordProgress(
  token: string,
  lessonId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return app.request(
    `/api/v2/courses/progress/${lessonId}`,
    { method: "POST", headers: authHeader(token), body: JSON.stringify(body) },
    env,
  )
}

describe("Aquilla Courseware routes (/api/v2/courses/*)", () => {
  it("requires authentication for progress reads and writes", async () => {
    const getRes = await app.request("/api/v2/courses/progress", { method: "GET" }, env)
    expect(getRes.status).toBe(401)

    const postRes = await app.request(
      "/api/v2/courses/progress/translate-a-verse",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoWatched: true }),
      },
      env,
    )
    expect(postRes.status).toBe(401)
  })

  it("rejects unknown lesson IDs and empty/invalid milestone payloads", async () => {
    await seedUser(1, "translator_a")
    const token = await jwtFor("translator_a")

    const unknownRes = await recordProgress(token, "not-a-real-lesson", {
      videoWatched: true,
    })
    expect(unknownRes.status).toBe(400)

    const emptyRes = await recordProgress(token, "translate-a-verse", {})
    expect(emptyRes.status).toBe(400)

    const falseRes = await recordProgress(token, "translate-a-verse", {
      videoWatched: false,
    })
    expect(falseRes.status).toBe(400)
  })

  it("requires BOTH videoWatched and quizPassed to mark a lesson complete", async () => {
    await seedUser(1, "maria")
    const token = await jwtFor("maria")

    // Start empty
    const initRes = await getProgress(token)
    expect(initRes.status).toBe(200)
    const init = (await initRes.json()) as CourseProgressResponse
    expect(init.account).toEqual({
      id: "1",
      username: "maria",
      displayName: "maria",
    })
    expect(init.lessons).toEqual({})
    expect(init.certificates).toEqual([])

    // Video watched only -> NOT complete
    const watchRes = await recordProgress(token, "translate-a-verse", {
      videoWatched: true,
    })
    expect(watchRes.status).toBe(200)
    const afterWatch = (await watchRes.json()) as CourseProgressResponse
    expect(afterWatch.lessons["translate-a-verse"]).toMatchObject({
      videoWatched: true,
      quizPassed: false,
      completed: false,
    })
    expect(afterWatch.lessons["translate-a-verse"]?.videoWatchedAt).toBeTruthy()
    expect(afterWatch.lessons["translate-a-verse"]?.completedAt).toBeUndefined()

    // Quiz passed -> NOW complete, preserving original videoWatchedAt
    const quizRes = await recordProgress(token, "translate-a-verse", {
      quizPassed: true,
    })
    expect(quizRes.status).toBe(200)
    const afterQuiz = (await quizRes.json()) as CourseProgressResponse
    expect(afterQuiz.lessons["translate-a-verse"]).toMatchObject({
      videoWatched: true,
      quizPassed: true,
      completed: true,
    })
    expect(afterQuiz.lessons["translate-a-verse"]?.videoWatchedAt).toBe(
      afterWatch.lessons["translate-a-verse"]?.videoWatchedAt,
    )
    expect(afterQuiz.lessons["translate-a-verse"]?.completedAt).toBeTruthy()
  })

  it("mints track certificate when all track lessons complete, uses display_name when set, and verifies publicly", async () => {
    await seedUser(2, "elena")
    await env.AQUILLA_PG.prepare("UPDATE users SET display_name = ? WHERE id = ?")
      .bind("Elena Vasquez", 2)
      .run()
    const token = await jwtFor("elena")

    // /api/v2/auth/me exposes display_name as well
    const meRes = await app.request(
      "/api/v2/auth/me",
      { method: "GET", headers: authHeader(token) },
      env,
    )
    expect(meRes.status).toBe(200)
    const me = (await meRes.json()) as { display_name: string | null }
    expect(me.display_name).toBe("Elena Vasquez")

    const audioTrack = COURSE_TRACKS.find((t) => t.slug === "audio-and-media")!
    expect(audioTrack.lessons).toHaveLength(3)

    // Complete first two lessons -> no cert yet
    for (const lessonId of audioTrack.lessons.slice(0, 2)) {
      const res = await recordProgress(token, lessonId, {
        videoWatched: true,
        quizPassed: true,
      })
      const data = (await res.json()) as CourseProgressResponse
      expect(data.certificates).toHaveLength(0)
      expect(data.newlyIssued).toEqual([])
    }

    // Watch third lesson only -> still no cert
    const partialRes = await recordProgress(token, audioTrack.lessons[2]!, {
      videoWatched: true,
    })
    const partial = (await partialRes.json()) as CourseProgressResponse
    expect(partial.certificates).toHaveLength(0)

    // Pass quiz on third lesson -> mints Audio & Media certificate
    const finalRes = await recordProgress(token, audioTrack.lessons[2]!, {
      quizPassed: true,
    })
    const final = (await finalRes.json()) as CourseProgressResponse
    expect(final.newlyIssued).toHaveLength(1)
    expect(final.certificates).toHaveLength(1)

    const cert = final.certificates[0]!
    expect(cert.id).toMatch(/^FRD-\d{4}-[23456789A-HJ-NP-Z]{8}$/)
    expect(cert.scope).toBe("audio-and-media")
    expect(cert.title).toBe("Audio & Media")
    expect(cert.badgeName).toBe("Audio Producer")
    expect(cert.isMastery).toBe(false)
    expect(cert.recipientName).toBe("Elena Vasquez")
    expect(cert.issuer.name).toBe("Frontier R&D")

    // Re-submitting is idempotent and does not mint a duplicate certificate
    const repeatRes = await recordProgress(token, audioTrack.lessons[2]!, {
      videoWatched: true,
      quizPassed: true,
    })
    const repeat = (await repeatRes.json()) as CourseProgressResponse
    expect(repeat.newlyIssued).toEqual([])
    expect(repeat.certificates).toHaveLength(1)
    expect(repeat.certificates[0]!.id).toBe(cert.id)

    // Public verification endpoint succeeds without auth and leaks no email/user_id
    const verifyRes = await app.request(
      `/api/v2/courses/certificates/${cert.id.toLowerCase()}`,
      { method: "GET" },
      env,
    )
    expect(verifyRes.status).toBe(200)
    const verified = (await verifyRes.json()) as {
      verified: boolean
      certificate: Record<string, unknown>
    }
    expect(verified.verified).toBe(true)
    expect(verified.certificate.id).toBe(cert.id)
    expect(verified.certificate.recipientName).toBe("Elena Vasquez")
    expect(verified.certificate).not.toHaveProperty("email")
    expect(verified.certificate).not.toHaveProperty("user_id")

    // Unknown or malformed IDs return 404
    const missingRes = await app.request(
      "/api/v2/courses/certificates/FRD-2026-ZZZZZZZZ",
      { method: "GET" },
      env,
    )
    expect(missingRes.status).toBe(404)

    const badRes = await app.request(
      "/api/v2/courses/certificates/not-valid",
      { method: "GET" },
      env,
    )
    expect(badRes.status).toBe(404)
  })

  it("mints Aquilla Mastery ('all') once all 24 lessons across all 4 tracks are completed", async () => {
    await seedUser(3, "master_user")
    const token = await jwtFor("master_user")

    let lastData: CourseProgressResponse | null = null
    for (const lessonId of ALL_COURSE_LESSON_IDS) {
      const res = await recordProgress(token, lessonId, {
        videoWatched: true,
        quizPassed: true,
      })
      expect(res.status).toBe(200)
      lastData = (await res.json()) as CourseProgressResponse
    }

    expect(lastData).not.toBeNull()
    expect(lastData!.certificates).toHaveLength(5) // 4 tracks + Aquilla Mastery
    const mastery = lastData!.certificates.find((c) => c.scope === "all")
    expect(mastery).toBeDefined()
    expect(mastery!.title).toBe("Aquilla Mastery")
    expect(mastery!.isMastery).toBe(true)
    expect(mastery!.recipientName).toBe("master_user")
    // Final lesson completion minted both the 4th track cert and Aquilla Mastery
    expect(lastData!.newlyIssued?.map((c) => c.scope).sort()).toEqual([
      "all",
      "org-and-project-admin",
    ])
  })
})
