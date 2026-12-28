import { showCellExamplesPref } from "@/lib/prefs/person-pref-list"
import { usePersonPref } from "@/lib/prefs/person-prefs"
import {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
  forwardRef,
  useImperativeHandle,
  type ReactNode,
  type RefObject,
} from "react"
import { AlertTriangle, RotateCcw, Settings, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Label } from "@/components/ui/label"
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Separator } from "@/components/ui/separator"
import { Switch } from "@/components/ui/switch"
import { SegmentTabs } from "@/components/ui/tabs"
import { AppTooltip } from "@/components/ui/tooltip"
import { toast } from "@/components/ui/toast"
import { BibleDataViewSettings } from "@/components/bible-data/BibleDataViewSettings"
import type { BiblePackStatus } from "@/components/bible-data/bible-data-bus"
import type { BibleVoiceOverrides } from "../../db/shared/bible-voice-overrides"
import { cn } from "@/lib/utils"
import { MIN_FONT_SIZE, MAX_FONT_SIZE, FONT_SIZE_STEP } from "@/lib/store/file-view-prefs"
import { scaledDefaultCellFontSizePx, useOptionalFontSizeScale } from "@/branding/FontSize"
import { setMilestoneSplit, useMilestoneSplit } from "@/lib/store/milestone-split-pref"
import {
  setUnresolvedCommentHighlight,
  useUnresolvedCommentHighlight,
} from "@/lib/store/unresolved-comment-highlight-pref"
import { setGhostTextEnabled, useGhostTextEnabled } from "@/lib/store/ghost-text-pref"
import {
  setHealthScoreColorCoding,
  useHealthScoreColorCoding,
} from "@/lib/store/health-score-color-coding-pref"
import {
  setVisibleStyleSegments,
  useVisibleStyleSegments,
} from "@/lib/store/visible-style-segments-pref"
import {
  setLowMemoryMode,
  useLowMemoryMode,
  type LowMemoryMode,
} from "@/lib/perf/low-memory"
import type { FootnoteViewMode } from "@/lib/footnotes/types"
import type { TargetKeyTermHighlightMode } from "@/hooks/useTargetKeyTermHighlightPreference"
import type { DirectionMode, TextDirection, TextDirectionSummary } from "@/lib/text-direction"
import { useT } from "@/lib/i18n/I18nProvider"
import { RichMessage } from "@/lib/i18n/RichMessage"
import type { MessageKey } from "@/lib/i18n/messages/en"

/** Stable id so a lingering mismatch upserts instead of stacking. */
export const DIRECTION_MISMATCH_TOAST_ID = "editor.view.directionMismatch"

export interface ViewSettingsMenuHandle {
  open: () => void
}

interface ViewSettingsMenuProps {
  /** When set, the popover anchors to this element instead of the eye trigger. */
  anchor?: RefObject<HTMLElement | null>
  /** When true, the eye trigger is visually hidden — open via ref/imperative handle. */
  hideTrigger?: boolean
  fileOpen: boolean
  lineNumbersEnabled: boolean
  sourceDirectionMode: DirectionMode
  targetDirectionMode: DirectionMode
  sourceAutoDirectionSummary?: TextDirectionSummary | null
  targetAutoDirectionSummary?: TextDirectionSummary | null
  directionWarningScope?: string | null
  cellLabelsEnabled: boolean
  tnSidebarEnabled: boolean
  /** Per-browser switch for health ribbons, rule checks and the confidence overlay. */
  healthCalculationsEnabled?: boolean
  /** AQU-317: USFM \f...\f* footnote display mode. */
  footnoteViewMode?: FootnoteViewMode
  /** When approved target renderings receive the quiet key-term highlight. */
  targetKeyTermHighlightMode?: TargetKeyTermHighlightMode
  /** AQU-1687: the project has the Voices enrichment on, so the Bible data options apply. */
  bibleDataVoicesEnabled?: boolean
  /** AQU-1689: the project has the Who's Who enrichment on, so its options apply. */
  bibleDataWhosWhoEnabled?: boolean
  /** AQU-1692: how the open book's Bible data loaded, as the editor published it. */
  bibleDataStatus?: BiblePackStatus | null
  /** AQU-1692: the project's voice corrections, to describe orphaned ones. */
  bibleVoiceCorrections?: BibleVoiceOverrides
  /** AQU-1692: a maintainer removes an orphaned voice correction. */
  onRemoveVoiceCorrection?: (speechId: string) => void
  /** Per-file source-column font size in px. */
  sourceFontSize: number
  /** Per-file target-column font size in px. */
  targetFontSize: number
  /** True when this column has a stored size and no longer follows the app font. */
  sourceFontSizeExplicit?: boolean
  targetFontSizeExplicit?: boolean
  onLineNumbersChange: (v: boolean) => void
  onSourceDirectionModeChange: (v: DirectionMode) => void
  onTargetDirectionModeChange: (v: DirectionMode) => void
  onCellLabelsChange: (v: boolean) => void
  onSourceFontSizeChange: (v: number) => void
  onTargetFontSizeChange: (v: number) => void
  onSourceFontSizeReset?: () => void
  onTargetFontSizeReset?: () => void
  onTnSidebarChange: (v: boolean) => void
  onHealthCalculationsChange?: (v: boolean) => void
  onFootnoteViewModeChange?: (v: FootnoteViewMode) => void
  onTargetKeyTermHighlightModeChange?: (v: TargetKeyTermHighlightMode) => void
}

