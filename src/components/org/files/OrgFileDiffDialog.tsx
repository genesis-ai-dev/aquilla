import { useEffect, useMemo, useState } from "react"
import { ArrowRight } from "lucide-react"
import type { OrgFileNodeDto, OrgFileVersionDto } from "../../../../shared/org-files"
import { formatOrgFileBytes } from "../../../../shared/org-files"
import { CellNumberPill } from "@/components/cell/CellNumberPill"
import { fetchOrgFileContent } from "@/components/org/files/org-files-api"
import { computeOrgFileVersionDiff } from "@/components/org/files/org-file-diff"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { formatDateTime, formatRelativeTime } from "@/lib/i18n/format"
import type { ReimportChangeCounts } from "@/lib/import/reimport-diff"
import { wordDiff } from "@/lib/text/word-diff"
import { ChangeArrow } from "@/components/ui/change-arrow"

type DiffFilter = "all" | "changed" | "added" | "removed"

interface ComputedDiffState {
  key: string
  status: "ready" | "error"
  parseable: boolean
  byteDelta: number
  unchanged: boolean
  changes: ReimportChangeCounts | null
}

function formatByteDelta(byteDelta: number): string {
  if (byteDelta === 0) return "0 B"
  const sign = byteDelta > 0 ? "+" : "-"
  return `${sign}${formatOrgFileBytes(Math.abs(byteDelta))}`
}

function clipText(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat || "—"
}

