import type { BrandLogoProps } from "../../types"
import { cn } from "@/lib/utils"
// mark-icon.svg is the one Aquilla logo, a white letterform on the blue tile:
// the same drawing as /favicon-aquilla.svg. It has no blur filters, so `<img>`
// paints it crisply at any size. Change both files together.
import markHref from "./mark-icon.svg?url"

// rounded-[22%] matches the macOS/iOS app-icon corner radius (squircle-ish).
// Baked in here so every consumer gets the dock-icon look without remembering.
export function Mark({ className, ...props }: BrandLogoProps) {
  return (
    <img
      src={markHref}
      alt="Aquilla"
      draggable={false}
      className={cn("block rounded-[22%] select-none", className)}
      {...props}
    />
  )
}