const FOOTNOTE_OPTIONS: { value: FootnoteViewMode; labelKey: MessageKey }[] = [
  { value: "off", labelKey: "editor.view.footnotesHidden" },
  { value: "inline", labelKey: "editor.view.footnotesInline" },
  { value: "tray", labelKey: "editor.view.footnotesTray" },
]

export const ViewSettingsMenu = forwardRef<ViewSettingsMenuHandle, ViewSettingsMenuProps>(function ViewSettingsMenu({
  anchor,
  hideTrigger = false,
  fileOpen,
  lineNumbersEnabled,
  sourceDirectionMode,
  targetDirectionMode,
  sourceAutoDirectionSummary,
  targetAutoDirectionSummary,
  directionWarningScope,
  cellLabelsEnabled,
  tnSidebarEnabled,
  healthCalculationsEnabled = true,
  footnoteViewMode = "off",
  targetKeyTermHighlightMode = "never",
  bibleDataVoicesEnabled = false,
  bibleDataWhosWhoEnabled = false,
  bibleDataStatus,
  bibleVoiceCorrections,
  onRemoveVoiceCorrection,
  sourceFontSize,
  targetFontSize,
  sourceFontSizeExplicit = false,
  targetFontSizeExplicit = false,
  onLineNumbersChange,
  onSourceDirectionModeChange,
  onTargetDirectionModeChange,
  onCellLabelsChange,
  onSourceFontSizeChange,
  onTargetFontSizeChange,
  onSourceFontSizeReset,
  onTargetFontSizeReset,
  onTnSidebarChange,
  onHealthCalculationsChange,
  onFootnoteViewModeChange,
  onTargetKeyTermHighlightModeChange,
}, ref) {
  const t = useT()
  // AQU-2263: what an untouched file shows — the app font size from Preferences.
  const defaultFontSize = scaledDefaultCellFontSizePx(useOptionalFontSizeScale())
  const [menuOpen, setMenuOpen] = useState(false)
  const splitByMilestone = useMilestoneSplit()
  // AQU-1259: like the milestone split, a device preference read straight from
  // its store rather than plumbed through props — the menu is the only writer
  // and EditorTable is the only reader, so a prop pair through
  // ProjectWorkspace would be two more parameters carrying no extra meaning.
  const highlightUnresolvedComments = useUnresolvedCommentHighlight()
  const ghostTextEnabled = useGhostTextEnabled()
  const showCellExamples = usePersonPref(showCellExamplesPref)
  const healthScoreColorCoding = useHealthScoreColorCoding()
  const visibleStyleSegments = useVisibleStyleSegments()
  const lowMemoryMode = useLowMemoryMode()
  const mismatch = useMemo(
    () =>
      getManualDirectionMismatch({
        sourceMode: sourceDirectionMode,
        targetMode: targetDirectionMode,
        sourceSummary: sourceAutoDirectionSummary,
        targetSummary: targetAutoDirectionSummary,
      }),
    [
      sourceDirectionMode,
      targetDirectionMode,
      sourceAutoDirectionSummary,
      targetAutoDirectionSummary,
    ],
  )
  const mismatchSignature = mismatch
    ? `${directionWarningScope ?? ""}:${mismatch.side}:${mismatch.forced}:${mismatch.detected}`
    : null
  const [dismissedMismatchSignature, setDismissedMismatchSignature] = useState<string | null>(null)
  const showMismatchWarning = Boolean(
    fileOpen &&
    mismatch &&
    mismatchSignature &&
    dismissedMismatchSignature !== mismatchSignature,
  )
  // "mixed" detected text has no single forceable direction — only a definite
  // ltr/rtl detection offers a one-click "use the detected direction" button.
  const detectedManualDirection =
    mismatch && mismatch.detected !== "mixed" ? mismatch.detected : null

  useImperativeHandle(ref, () => ({
    open: () => setMenuOpen(true),
  }))

  const applyDirectionMismatchFix = useCallback((mode: DirectionMode) => {
    if (!mismatch) return
    if (mismatch.side === "source") onSourceDirectionModeChange(mode)
    else onTargetDirectionModeChange(mode)
  }, [mismatch, onSourceDirectionModeChange, onTargetDirectionModeChange])
  const applyDirectionMismatchFixRef = useRef(applyDirectionMismatchFix)
  applyDirectionMismatchFixRef.current = applyDirectionMismatchFix

  useEffect(() => {
    if (!showMismatchWarning || !mismatch || !mismatchSignature) {
      toast.close(DIRECTION_MISMATCH_TOAST_ID)
      return
    }

    toast.add({
      id: DIRECTION_MISMATCH_TOAST_ID,
      type: "warning",
      timeout: 0,
      title: (
        <RichMessage
          k="editor.view.directionMismatch"
          values={{
            side: t(sideLabelKey(mismatch.side)),
            forced: <strong>{t(directionNameKey(mismatch.forced))}</strong>,
            detected: <strong>{t(detectedDirectionNameKey(mismatch.detected))}</strong>,
          }}
        />
      ),
      actionProps: {
        children: t("editor.view.directionAuto"),
        onClick: () => {
          applyDirectionMismatchFixRef.current("auto")
          toast.close(DIRECTION_MISMATCH_TOAST_ID)
        },
      },
      onClose: () => {
        setDismissedMismatchSignature(mismatchSignature)
      },
    })
  }, [showMismatchWarning, mismatch, mismatchSignature, t])

  useEffect(() => {
    return () => {
      toast.close(DIRECTION_MISMATCH_TOAST_ID)
    }
  }, [])

  return (
    // When anchored to the file-options ⋯ button, skip the header-only gap hack.
    <div className={cn("relative flex items-center", hideTrigger && !anchor && "-ms-1")}>
      {showMismatchWarning && mismatch && (
        <div
          className={cn(
            "absolute end-full top-1/2 z-30 me-2 flex -translate-y-1/2 items-center gap-2 whitespace-nowrap",
            "rounded-2xl bg-card px-3 py-2 text-xs",
            "animate-in fade-in-0 slide-in-from-right-2 rtl:slide-in-from-left-2 duration-200",
          )}
          role="status"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span className="text-foreground">
            {/* The two conflicting values are the point of the warning, so they
                stay emphasised inside the translated sentence rather than being
                flattened into it. */}
            <RichMessage
              k="editor.view.directionMismatch"
              values={{
                side: t(sideLabelKey(mismatch.side)),
                forced: <strong>{t(directionNameKey(mismatch.forced))}</strong>,
                detected: <strong>{t(detectedDirectionNameKey(mismatch.detected))}</strong>,
              }}
            />
          </span>
          <button
            type="button"
            onClick={() => applyDirectionMismatchFix("auto")}
            className="rounded-md px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-card active:scale-[0.95]"
          >
            {t("editor.view.directionAuto")}
          </button>
          {detectedManualDirection && (
            <button
              type="button"
              onClick={() => applyDirectionMismatchFix(detectedManualDirection)}
              className="rounded-md px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-card active:scale-[0.95]"
            >
              {detectedManualDirection.toUpperCase()}
            </button>
          )}
          <AppTooltip content={t("common.dismiss")}>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => setDismissedMismatchSignature(mismatchSignature)}
              aria-label={t("editor.view.dismissDirectionWarning")}
              className="size-5 rounded-lg text-muted-foreground/70"
            >
              <X className="h-3 w-3" />
            </Button>
          </AppTooltip>
          <span
            className="absolute start-full top-1/2 -translate-y-1/2 border-y-4 border-s-4 border-y-transparent border-s-card"
            aria-hidden="true"
          />
        </div>
      )}
      <Popover open={menuOpen} onOpenChange={setMenuOpen}>
        {!anchor && (
          <AppTooltip content={t("editor.view.settings")}>
            <PopoverTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("editor.view.settings")}
                  className={cn(hideTrigger ? "sr-only" : "relative")}
                >
                  <Settings className="h-4 w-4" />
                </Button>
              }
            />
          </AppTooltip>
        )}
        <PopoverContent
          anchor={anchor}
          align="end"
          side="bottom"
          sideOffset={4}
          data-testid="view-settings-popover"
          className="w-72 overflow-hidden"
        >
          <PopoverTitle className="sr-only">{t("editor.view.settings")}</PopoverTitle>
          {/* The panel is taller than a laptop screen. This is a block scroller,
              not a flex column, so the rows overflow instead of shrinking away. */}
          <div
            data-testid="view-settings-scroller"
            className="max-h-[min(32rem,calc(100dvh-5rem))] w-full min-h-0 min-w-0 space-y-2.5 pe-3 scrollbar-gutter-stable overflow-x-hidden overflow-y-auto overscroll-y-contain"
          >
          <FieldGroup className="gap-3">
            <SwitchRow
              id="view-split-milestones"
              label={t("editor.milestone.splitAria")}
              checked={splitByMilestone}
              disabled={!fileOpen}
              onCheckedChange={setMilestoneSplit}
            />
            <SwitchRow
              id="view-show-line-numbers"
              label={t("editor.view.showLineNumbers")}
              checked={lineNumbersEnabled}
              disabled={!fileOpen}
              onCheckedChange={onLineNumbersChange}
            />
            <SwitchRow
              id="view-show-cell-labels"
              label={t("editor.view.showCellLabels")}
              checked={cellLabelsEnabled}
              onCheckedChange={onCellLabelsChange}
            />
            <SwitchRow
              id="view-show-translation-notes"
              label={t("editor.view.showTranslationNotes")}
              checked={tnSidebarEnabled}
              onCheckedChange={onTnSidebarChange}
            />
            {onHealthCalculationsChange && (
              <SwitchRow
                id="view-show-health-indicators"
                label={t("editor.view.showHealthIndicators")}
                checked={healthCalculationsEnabled}
                onCheckedChange={onHealthCalculationsChange}
              />
            )}
            <SwitchRow
              id="view-highlight-unresolved-comments"
              label={t("editor.view.highlightUnresolvedComments")}
              checked={highlightUnresolvedComments}
              disabled={!fileOpen}
              onCheckedChange={setUnresolvedCommentHighlight}
            />
            <SwitchRow
              id="view-ghost-text"
              label={t("editor.view.ghostText")}
              checked={ghostTextEnabled}
              onCheckedChange={setGhostTextEnabled}
            />
            <SwitchRow
              id="view-cell-examples"
              label={t("editor.view.showCellExamples")}
              checked={showCellExamples}
              onCheckedChange={showCellExamplesPref.set}
            />
            <SwitchRow
              id="view-health-score-color-coding"
              label={t("editor.view.healthScoreColorCoding")}
              checked={healthScoreColorCoding}
              disabled={!fileOpen}
              onCheckedChange={setHealthScoreColorCoding}
            />
            <SwitchRow
              id="view-visible-style-segments"
              label={t("editor.view.visibleStyleSegments")}
              checked={visibleStyleSegments}
              onCheckedChange={setVisibleStyleSegments}
            />
          </FieldGroup>

          {onTargetKeyTermHighlightModeChange && (
            <>
              <Separator />
              <div className="flex flex-col gap-2">
                <SectionLabel>{t("editor.view.targetKeyTerms")}</SectionLabel>
                <RadioGroup
                  value={targetKeyTermHighlightMode}
                  disabled={!fileOpen}
                  onValueChange={(value) => onTargetKeyTermHighlightModeChange(
                    value as TargetKeyTermHighlightMode,
                  )}
                  aria-label={t("editor.view.targetKeyTerms")}
                  className="gap-2"
                >
                  {([
                    ["always", "editor.view.targetKeyTermsAlways"],
                    ["focused", "editor.view.targetKeyTermsFocused"],
                    ["never", "editor.view.targetKeyTermsNever"],
                  ] as const).map(([value, labelKey]) => {
                    const id = `target-key-terms-${value}`
                    return (
                      <div key={value} className="flex items-center gap-3">
                        <RadioGroupItem id={id} value={value} />
                        <Label htmlFor={id} layout="inline" className="font-normal">
                          {t(labelKey)}
                        </Label>
                      </div>
                    )
                  })}
                </RadioGroup>
              </div>
            </>
          )}

          {onFootnoteViewModeChange && (
            <>
              <Separator />
              <div className="flex flex-col gap-2">
                <SectionLabel>{t("editor.footnotes.label")}</SectionLabel>
                <RadioGroup
                  value={footnoteViewMode}
                  disabled={!fileOpen}
                  onValueChange={(value) => onFootnoteViewModeChange(value as FootnoteViewMode)}
                  className="gap-2"
                >
                  {FOOTNOTE_OPTIONS.map((option) => {
                    const id = `footnote-mode-${option.value}`
                    return (
                      <div key={option.value} className="flex items-center gap-3">
                        <RadioGroupItem id={id} value={option.value} />
                        <Label htmlFor={id} layout="inline" className="font-normal">
                          {t(option.labelKey)}
                        </Label>
                      </div>
                    )
                  })}
                </RadioGroup>
              </div>
            </>
          )}

          {/* AQU-1687, AQU-1689: personal options for the Voices and Who's Who
              enrichments, each shown only where the project has it on.
              Device settings, like low memory. */}
          {(bibleDataVoicesEnabled || bibleDataWhosWhoEnabled) && (
            <>
              <Separator />
              <BibleDataViewSettings
                voices={bibleDataVoicesEnabled}
                whosWho={bibleDataWhosWhoEnabled}
                status={bibleDataStatus}
                corrections={bibleVoiceCorrections}
                onRemoveCorrection={onRemoveVoiceCorrection}
              />
            </>
          )}

          <Separator />
          <div className="flex flex-col gap-2">
            <SectionLabel>{t("editor.view.textDirection")}</SectionLabel>
            <DirectionModeRow
              label={t("editor.column.source")}
              disabled={!fileOpen}
              mode={sourceDirectionMode}
              onChange={onSourceDirectionModeChange}
            />
            <DirectionModeRow
              label={t("editor.column.target")}
              disabled={!fileOpen}
              mode={targetDirectionMode}
              onChange={onTargetDirectionModeChange}
            />
          </div>

          <Separator />
          <div className="flex flex-col gap-2">
            <SectionLabel>{t("editor.view.fontSize")}</SectionLabel>
            <FontSizeRow
              label={t("editor.column.source")}
              value={sourceFontSize}
              disabled={!fileOpen}
              onChange={onSourceFontSizeChange}
            />
            <FontSizeRow
              label={t("editor.column.target")}
              value={targetFontSize}
              disabled={!fileOpen}
              onChange={onTargetFontSizeChange}
            />
            {/* AQU-2263: a file's size overrides the app font size from
                Preferences, so say what that default is, and put both columns
                back on it in one step. */}
            <div className={cn("flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-muted-foreground", !fileOpen && "opacity-50")}>
              <span data-testid="font-size-default" className="whitespace-nowrap">
                {t("editor.view.fontSizeDefault", { size: defaultFontSize })}
              </span>
              {(sourceFontSizeExplicit || targetFontSizeExplicit) && (onSourceFontSizeReset || onTargetFontSizeReset) ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="-ms-1.5 h-auto px-1.5 py-0.5 text-xs"
                  disabled={!fileOpen}
                  onClick={() => {
                    if (sourceFontSizeExplicit) onSourceFontSizeReset?.()
                    if (targetFontSizeExplicit) onTargetFontSizeReset?.()
                  }}
                >
                  <RotateCcw className="size-3" aria-hidden />
                  {t("editor.view.fontSizeReset")}
                </Button>
              ) : null}
            </div>
          </div>

          {/* AQU-1191: a device setting, not a file one — it stays usable with
              no file open, and it is stored per browser like the rest of this
              popover. */}
          <Separator />
          <div className="flex flex-col gap-2">
            <SectionLabel>{t("editor.view.lowMemory")}</SectionLabel>
            <SegmentTabs<LowMemoryMode>
              value={lowMemoryMode}
              onValueChange={setLowMemoryMode}
              aria-label={t("editor.view.lowMemory")}
              listClassName="w-full"
              options={[
                { label: t("editor.view.lowMemoryAuto"), value: "auto" },
                { label: t("editor.view.lowMemoryOn"), value: "on" },
                { label: t("editor.view.lowMemoryOff"), value: "off" },
              ]}
            />
          </div>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
})

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <div className="text-xs font-medium text-muted-foreground">
      {children}
    </div>
  )
}

