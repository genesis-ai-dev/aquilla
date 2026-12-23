import { useFormat } from "@/lib/i18n/format"

export function CellLoadingProgress({ progress }: {
  progress: { loaded: number; total: number | null } | null
}) {
  const format = useFormat()
  if (!progress) return null
  const percent = progress.total !== null && Number.isFinite(progress.total) && progress.total > 0
    ? Math.min(100, Math.max(0, Math.floor(progress.loaded / progress.total * 100)))
    : null
  if (percent === null) return null
  return <span className="tabular-nums">{` · ${format.percent(percent / 100)}`}</span>
}
