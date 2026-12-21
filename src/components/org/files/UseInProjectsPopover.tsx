import { useState } from "react"
import { Plus } from "lucide-react"
import type {
  OrgFileNodeDto,
  OrgFileProjectDto,
} from "../../../../shared/org-files"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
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
        className="w-80 gap-0 border border-border p-0 shadow-lg"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="border-b border-border px-3 py-2 text-sm font-medium text-foreground">
          {t("org.files.useInProjects")}
        </div>

        {projects.length === 0 ? (
          <p className="px-3 py-3 text-xs text-muted-foreground">
            {t("org.files.noProjects")}
          </p>
        ) : (
          <Command className="rounded-none bg-transparent p-1">
            <CommandInput placeholder={t("org.files.searchProjects")} />
            <CommandList className="max-h-64 overflow-y-auto">
              <CommandEmpty className="py-4 text-center text-xs text-muted-foreground">
                {t("org.orgProjectsDataTable.noSearchMatch")}
              </CommandEmpty>
              <CommandGroup>
                {projects.map((project) => {
                  const inheritedFrom = ancestors.find((a) =>
                    a.uses.includes(project.id),
                  )
                  const isInherited = Boolean(inheritedFrom)
                  const isDirect = node.uses.includes(project.id)
                  return (
                    <CommandItem
                      key={project.id}
                      value={`${project.name} ${project.code} ${project.id}`}
                      disabled={isInherited}
                      onSelect={() => {
                        if (!isInherited) {
                          onToggleProject(node.id, project.id, !isDirect)
                        }
                      }}
                      className="min-h-8.5 cursor-pointer gap-2.5 px-2 [&>svg:last-child]:hidden"
                    >
                      <Checkbox
                        checked={isInherited || isDirect}
                        disabled={isInherited}
                        aria-label={project.name}
                        onClick={(event) => event.stopPropagation()}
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
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        )}

        {node.kind === "folder" && (
          <div className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
            {t("org.files.folderIncludesFuture")}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