function SwitchRow({
  id,
  label,
  checked,
  disabled,
  onCheckedChange,
}: {
  id: string
  label: string
  checked: boolean
  disabled?: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    <Field orientation="horizontal" data-disabled={disabled || undefined}>
      <FieldLabel htmlFor={id} className="font-normal">
        {label}
      </FieldLabel>
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onCheckedChange(next)}
        aria-label={label}
      />
    </Field>
  )
}

function FontSizeRow({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string
  value: number
  disabled: boolean
  onChange: (v: number) => void
}) {
  const t = useT()
  const side = label.toLowerCase()
  return (
    <div
      className={cn(
        "flex select-none items-center justify-between gap-2 text-sm",
        disabled && "opacity-50",
      )}
    >
      <span>{label}</span>
      <span className="flex items-center gap-1">
        <AppTooltip content={t("editor.view.decreaseFontSize", { side })}>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("editor.view.decreaseFontSize", { side })}
            disabled={disabled || value <= MIN_FONT_SIZE}
            onClick={() => onChange(Math.max(MIN_FONT_SIZE, value - FONT_SIZE_STEP))}
            className="size-5"
          >
            <span className="text-[11px] leading-none select-none">A−</span>
          </Button>
        </AppTooltip>
        <span className="w-9 text-center text-[10px] tabular-nums text-muted-foreground">{value}px</span>
        <AppTooltip content={t("editor.view.increaseFontSize", { side })}>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("editor.view.increaseFontSize", { side })}
            disabled={disabled || value >= MAX_FONT_SIZE}
            onClick={() => onChange(Math.min(MAX_FONT_SIZE, value + FONT_SIZE_STEP))}
            className="size-5"
          >
            <span className="text-[11px] leading-none select-none">A+</span>
          </Button>
        </AppTooltip>
      </span>
    </div>
  )
}

