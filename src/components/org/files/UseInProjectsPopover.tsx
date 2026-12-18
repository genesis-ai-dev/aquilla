import { useState } from "react"
import { Plus } from "lucide-react"
import type {
  OrgFileNodeDto,
  OrgFileProjectDto,
} from "../../../../shared/org-files"
import { Checkbox } from "@/components/ui/checkbox"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useT } from "@/lib/i18n/I18nProvider"
import { ProjectChip } from "./ProjectChip"

function truncateOriginName(name: string): string {
  return name.length > 14 ? `${name.slice(0, 13)}\u2026` : name
}

export function UseInProjectsPopover({
  node,
  ancestors,
  projects,
  wasDragged,
  onToggleProject,
}: {
  node: OrgFileNodeDto
  ancestors: readonly OrgFileNodeDto[]
  projects: readonly OrgFileProjectDto[]
  wasDragged: () => boolean
  onToggleProject: (nodeId: string, projectId: string, enabled: boolean) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const projectsById = new Map(projects.map((p) => [p.id, p]))
  const directProjects = node.uses
    .map((pid) => projectsById.get(pid))
    .filter((p): p is OrgFileProjectDto => p != null)
  const shownChips = directProjects.slice(0, 5)
  const projectListText =
    directProjects.length > 0
      ? directProjects.map((p) => p.name).join(", ")
      : t("org.files.noneAddedHere")

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next && wasDragged()) return
        setOpen(next)
      }}
    >
      <PopoverTrigger
        aria-label={t("org.files.projectsUsing", {
          name: node.name,
          projects: projectListText,
        })}
        onClick={(event) => {
          event.stopPropagation()
          if (wasDragged()) {
            event.preventDefault()
          }
        }}
        className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded px-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {shownChips.map((project) => (
          <ProjectChip key={project.id} project={project} />
        ))}
        <span
          aria-hidden="true"
          className="inline-flex size-7 items-center justify-center text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Plus className="size-4" />
        </span>
      </PopoverTrigger>

      <PopoverContent
        align="end"
        data-nodrag="1"
        className="w-75 gap-1 border border-border p-2 shadow-lg"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="px-2 pt-1 pb-1.5 text-sm font-medium text-foreground">
          {t("org.files.useInProjects")}
        </div>

        {projects.length === 0 ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            {t("org.files.noProjects")}
          </p>
        ) : (
          <div className="flex flex-col">
            {projects.map((project) => {
              const inheritedFrom = ancestors.find((a) =>
                a.uses.includes(project.id),
              )
              const isInherited = Boolean(inheritedFrom)
              const isDirect = node.uses.includes(project.id)
              return (
                <label
                  key={project.id}
                  className="flex min-h-8.5 cursor-pointer items-center gap-2.5 rounded-md px-2 hover:bg-accent/50"
                >
                  <Checkbox
                    checked={isInherited || isDirect}
                    disabled={isInherited}
                    onCheckedChange={(checked) => {
                      if (!isInherited) {
                        onToggleProject(node.id, project.id, Boolean(checked))
                      }
                    }}
                  />
                  <ProjectChip project={project} />
                  <span className="flex-1 truncate text-sm text-foreground">
                    {project.name}
                  </span>
                  {inheritedFrom && (
                    <span className="text-xs text-muted-foreground">
                      {t("org.access.tree.from", {
                        name: truncateOriginName(inheritedFrom.name),
                      })}
                    </span>
                  )}
                </label>
              )
            })}
          </div>
        )}

        {node.kind === "folder" && (
          <div className="px-2 pt-2 pb-1 text-[13px] text-muted-foreground">
            {t("org.files.folderIncludesFuture")}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