export function OrgFileDiffDialog({
  jwt,
  orgId,
  node,
  versions,
  initialTargetVersion,
  onClose,
}: {
  jwt: string
  orgId: number
  node: OrgFileNodeDto
  versions: readonly OrgFileVersionDto[]
  initialTargetVersion: number
  onClose: () => void
}) {
  const { t, locale } = useI18n()
  const sortedAsc = useMemo(
    () => [...versions].sort((a, b) => a.versionNumber - b.versionNumber),
    [versions],
  )
  const initialTo =
    sortedAsc.find((v) => v.versionNumber === initialTargetVersion)?.versionNumber ??
    sortedAsc[sortedAsc.length - 1]?.versionNumber ??
    1
  const targetIdx = sortedAsc.findIndex((v) => v.versionNumber === initialTo)
  const initialFrom =
    targetIdx > 0
      ? sortedAsc[targetIdx - 1]!.versionNumber
      : (sortedAsc[0]?.versionNumber ?? initialTo)

  const [fromVersion, setFromVersion] = useState<number>(initialFrom)
  const [toVersion, setToVersion] = useState<number>(initialTo)
  const [filter, setFilter] = useState<DiffFilter>("all")
  const [state, setState] = useState<ComputedDiffState | null>(null)

  const fromMeta = sortedAsc.find((v) => v.versionNumber === fromVersion) ?? null
  const toMeta = sortedAsc.find((v) => v.versionNumber === toVersion) ?? null
  const loadKey = `${node.id}:${fromVersion}:${toVersion}`

  useEffect(() => {
    if (!fromMeta || !toMeta) return
    let cancelled = false
    void (async () => {
      try {
        const [prevBytes, nextBytes] = await Promise.all([
          fetchOrgFileContent(jwt, orgId, node.id, fromMeta.versionNumber),
          fetchOrgFileContent(jwt, orgId, node.id, toMeta.versionNumber),
        ])
        if (cancelled) return
        const diff = await computeOrgFileVersionDiff(
          prevBytes,
          fromMeta.name,
          nextBytes,
          toMeta.name,
        )
        if (cancelled) return
        setState({
          key: loadKey,
          status: "ready",
          parseable: diff.parseable,
          byteDelta: diff.summary.byteDelta,
          unchanged: diff.summary.unchanged,
          changes: diff.changes,
        })
      } catch {
        if (!cancelled) {
          setState({
            key: loadKey,
            status: "error",
            parseable: false,
            byteDelta: 0,
            unchanged: false,
            changes: null,
          })
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [fromMeta, jwt, loadKey, node.id, orgId, toMeta])

  const current = state?.key === loadKey ? state : null
  const changes = current?.changes

  const showChanged = filter === "all" || filter === "changed"
  const showAdded = filter === "all" || filter === "added"
  const showRemoved = filter === "all" || filter === "removed"

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {t("org.files.diff.title", { name: node.name })}
          </DialogTitle>
        </DialogHeader>

        <DialogBody className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden">
          {/* Version pickers */}
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 p-3">
            <Select
              value={String(fromVersion)}
              onValueChange={(value) => {
                if (value) setFromVersion(Number(value))
              }}
            >
              <SelectTrigger size="sm" aria-label={t("org.files.diff.fromVersion")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {sortedAsc.map((v) => (
                  <SelectItem key={v.versionNumber} value={String(v.versionNumber)}>
                    {t("org.files.versionOption", {
                      version: v.versionNumber,
                      user: v.uploadedByName,
                      when: formatRelativeTime(v.uploadedAt, locale),
                    })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <ArrowRight className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden />

            <Select
              value={String(toVersion)}
              onValueChange={(value) => {
                if (value) setToVersion(Number(value))
              }}
            >
              <SelectTrigger size="sm" aria-label={t("org.files.diff.toVersion")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {sortedAsc.map((v) => (
                  <SelectItem key={v.versionNumber} value={String(v.versionNumber)}>
                    {t("org.files.versionOption", {
                      version: v.versionNumber,
                      user: v.uploadedByName,
                      when: formatRelativeTime(v.uploadedAt, locale),
                    })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <span className="flex-1" />

            {fromMeta && toMeta && (
              <span className="text-xs text-muted-foreground">
                <bdi>{formatDateTime(fromMeta.uploadedAt, locale)}</bdi> <ChangeArrow /> <bdi>{formatDateTime(toMeta.uploadedAt, locale)}</bdi>
              </span>
            )}
          </div>

          {/* Summary bar */}
          {!current && (
            <p role="status" aria-busy="true" className="text-sm text-muted-foreground">
              {t("org.files.diff.loading")}
            </p>
          )}

          {current?.status === "error" && (
            <p role="alert" className="text-sm text-destructive">
              {t("org.files.diff.error")}
            </p>
          )}

          {current?.status === "ready" && changes && (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {current.parseable ? (
                  <>
                    <Badge variant="soft">
                      {t("org.files.diff.changedCount", { count: changes.updated })}
                    </Badge>
                    <Badge variant="soft">
                      {t("org.files.diff.addedCount", { count: changes.added })}
                    </Badge>
                    <Badge variant="soft">
                      {t("org.files.diff.removedCount", { count: changes.removed })}
                    </Badge>
                  </>
                ) : (
                  <span className="text-muted-foreground">
                    {t("org.files.diff.binaryUnavailable")}
                  </span>
                )}
                <Badge variant="outline">
                  {t("org.files.diff.sizeDelta", {
                    delta: formatByteDelta(current.byteDelta),
                  })}
                </Badge>
              </div>

              {current.parseable && (
                <>
                  <Tabs
                    value={filter}
                    onValueChange={(value) => setFilter((value as DiffFilter) || "all")}
                  >
                    <TabsList>
                      <TabsTrigger value="all">
                        {t("org.orgHome.statusFilter.all")}
                      </TabsTrigger>
                      <TabsTrigger value="changed">
                        {t("org.files.diff.changedCount", { count: changes.updated })}
                      </TabsTrigger>
                      <TabsTrigger value="added">
                        {t("org.files.diff.addedCount", { count: changes.added })}
                      </TabsTrigger>
                      <TabsTrigger value="removed">
                        {t("org.files.diff.removedCount", { count: changes.removed })}
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>

                  <div className="min-h-0 flex-1 space-y-4 overflow-y-auto rounded-lg border border-border bg-card p-3">
                    {changes.added === 0 &&
                      changes.updated === 0 &&
                      changes.removed === 0 && (
                        <p className="py-6 text-center text-sm text-muted-foreground">
                          {current.unchanged
                            ? t("org.files.diff.noChanges")
                            : t("org.files.diff.noTextChanges")}
                        </p>
                      )}

                    {showChanged && changes.updatedCells.length > 0 && (
                      <section className="space-y-2">
                        <h3 className="text-xs font-medium text-muted-foreground">
                          {t("org.files.diff.changedCount", { count: changes.updated })}
                        </h3>
                        <ul className="space-y-2 text-sm">
                          {changes.updatedCells.map((cell) => {
                            const tokens = cell.previous
                              ? wordDiff(clipText(cell.previous), clipText(cell.text))
                              : null
                            return (
                              <li
                                key={`u:${cell.number}:${cell.text}`}
                                className="rounded-md border border-border/70 bg-muted/20 p-2.5"
                              >
                                <div className="mb-1 flex items-center gap-2">
                                  <CellNumberPill number={cell.number} />
                                </div>
                                <p className="leading-relaxed break-words">
                                  {tokens
                                    ? tokens.map((tok, i) => {
                                        if (tok.op === "delete") {
                                          return (
                                            <span
                                              key={i}
                                              className="bg-destructive/15 text-destructive line-through"
                                            >
                                              {tok.text}
                                            </span>
                                          )
                                        }
                                        if (tok.op === "insert") {
                                          return (
                                            <span
                                              key={i}
                                              className="bg-emerald-500/15 font-medium text-emerald-700 dark:text-emerald-300"
                                            >
                                              {tok.text}
                                            </span>
                                          )
                                        }
                                        return <span key={i}>{tok.text}</span>
                                      })
                                    : clipText(cell.text)}
                                </p>
                              </li>
                            )
                          })}
                        </ul>
                      </section>
                    )}

                    {showAdded && changes.addedCells.length > 0 && (
                      <section className="space-y-2">
                        <h3 className="text-xs font-medium text-muted-foreground">
                          {t("org.files.diff.addedCount", { count: changes.added })}
                        </h3>
                        <ul className="space-y-1.5 text-sm">
                          {changes.addedCells.map((cell) => (
                            <li
                              key={`a:${cell.number}:${cell.text}`}
                              className="flex items-start gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 p-2.5"
                            >
                              <CellNumberPill number={cell.number} />
                              <span className="min-w-0 flex-1 break-words">
                                {clipText(cell.text)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}

                    {showRemoved && changes.removedCells.length > 0 && (
                      <section className="space-y-2">
                        <h3 className="text-xs font-medium text-muted-foreground">
                          {t("org.files.diff.removedCount", { count: changes.removed })}
                        </h3>
                        <ul className="space-y-1.5 text-sm">
                          {changes.removedCells.map((cell) => (
                            <li
                              key={`r:${cell.number}:${cell.text}`}
                              className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-2.5 text-muted-foreground line-through"
                            >
                              <CellNumberPill number={cell.number} tint="major" />
                              <span className="min-w-0 flex-1 break-words">
                                {clipText(cell.text)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </DialogBody>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