function DirectionModeRow({
  label,
  mode,
  disabled,
  onChange,
}: {
  label: string
  mode: DirectionMode
  disabled: boolean
  onChange: (mode: DirectionMode) => void
}) {
  const t = useT()
  return (
    <div className={cn("flex flex-col gap-1.5", disabled && "opacity-50")}>
      <span className="text-sm">{label}</span>
      <SegmentTabs<DirectionMode>
        value={mode}
        onValueChange={onChange}
        aria-label={t("editor.view.directionOf", { side: label })}
        listClassName="w-full"
        options={[
          { label: t("editor.view.directionAuto"), value: "auto", disabled },
          { label: "LTR", value: "ltr", disabled },
          { label: "RTL", value: "rtl", disabled },
        ]}
      />
    </div>
  )
}

interface DirectionMismatchInput {
  sourceMode: DirectionMode
  targetMode: DirectionMode
  sourceSummary?: TextDirectionSummary | null
  targetSummary?: TextDirectionSummary | null
}

interface DirectionMismatch {
  side: "source" | "target"
  forced: TextDirection
  detected: TextDirectionSummary
}

function getManualDirectionMismatch({
  sourceMode,
  targetMode,
  sourceSummary,
  targetSummary,
}: DirectionMismatchInput): DirectionMismatch | null {
  return (
    getManualDirectionMismatchForSide("target", targetMode, targetSummary) ??
    getManualDirectionMismatchForSide("source", sourceMode, sourceSummary)
  )
}

function getManualDirectionMismatchForSide(
  side: "source" | "target",
  mode: DirectionMode,
  summary?: TextDirectionSummary | null,
): DirectionMismatch | null {
  if (mode === "auto" || summary == null) return null
  if (summary === mode) return null
  return { side, forced: mode, detected: summary }
}

function sideLabelKey(side: "source" | "target"): MessageKey {
  return side === "source" ? "editor.column.source" : "editor.column.target"
}

function directionNameKey(direction: TextDirection): MessageKey {
  return direction === "rtl" ? "editor.view.dirRtl" : "editor.view.dirLtr"
}

function detectedDirectionNameKey(direction: TextDirectionSummary): MessageKey {
  if (direction === "mixed") return "editor.view.dirMixed"
  return directionNameKey(direction)
}
