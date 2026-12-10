/**
 * The Align styles model, as the migration calls it.
 *
 * In the app, Align styles goes through the chat proxy on a signed-in user's
 * credits. A migration is run by an operator, so it calls an OpenAI-compatible
 * endpoint directly with a key the operator sets in the environment:
 *
 *   ALIGN_LLM_API_KEY   required to use the model at all
 *   ALIGN_LLM_MODEL     required, e.g. the model the app's Align styles uses
 *   ALIGN_LLM_BASE_URL  optional, defaults to OpenRouter
 *
 * Every answer is kept on disk under the report folder, keyed by the exact
 * prompt. A dry run and the apply that follows it therefore place every cell
 * the same way, and a run that stops halfway does not pay for its answers twice.
 */

import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import type { IdmlRepairMessage } from "@/lib/idml/completion"
import type { AlignAsk } from "@/partner-integrations/biblica/codex-migration/align"

export interface AlignModelConfig {
  readonly baseUrl: string
  readonly apiKey: string
  readonly model: string
  readonly cacheDir: string
}

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1"
const RETRY_DELAYS_MS = [2_000, 8_000, 30_000] as const

/** The model named in the environment, or nothing when no key or model is set. */
export function alignModelFromEnvironment(cacheDir: string): AlignModelConfig | undefined {
  const apiKey = process.env.ALIGN_LLM_API_KEY?.trim()
  const model = process.env.ALIGN_LLM_MODEL?.trim()
  if (!apiKey || !model) return undefined
  return {
    apiKey,
    model,
    baseUrl: (process.env.ALIGN_LLM_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, ""),
    cacheDir,
  }
}

function cachePath(config: AlignModelConfig, messages: readonly IdmlRepairMessage[]): string {
  const key = createHash("sha256")
    .update(JSON.stringify({ model: config.model, messages }))
    .digest("hex")
  return path.join(config.cacheDir, `${key}.json`)
}

export function modelAsk(config: AlignModelConfig): AlignAsk {
  fs.mkdirSync(config.cacheDir, { recursive: true })
  return async (messages) => {
    const file = cachePath(config, messages)
    if (fs.existsSync(file)) {
      const cached = JSON.parse(fs.readFileSync(file, "utf8")) as { reply?: unknown }
      if (typeof cached.reply === "string") return cached.reply
    }
    let lastError = "no attempt was made"
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
      if (attempt > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt - 1]))
      }
      let response: Response
      try {
        response = await fetch(`${config.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
          body: JSON.stringify({ model: config.model, messages, temperature: 0, max_tokens: 8192 }),
        })
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
        continue
      }
      if (response.status === 429 || response.status >= 500) {
        lastError = `HTTP ${response.status}`
        continue
      }
      if (!response.ok) {
        throw new Error(`Align styles model refused the request: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`)
      }
      const body = await response.json() as { choices?: { message?: { content?: unknown } }[] }
      const reply = body.choices?.[0]?.message?.content
      if (typeof reply !== "string" || !reply.trim()) {
        lastError = "the model returned no text"
        continue
      }
      fs.writeFileSync(file, JSON.stringify({ model: config.model, reply }))
      return reply
    }
    throw new Error(`Align styles model did not answer: ${lastError}`)
  }
}
