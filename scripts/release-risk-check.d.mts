export const CHECK_CONCLUSIONS: Set<string>

export interface CheckRunParams {
  name: string
  headSha: string
  conclusion: "success" | "neutral" | "failure"
  title: string
  summary?: string
}

export interface CheckRunPayload {
  name: string
  head_sha: string
  status: "completed"
  conclusion: "success" | "neutral" | "failure"
  output: { title: string; summary: string }
}

export function buildCheckRunPayload(params: CheckRunParams): CheckRunPayload

export function postCheckRun(
  params: CheckRunParams,
  opts: { repo?: string; token?: string; fetchImpl?: typeof fetch },
): Promise<unknown>
