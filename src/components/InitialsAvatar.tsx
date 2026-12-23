import type { CSSProperties, ReactNode } from "react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { cn } from "@/lib/utils"
import { colorFromName, initialsFromName } from "@/lib/avatar-utils"

export type InitialsAvatarSize = "xs" | "sm" | "default" | "lg"
export type InitialsAvatarShape = "circle" | "square"

const sizeClasses: Record<InitialsAvatarSize, string> = {
  xs: "size-5",
  sm: "size-6",
  default: "size-8",
  lg: "size-10",
}

const textClasses: Record<InitialsAvatarSize, string> = {
  xs: "text-[10px] font-semibold",
  sm: "text-[10px] font-semibold",
  default: "text-sm font-semibold",
  lg: "text-sm font-semibold",
}

/**
 * q307: an <img> has no text baseline, so where the avatar sits inline
 * (OrgWithAvatar in a table cell) a picture lined up by its bottom edge and
 * its row grew 3 px taller than a row with letters. This invisible, zero-width
 * character, set like the initials, gives a picture the letters' baseline.
 */
const imageBaselineClasses: Record<InitialsAvatarSize, string> = {
  xs: "before:text-[10px]",
  sm: "before:text-[10px]",
  default: "before:text-sm",
  lg: "before:text-sm",
}
// leading-none after the size: tailwind-merge drops a leading set before a text size.
const IMAGE_BASELINE = "before:invisible before:w-0 before:self-center before:font-semibold before:content-['.']"

/**
 * Inline color on the initials node survives menu/combobox descendant paint
 * (`focus:**:text-accent-foreground`, `data-highlighted:**:text-accent-foreground`).
 * Class color on the fallback alone is not enough — those selectors set `color`
 * on the nested initials span.
 */
function initialsColorStyle(color: string | undefined): CSSProperties | undefined {
  return color ? { color } : undefined
}

type InitialsAvatarProps = {
  name: string
  size?: InitialsAvatarSize
  shape?: InitialsAvatarShape
  color?: string
  className?: string
  fallbackClassName?: string
  menuSafe?: boolean
  /** Preserved text/icon color inside menu items. Defaults to white for colored fallbacks. */
  menuSafeColor?: string
  /** q307: an uploaded picture (an org's image). The initials (or `children`)
   *  show until it loads and stay if it fails. */
  imageSrc?: string
  children?: ReactNode
}

export function InitialsAvatar({
  name,
  size = "default",
  shape = "square",
  color,
  className,
  fallbackClassName,
  menuSafe = false,
  menuSafeColor,
  imageSrc,
  children,
}: InitialsAvatarProps) {
  const circle = shape === "circle"
  const label = initialsFromName(name)
  const bg = color ?? colorFromName(name)
  const hasCustomFallback = Boolean(fallbackClassName)
  const usesColoredFallback = !children && !hasCustomFallback
  // Colored fallbacks always pin white inline so button hover:text-* and
  // menu **:text-* cannot recolor the glyph. menuSafe extends the same
  // protection to non-colored / custom menuSafeColor cases.
  const initialsColor = menuSafe
    ? (menuSafeColor ?? (usesColoredFallback ? "#ffffff" : undefined))
    : usesColoredFallback
      ? "#ffffff"
      : undefined

  return (
    <Avatar
      className={cn(
        sizeClasses[size],
        // Default matches sidebar (rounded-md on Avatar). Circle is opt-in.
        circle && "rounded-full after:rounded-full",
        imageSrc && [IMAGE_BASELINE, imageBaselineClasses[size], "before:leading-none"],
        className,
      )}
    >
      {imageSrc ? (
        <AvatarImage
          src={imageSrc}
          alt=""
          className={cn(circle && "rounded-full")}
        />
      ) : null}
      <AvatarFallback
        className={cn(circle && "rounded-full", fallbackClassName)}
        style={usesColoredFallback ? { backgroundColor: bg } : undefined}
      >
        {children ?? (
          <span
            data-slot="avatar-initials"
            className={cn("leading-none", textClasses[size])}
            style={initialsColorStyle(initialsColor)}
          >
            {label}
          </span>
        )}
      </AvatarFallback>
    </Avatar>
  )
}
