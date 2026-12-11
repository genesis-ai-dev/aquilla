import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Bot, MessageSquare, Search } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { AppTooltip } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { shortModelLabel } from "@/lib/admin/model-label"
import {
  getAdminProjectModels,
  setAdminProjectModel,
  type AdminProjectModel,
  type ProjectModelRole,
} from "@/lib/frontier/admin-project-models"

/** How many search matches to show: enough to find a project, not the whole platform. */
const MAX_MATCHES = 8

const ROLES: { role: ProjectModelRole; label: string; icon: typeof Bot; hint: string }[] = [
  {
    role: "chatModel",
    label: "Chat",
    icon: MessageSquare,
    hint: "Drafting, smart edits, transcript cleanup and any other chat request this project makes with the default model.",
  },
  {
    role: "agentModel",
    label: "Agent",
    icon: Bot,
    hint: "The translation agent, its draft tool, and the brief summary for this project.",
  },
]

/**
 * Per-project model pins. Each project shows one row of model chips per role;
 * clicking a chip saves that pin at once, and "Platform default" clears it.
 * Pinned projects are always listed; the search box finds any other project.
 *
 * Pins share the platform_settings row with the settings form around this
 * component, so every save reports the row's new version through
 * `onVersionChange` and the form's own save keeps working.
 */
