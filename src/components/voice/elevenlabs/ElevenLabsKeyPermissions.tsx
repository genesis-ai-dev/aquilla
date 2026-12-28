// AQU-2811: under the ElevenLabs key field, the permissions a restricted key
// needs (src/lib/audio/elevenlabs/permissions.ts), as small chips named the way
// ElevenLabs' API-key page names them. Each chip's tooltip says what it is for.
import { useT } from "@/lib/i18n/I18nProvider"
import { cn } from "@/lib/utils"
import { ELEVENLABS_KEY_PERMISSIONS, elevenLabsPermissionLabel } from "@/lib/audio/elevenlabs/permissions"

export function ElevenLabsKeyPermissions({ className }: { className?: string }) {
  const t = useT()
  return (
    <div className={cn("flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground", className)} data-testid="elevenlabs-key-permissions">
      <span>{t("audio.elevenLabs.restrictedKeyNeeds")}</span>
      <ul className="contents">
        {ELEVENLABS_KEY_PERMISSIONS.map((permission) => (
          <li
            key={permission.scope}
            title={t(permission.purposeKey)}
            className="rounded border bg-muted/40 px-1.5 py-px text-[10px] leading-4 text-foreground/80"
          >
            {elevenLabsPermissionLabel(permission)}
            {permission.optional && (
              <span className="text-muted-foreground"> ({t("audio.elevenLabs.permissionOptional")})</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
