import {
  ORG_FILE_CHIP_PALETTES,
  type OrgFileProjectDto,
} from "../../../../shared/org-files"
import { useThemeModeOptional } from "@/branding/ThemeMode"

/**
 * Folder-shaped 30×25 project chip so projects stay visually distinct from
 * round `UserChip` person avatars in the organization tree.
 */
export function ProjectChip({ project }: { project: OrgFileProjectDto }) {
  const theme = useThemeModeOptional()
  const palette =
    ORG_FILE_CHIP_PALETTES[project.colorIndex % ORG_FILE_CHIP_PALETTES.length] ??
    ORG_FILE_CHIP_PALETTES[0]
  const isDark = theme?.resolved === "dark"
  const bg = isDark ? palette.darkBg : palette.lightBg
  const bd = isDark ? palette.darkBd : palette.lightBd

  return (
    <span className="relative inline-flex h-[25px] w-[30px] shrink-0 items-center justify-center pt-1 text-[10px] leading-3 font-medium text-foreground">
      <svg
        aria-hidden="true"
        width={30}
        height={25}
        viewBox="0 0 30 25"
        fill={bg}
        stroke={bd}
        strokeWidth={1}
        strokeLinejoin="round"
        className="absolute inset-0"
      >
        <path d="M1.5 4A2.5 2.5 0 0 1 4 1.5h6.2a2 2 0 0 1 1.5.7l1.9 2.3H26A2.5 2.5 0 0 1 28.5 7v14a2.5 2.5 0 0 1-2.5 2.5H4A2.5 2.5 0 0 1 1.5 21Z" />
      </svg>
      <span className="relative">{project.code}</span>
    </span>
  )
}
