// Posts a completed GitHub Check Run for a risk gate (success when the gate
// automatically clears the hold, neutral when the PR simply needs a person to
// review and add `release:approved`, failure when a real test/build error
// occurred). Using Check Runs lets "needs a person" appear as its own neutral
// status rather than a red X while `passedGates` in release-plan-walk.mjs
// still lifts a hold ONLY on `conclusion === "success"`.
//
// Usage:
//   GITHUB_TOKEN=… node scripts/release-risk-check.mjs \
//     --name <check-name> --sha <head-sha> --conclusion <success|neutral|failure> \
//     --title <title> [--summary <summary>]
import { pathToFileURL } from "node:url"

const REPO = "genesis-ai-dev/aquilla"
export const CHECK_CONCLUSIONS = new Set(["success", "neutral", "failure"])

export function buildCheckRunPayload({ name, headSha, conclusion, title, summary = "" }) {
  if (!name || typeof name !== "string") throw new Error("check run name is required")
  if (!headSha || !/^[0-9a-f]{7,40}$/i.test(headSha)) throw new Error(`invalid headSha: ${headSha}`)
  if (!CHECK_CONCLUSIONS.has(conclusion)) throw new Error(`invalid conclusion: ${conclusion}`)
  if (!title || typeof title !== "string") throw new Error("check run title is required")
  return {
    name,
    head_sha: headSha,
    status: "completed",
    conclusion,
    output: {
      title: title.slice(0, 255),
      summary: (summary || title).slice(0, 65000),
    },
  }
}

export async function postCheckRun(params, { repo = REPO, token, fetchImpl = fetch }) {
  if (!token) throw new Error("GITHUB_TOKEN is required to post a check run")
  const payload = buildCheckRunPayload(params)
  const response = await fetchImpl(`https://api.github.com/repos/${repo}/check-runs`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  })
  if (!response.ok) {
    const body = await response.text().catch(() => "")
    throw new Error(`GitHub POST /repos/${repo}/check-runs failed: HTTP ${response.status} ${body.slice(0, 200)}`)
  }
  return response.json()
}

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i]
    const value = argv[i + 1]
    if (!flag?.startsWith("--") || value === undefined) throw new Error(`unexpected argument: ${flag}`)
    out[flag.slice(2)] = value
  }
  return out
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const result = await postCheckRun(
    {
      name: args.name,
      headSha: args.sha,
      conclusion: args.conclusion,
      title: args.title,
      summary: args.summary ?? "",
    },
    { token: process.env.GITHUB_TOKEN },
  )
  console.log(JSON.stringify({ id: result?.id, name: args.name, conclusion: args.conclusion, sha: args.sha }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
