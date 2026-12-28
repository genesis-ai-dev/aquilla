// AQU-3025. WHY: a checking guest often reads no English, and a refusal such as
// "wait 15 minutes" is what they must act on. The words come from the code the
// sync worker sends, so every code it sends needs words here.
import { afterEach, expect, it, vi } from "vitest"
import routeSource from "../../../sync-worker/src/checking/route.ts?raw"
import { KeyedError } from "@/lib/errors/localized-error"
import { checkingRequest } from "./api"

afterEach(() => vi.unstubAllGlobals())

async function keyFor(code?: string) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "English", code }, { status: 400 })))
  const error = await checkingRequest("/link/join").catch((caught: unknown) => caught)
  expect(error).toBeInstanceOf(KeyedError)
  return (error as KeyedError).messageKey
}

it("has its own words for every refusal code the worker sends", async () => {
  const codes = [...routeSource.matchAll(/(?:\d{3}, |code: )"([a-z_]+)"/g)].map((match) => match[1])
  expect(codes.length).toBeGreaterThan(8)
  const unavailable = await keyFor()
  for (const code of codes) expect(await keyFor(code), code).not.toBe(unavailable)
})
