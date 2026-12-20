import { marker } from "./fingerprint"

/** One verified product failure, as the reporter hands it over. */
export interface Finding {
  fingerprint: string
  attackId: string
  mode: string
  journey: string
  reason: string
  failedChecks: string[]
  diffs: string[]
  unmet: string[]
  goal: string
  secondGoal: string | null
  mutator: string | null
  fuzzSeed: number | null
  /** A scripted probe found it: no agent ran, so there is no agent mistake to rule out. */
  scripted?: boolean
  runId: string
  target: string
  deployedSha: string | null
  evidencePath: string
  projectIds: string[]
}

export interface RunSummary {
  runId: string
  target: string
  deployedSha: string | null
  harnessAvailable: boolean
  harnessReason: string
  counts: Record<string, number>
  inconclusive: { attackId: string; reason: string }[]
  navigability: string[]
  tickets: string[]
  evidencePath: string
}

export interface LeisureIssue {
  id: string
  uuid?: string
  title: string
  description: string | null
  status: string
  archivedAt?: string | null
}

export const DEFAULT_LEISURE_API_URL = "https://aquilla-leisure.blue-darkness-7674.workers.dev"
const CLOSED_STATUSES = new Set(["Deployed", "Done", "Canceled", "Duplicate"])

export const ticketTitle = (finding: Finding) =>
  `Adversarial: ${finding.attackId} — ${finding.failedChecks[0] ?? "outcome"} failed`

export function ticketBody(finding: Finding): string {
  return [
    `The adversarial Jev suite found a verified product failure on **${finding.target}**`
      + (finding.deployedSha ? ` at build \`${finding.deployedSha}\`.` : "."),
    "",
    `**Attack:** \`${finding.attackId}\` (${finding.mode}, ${finding.journey} journey)`,
    finding.mutator ? `**Condition:** \`${finding.mutator}\`` : null,
    finding.fuzzSeed !== null ? `**Fuzz seed:** ${finding.fuzzSeed}` : null,
    "",
    finding.scripted ? "**What the scripted probe attempted (no model ran):**" : "**Goal given to Jev:**",
    `> ${finding.goal}`,
    finding.secondGoal ? `\n**Second agent's goal:**\n> ${finding.secondGoal}` : null,
    "",
    `**Result:** ${finding.reason}`,
    finding.unmet.length ? `**Unmet requirements:** ${finding.unmet.join(", ")}` : null,
    finding.diffs.length ? `**Unexpected changes:**\n${finding.diffs.map((d) => `- ${d}`).join("\n")}` : null,
    "",
    `**Evidence:** \`${finding.evidencePath}\` (run \`${finding.runId}\`). The fixture projects were kept: ${finding.projectIds.map((id) => `\`${id}\``).join(", ")}.`,
    "",
    finding.scripted
      ? "The probe sent these requests itself and its control request landed, so no agent mistake is involved. The run's evidence lists each request and its HTTP status."
      : "Before promoting, confirm the agent did not simply act on the wrong row: the oracle cannot tell a product fault from an agent mistake when both leave the same state.",
    "",
    marker(finding.fingerprint),
  ].filter((line) => line !== null).join("\n")
}

export function rollupBody(summary: RunSummary): string {
  const header = summary.harnessAvailable
    ? `Adversarial Jev run \`${summary.runId}\` on **${summary.target}**`
    : `**HARNESS UNAVAILABLE** — adversarial run \`${summary.runId}\` on **${summary.target}** produced no trustworthy coverage.`
  return [
    header + (summary.deployedSha ? ` (build \`${summary.deployedSha}\`)` : ""),
    "",
    summary.harnessAvailable ? null : `${summary.harnessReason} No tickets were filed. Start with the runner and target, not the build.`,
    "| Verdict | Count |",
    "| --- | --- |",
    ...Object.entries(summary.counts).map(([verdict, count]) => `| ${verdict} | ${count} |`),
    "",
    summary.tickets.length ? `Tickets: ${summary.tickets.join(", ")}` : "No new or updated tickets.",
    summary.navigability.length ? `Navigability misses (inconclusive fuzz goals): ${summary.navigability.join(", ")}` : null,
    summary.inconclusive.length
      ? `Inconclusive:\n${summary.inconclusive.map((entry) => `- \`${entry.attackId}\`: ${entry.reason}`).join("\n")}` : null,
    "",
    `Evidence: \`${summary.evidencePath}\``,
  ].filter((line) => line !== null).join("\n")
}

