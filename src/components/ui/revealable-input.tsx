import { useState } from "react"
import { Eye, EyeOff } from "lucide-react"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { useT } from "@/lib/i18n/I18nProvider"

type RevealableInputProps = Omit<React.ComponentProps<typeof InputGroupInput>, "type"> & {
  /** "password" → Show/Hide password; "key" → Show/Hide key */
  revealKind?: "password" | "key"
}

export function RevealableInput({
  revealKind = "password",
  className,
  disabled,
  ...props
}: RevealableInputProps) {
  const [visible, setVisible] = useState(false)
  const t = useT()
  const toggleLabel = revealKind === "key"
    ? t(visible ? "common.hideKeyAria" : "common.showKeyAria")
    : t(visible ? "common.hidePasswordAria" : "common.showPasswordAria")

  return (
    <InputGroup className={className}>
      <InputGroupInput
        type={visible ? "text" : "password"}
        dir={revealKind === "key" ? "ltr" : undefined}
        disabled={disabled}
        {...props}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          type="button"
          size="icon-sm"
          variant="ghost"
          onClick={() => setVisible((v) => !v)}
          aria-label={toggleLabel}
          disabled={disabled}
        >
          {visible ? <EyeOff /> : <Eye />}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  )
}
