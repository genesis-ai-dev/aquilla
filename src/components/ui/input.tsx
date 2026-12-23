import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"

import { cn } from "@/lib/utils"

function Input({
  className,
  type,
  // App surfaces are mostly search/filter/config — not credential entry.
  // Default off so Chrome/Safari don't inject saved usernames into settings,
  // invite rows, org search, etc. Auth forms pass an explicit token to opt in.
  autoComplete = "off",
  // Addresses read left to right in every interface language. Browsers only do
  // this on their own for type="tel".
  dir = type === "email" || type === "url" ? "ltr" : undefined,
  ...props
}: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      dir={dir}
      data-slot="input"
      className={cn(
        "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
      // After {...props} so callers can't accidentally clear the default via
      // an undefined autoComplete on a spread object.
      autoComplete={autoComplete}
    />
  )
}

export { Input }