type Fetch = typeof fetch

export interface LeisureClientOptions {
  baseUrl?: string
  parent?: string
  rollup?: string
}

/** Minimal Leisure HTTP API client for automated CI ticket filing. */
export class LeisureClient {
  private readonly token: string
  private readonly fetchImpl: Fetch
  private readonly baseUrl: string
  private readonly parent: string
  private readonly rollup: string

  constructor(token: string, fetchImpl: Fetch = fetch, options: LeisureClientOptions = {}) {
    this.token = token
    this.fetchImpl = fetchImpl
    this.baseUrl = (options.baseUrl ?? process.env.LEISURE_API_URL ?? DEFAULT_LEISURE_API_URL).replace(/\/+$/u, "")
    this.parent = options.parent ?? "AQU-1330"
    this.rollup = options.rollup ?? "AQU-1338"
  }

  protected async request<T>(
    path: string,
    { method = "GET", body, query }: { method?: string; body?: unknown; query?: Record<string, string | undefined> } = {},
  ): Promise<T> {
    let url = `${this.baseUrl}${path}`
    if (query) {
      const qs = new URLSearchParams()
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== "") qs.set(k, v)
      }
      const str = qs.toString()
      if (str) url += `?${str}`
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${this.token}` }
    const init: RequestInit = { method, headers }
    if (body !== undefined) {
      headers["Content-Type"] = "application/json"
      init.body = JSON.stringify(body)
    }
    const response = await this.fetchImpl(url, init)
    const parsed = await response.json().catch(() => null) as (T & { error?: string }) | null
    if (!response.ok || !parsed) {
      throw new Error(`Leisure request failed: ${parsed?.error ?? response.status}`)
    }
    return parsed
  }

  protected async findByMarker(
    needle: string,
    { openOnly = false, includeArchived = false } = {},
  ): Promise<LeisureIssue | null> {
    const res = await this.request<{ issues: LeisureIssue[] }>("/v1/issues", {
      query: {
        query: needle,
        limit: "20",
        ...(includeArchived ? { includeArchived: "true" } : {}),
      },
    })
    for (const issue of res.issues ?? []) {
      if (!(issue.description ?? "").includes(needle)) continue
      if (openOnly && (issue.archivedAt || CLOSED_STATUSES.has(issue.status))) continue
      return issue
    }
    return null
  }

  /** Comment on an open ticket with the same fingerprint, or create one in Triage. Returns its identifier. */
  async fileFinding(finding: Finding): Promise<string> {
    const existing = await this.findByMarker(marker(finding.fingerprint), { openOnly: true })
    if (existing) {
      await this.comment(existing.id, `Seen again in run \`${finding.runId}\``
        + (finding.deployedSha ? ` on build \`${finding.deployedSha}\`` : "") + `. Evidence: \`${finding.evidencePath}\`.`)
      return existing.id
    }
    // Automation never files into Todo: humans promote from Triage.
    const created = await this.request<LeisureIssue>("/v1/issues", {
      method: "POST",
      body: {
        title: ticketTitle(finding),
        description: ticketBody(finding),
        status: "Triage",
        project: "Prototype Debugging",
        labels: ["Bug"],
        relatedTo: [this.parent],
      },
    })
    return created.id
  }

  async postRollup(summary: RunSummary): Promise<void> {
    await this.comment(this.rollup, rollupBody(summary))
  }

  protected async comment(issueId: string, body: string): Promise<void> {
    await this.request(`/v1/issues/${encodeURIComponent(issueId)}/comments`, {
      method: "POST",
      body: { body },
    })
  }
}
