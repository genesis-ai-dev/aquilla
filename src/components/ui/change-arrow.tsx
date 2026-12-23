import { cn } from "@/lib/utils"

/**
 * The arrow between an old value and the new one beside it. The browser does
 * not mirror "→" in right-to-left text, so it is flipped here. Isolate the
 * values on each side (`<bdi>` or `dir="auto"`), or two right-to-left values
 * in a left-to-right line swap places around it.
 */
export function ChangeArrow({ className }: { className?: string }) {
  return <span aria-hidden className={cn("inline-block rtl:-scale-x-100", className)}>→</span>
}