export function ProjectModelsEditor({
  jwt,
  allowedModels,
  chatDefault,
  agentDefault,
  onVersionChange,
}: {
  jwt: string
  /** The SAVED allowed list: the server rejects a pin outside it. */
  allowedModels: string[]
  chatDefault: string
  agentDefault: string
  onVersionChange: (version: number) => void
}) {
  const [projects, setProjects] = useState<AdminProjectModel[] | null>(null)
  const [query, setQuery] = useState("")
  const [error, setError] = useState<string | null>(null)
  /** `${projectId}:${role}` of the save in flight, so only that row dims. */
  const [saving, setSaving] = useState<string | null>(null)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    getAdminProjectModels(jwt)
      .then((d) => {
        if (aliveRef.current) setProjects(d.projects)
      })
      .catch((err: unknown) => {
        if (aliveRef.current) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      aliveRef.current = false
    }
  }, [jwt])

  const pin = useCallback(
    async (project: AdminProjectModel, role: ProjectModelRole, model: string | null) => {
      if (project[role] === model) return
      setSaving(`${project.id}:${role}`)
      setError(null)
      try {
        const saved = await setAdminProjectModel(jwt, project.id, role, model)
        if (!aliveRef.current) return
        setProjects(
          (prev) =>
            prev?.map((p) =>
              p.id === saved.projectId
                ? { ...p, chatModel: saved.chatModel, agentModel: saved.agentModel }
                : p,
            ) ?? prev,
        )
        onVersionChange(saved.version)
      } catch (err) {
        if (aliveRef.current) setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (aliveRef.current) setSaving(null)
      }
    },
    [jwt, onVersionChange],
  )

  const { pinned, matches, moreMatches, pinnedMatch } = useMemo(() => {
    const all = projects ?? []
    const isPinned = (p: AdminProjectModel) => p.chatModel != null || p.agentModel != null
    const q = query.trim().toLowerCase()
    const hit = (p: AdminProjectModel) =>
      p.name.toLowerCase().includes(q) || (p.orgName ?? "").toLowerCase().includes(q)
    const found = q ? all.filter((p) => !isPinned(p) && hit(p)) : []
    const pinnedProjects = all.filter(isPinned)
    return {
      pinned: pinnedProjects,
      matches: found.slice(0, MAX_MATCHES),
      moreMatches: Math.max(0, found.length - MAX_MATCHES),
      // The project just pinned moves to the list below; saying "no match"
      // for the name the admin is still looking at would read as a failure.
      pinnedMatch: q !== "" && pinnedProjects.some(hit),
    }
  }, [projects, query])

  if (!projects && !error) {
    return <p className="text-xs text-muted-foreground">Loading projects…</p>
  }

  const defaults: Record<ProjectModelRole, string> = { chatModel: chatDefault, agentModel: agentDefault }
  const searching = query.trim() !== ""

  const renderProject = (project: AdminProjectModel) => (
    <li key={project.id} className="space-y-2 px-3 py-2.5" data-testid={`project-models-${project.id}`}>
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <span className="truncate font-medium text-foreground">{project.name || project.id}</span>
        {project.orgName && <span className="truncate text-xs text-muted-foreground">{project.orgName}</span>}
        {project.archived && (
          <Badge variant="soft" className="shrink-0">
            Archived
          </Badge>
        )}
      </div>
      {ROLES.map(({ role, label, icon: Icon, hint }) => {
        const current = project[role]
        // A pin outside today's list (the list was changed by env) still shows,
        // so the admin can see it and move off it.
        const options = current && !allowedModels.includes(current) ? [...allowedModels, current] : allowedModels
        const busy = saving === `${project.id}:${role}`
        return (
          <div
            key={role}
            role="group"
            aria-label={`${label} model for ${project.name || project.id}`}
            className={cn("flex flex-wrap items-center gap-1.5", busy && "opacity-60")}
          >
            <AppTooltip content={hint}>
              <span className="inline-flex w-14 shrink-0 items-center gap-1 text-xs text-muted-foreground">
                <Icon className="size-3" />
                {label}
              </span>
            </AppTooltip>
            <ModelChip
              active={current == null}
              disabled={busy}
              onClick={() => void pin(project, role, null)}
              title={`Use the platform ${label.toLowerCase()} model (${defaults[role]})`}
            >
              Platform default
            </ModelChip>
            {options.map((model) => (
              <ModelChip
                key={model}
                active={current === model}
                disabled={busy}
                onClick={() => void pin(project, role, model)}
                title={model}
                mono
              >
                {shortModelLabel(model, options)}
              </ModelChip>
            ))}
          </div>
        )
      })}
    </li>
  )

  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find a project to pin"
          aria-label="Find a project to pin"
          className="pl-8"
        />
      </div>

      {error && <p className="text-xs text-destructive">{error}</p>}

      {searching && (
        <>
          {matches.length > 0 ? (
            <ul className="divide-y rounded-lg border" aria-label="Matching projects">
              {matches.map(renderProject)}
            </ul>
          ) : (
            !pinnedMatch && (
              <p className="text-xs text-muted-foreground">No unpinned project matches “{query.trim()}”.</p>
            )
          )}
          {moreMatches > 0 && (
            <p className="text-xs text-muted-foreground">
              {moreMatches} more {moreMatches === 1 ? "project matches" : "projects match"}. Keep typing to narrow it down.
            </p>
          )}
        </>
      )}

      {pinned.length > 0 ? (
        <div className="space-y-1.5">
          <h3 className="text-xs font-medium text-muted-foreground">Pinned projects</h3>
          <ul className="divide-y rounded-lg border" aria-label="Pinned projects">
            {pinned.map(renderProject)}
          </ul>
        </div>
      ) : (
        !searching && (
          <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            No project is pinned. Every project uses the platform models above.
          </p>
        )
      )}
    </div>
  )
}

function ModelChip({
  active,
  disabled,
  onClick,
  title,
  mono,
  children,
}: {
  active: boolean
  disabled: boolean
  onClick: () => void
  title: string
  mono?: boolean
  children: React.ReactNode
}) {
  return (
    <AppTooltip content={title}>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-pressed={active}
        className={cn(
          "inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors",
          mono && "font-mono",
          active
            ? "border-transparent bg-primary text-primary-foreground"
            : "border-input text-muted-foreground hover:text-foreground",
        )}
      >
        {children}
      </button>
    </AppTooltip>
  )
}
