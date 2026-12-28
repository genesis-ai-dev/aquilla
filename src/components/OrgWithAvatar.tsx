import type { ReactNode } from "react"
import { InitialsAvatar, type InitialsAvatarSize } from "@/components/InitialsAvatar"
import { orgImageSrc } from "@/lib/frontier/org-image-src"
import { cn } from "@/lib/utils"

type OrgWithAvatarProps = {
  /** Organization display name (also drives avatar color/initials). */
  name: string
  /** q307: the org's own image (OrgSummary.imageUrl); initials when absent. */
  imageUrl?: string | null
  size?: InitialsAvatarSize
  className?: string
  nameClassName?: string
  truncate?: boolean
  children?: ReactNode
}

/**
 * Org identity chip matching OrgSwitcher: colored InitialsAvatar + name.
 * Prefer this anywhere an organization is the primary label in a list/table.
 */
export function OrgWithAvatar({
  name,
  imageUrl,
  size = "sm",
  className,
  nameClassName,
  truncate = true,
  children,
}: OrgWithAvatarProps) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-2", className)}>
      <span aria-hidden className="shrink-0">
        <InitialsAvatar name={name} size={size} imageSrc={orgImageSrc(imageUrl)} />
      </span>
      <span
        data-slot="org-name"
        className={cn(
          "font-medium text-foreground",
          truncate && "truncate",
          nameClassName,
        )}
      >
        {name}
      </span>
      {children}
    </span>
  )
}
