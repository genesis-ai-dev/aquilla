import type { MouseEventHandler, ReactNode } from "react"
import { useEditorState, type Editor as TiptapEditor } from "@tiptap/react"
import { Bold, Code, Highlighter, Italic, Strikethrough, Underline as UnderlineIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { AppTooltip } from "@/components/ui/tooltip"
import { WordsThatFitMenu } from "@/components/WordsThatFitMenu"
import type { ForecastClient } from "@/lib/forecast/forecast-client"
import { useT } from "@/lib/i18n/I18nProvider"
import { cn } from "@/lib/utils"

const MARKS = ["bold", "italic", "underline", "strike", "highlight", "code"] as const
type Mark = (typeof MARKS)[number]

/** Bit 0 = "there is a selection"; bits 1.. = which of MARKS are active on it. */
const HAS_SELECTION = 1
const markBit = (mark: Mark) => 2 << MARKS.indexOf(mark)

/**
 * What the toolbar shows, as one number, so `useEditorState` re-renders it
 * only when that changes. With a collapsed selection the bubble is hidden
 * (`shouldShow` on the BubbleMenu wants `from !== to`), so the answer is a
 * constant 0 and typing does not render this component at all.
 */
function formattingToolbarState(editor: Pick<TiptapEditor, "state" | "isActive"> | null): number {
  if (!editor || editor.state.selection.empty) return 0
  let state = HAS_SELECTION
  for (const mark of MARKS) if (editor.isActive(mark)) state |= markBit(mark)
  return state
}

/**
 * The same answer, but also for a collapsed caret (AQU-2874). The rail's
 * formatting menu toggles marks at the caret for what is typed next, so its
 * buttons must draw the caret's stored marks — which `formattingToolbarState`
 * deliberately reports as "nothing" so that typing cannot render the hidden
 * bubble. Only mounted while that menu is open ("closed is unmounted",
 * decision 0013), so typing with it shut still renders nothing.
 */
function markToolbarState(editor: Pick<TiptapEditor, "state" | "isActive"> | null): number {
  if (!editor) return 0
  let state = editor.state.selection.empty ? 0 : HAS_SELECTION
  for (const mark of MARKS) if (editor.isActive(mark)) state |= markBit(mark)
  return state
}

/**
 * The five mark buttons, shared by the selection bubble and the cell action
 * rail's formatting menu (AQU-2874). Subscribes to exactly what it draws
 * (AQU-2654, decision 0013 "subscribe to what you render").
 *
 * Every button runs its command through `.chain().focus()`, so it works both
 * over a selection (marks the selection) and at a collapsed caret (sets the
 * stored mark for what is typed next) — and it brings the caret back when the
 * click moved focus into a menu.
 */
export function FormattingMarkButtons({ editor }: { editor: TiptapEditor }) {
  const t = useT()
  const state = useEditorState({ editor, selector: ({ editor: current }) => markToolbarState(current) })
  const active = (mark: Mark) => Boolean(state & markBit(mark))
  const markButton = (
    mark: Mark,
    label: string,
    tooltip: string,
    icon: ReactNode,
    run: () => void,
  ) => (
    <AppTooltip content={tooltip}>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={run}
        aria-label={label}
        aria-pressed={active(mark)}
        className={cn("rounded-md", active(mark) && "bg-accent")}
      >
        {icon}
      </Button>
    </AppTooltip>
  )
  return (
    <>
      {markButton(
        "bold",
        t("editor.format.bold"),
        t("editor.format.boldTooltip"),
        <Bold className="h-3 w-3" />,
        () => editor.chain().focus().toggleBold().run(),
      )}
      {markButton(
        "italic",
        t("editor.format.italic"),
        t("editor.format.italicTooltip"),
        <Italic className="h-3 w-3" />,
        () => editor.chain().focus().toggleItalic().run(),
      )}
      {markButton(
        "underline",
        t("editor.format.underline"),
        t("editor.format.underlineTooltip"),
        <UnderlineIcon className="h-3 w-3" />,
        () => editor.chain().focus().toggleUnderline().run(),
      )}
      {markButton(
        "strike",
        t("editor.format.strikethrough"),
        t("editor.format.strikethrough"),
        <Strikethrough className="h-3 w-3" />,
        () => editor.chain().focus().toggleStrike().run(),
      )}
      {markButton(
        "highlight",
        t("editor.format.highlight"),
        t("editor.format.highlightTooltip"),
        <Highlighter className="h-3 w-3" />,
        () => editor.chain().focus().toggleMark("highlight").run(),
      )}
      {markButton(
        "code",
        t("editor.format.code"),
        t("editor.format.code"),
        <Code className="h-3 w-3" />,
        () => editor.chain().focus().toggleCode().run(),
      )}
    </>
  )
}

interface FormattingBubbleToolbarProps {
  editor: TiptapEditor
  /** Keeps the selection while a toolbar button is pressed. */
  onMouseDown: MouseEventHandler<HTMLDivElement>
  /** The project thesaurus button; absent when forecasting is off. */
  forecastClient?: ForecastClient
  cellId: string
}

/**
 * The selection bubble's formatting buttons (AQU-2654, decision 0013
 * "subscribe to what you render" and "closed is unmounted").
 *
 * These lived inline in TranslatedEditor, which re-rendered itself on every
 * ProseMirror transaction so the buttons' pressed state could follow the
 * selection — five tooltips and buttons, and the editor around them, per
 * keystroke. The toolbar now subscribes to exactly what it draws, and mounts
 * its buttons only while there is a selection for the bubble to show them on.
 */
export function FormattingBubbleToolbar({ editor, onMouseDown, forecastClient, cellId }: FormattingBubbleToolbarProps) {
  const state = useEditorState({ editor, selector: ({ editor: current }) => formattingToolbarState(current) })
  if (!(state & HAS_SELECTION)) return null
  return (
    // `relative z-30`: the row's floating action rail is z-20 and, since
    // round 5 made the mic/upload/TTS buttons permanent rather than
    // appearing only on an empty untranslated line, it is wide enough to
    // reach across this toolbar. Without a higher layer the rail's
    // buttons sit on top and swallow clicks meant for Bold/Inline
    // code/… — a formatting button that simply would not take.
    <div
      data-testid="formatting-bubble-menu"
      className="relative z-30 flex gap-0.5 rounded-lg bg-card p-0.5"
      onMouseDown={onMouseDown}
    >
      <FormattingMarkButtons editor={editor} />
      {forecastClient && <WordsThatFitMenu editor={editor} client={forecastClient} cellId={cellId} />}
    </div>
  )
}
