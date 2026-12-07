// The dubbing-episode import preview. (COMEANDSEE slice 2, Media Redesign
// board 78 B and 78.2; Q86, Q106)
//
// Shown by the Import window when a dropped batch is one episode's files: two
// subtitle files (one of them a VTT, the cue file), at most two character
// sheets and a film. Each file's row says what it holds and the role guessed
// for it, with a menu to change it; the box below says the two files the
// import makes, linked, and where their characters come from; an amber note
// lists the characters only the dub sheet names. "Import 2 files" hands the plan back to
// the Import window, which closes and lets the workspace run today's steps.
//
// Fallback (weak hardware): everything here was parsed once, locally, when the
// files were dropped; changing a role re-plans from those parses (the
// auto-linker over a full episode is ~60 ms), never re-reads a file.

import { useMemo, useState, type ReactNode } from "react"
import { AudioLines, Captions, FileAudio, FileText, Film, Sheet, Users } from "lucide-react"

import { FileLinkMark } from "@/components/FileRow"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  changeRole,
  characterKey,
  episodeClock,
  episodeNameFrom,
  inputFacts,
  planEpisode,
  roleOptions,
  type EpisodeInput,
  type EpisodePlan,
  type EpisodeRole,
} from "@/lib/dub/dub-episode-import"
import { useT } from "@/lib/i18n/I18nProvider"

type T = ReturnType<typeof useT>

const ROLE_ORDER: Record<EpisodeRole, number> = { subtitles: 0, cues: 1, sheet: 2, cueSheet: 3, film: 4, none: 5 }
const DUB_SHEET_ORDER = 3

function roleLabel(t: T, role: EpisodeRole): string {
  switch (role) {
    case "subtitles": return t("importExport.dubEpisode.roleSubtitles")
    case "cues": return t("importExport.dubEpisode.roleCues")
    case "sheet": return t("importExport.dubEpisode.roleSheet")
    case "cueSheet": return t("importExport.dubEpisode.roleDubSheet")
    case "film": return t("importExport.dubEpisode.roleFilm")
    case "none": return t("importExport.dubEpisode.roleNone")
  }
}

/** What a file holds, read for the role it has now (a left-out file reads as
 *  what it would be by default). */
function holds(t: T, input: EpisodeInput, role: EpisodeRole, plan: EpisodePlan | null): string {
  const facts = inputFacts(input)
  if (facts.heard && (role === "cues" || (role === "none" && facts.heard.allSpeakers))) {
    return t(facts.heard.allSpeakers ? "importExport.dubEpisode.holdsCues" : "importExport.dubEpisode.holdsCuesPlain",
      { count: facts.heard.lines })
  }
  if (facts.sheet === null) return t("importExport.dubEpisode.holdsSheetNotUsed")
  if (facts.subtitles) {
    return t("importExport.dubEpisode.holdsSubtitles", {
      count: facts.subtitles.lines,
      from: episodeClock(facts.subtitles.firstStartSec),
      to: episodeClock(facts.subtitles.lastEndSec),
    })
  }
  if (facts.sheet) {
    const what = t(facts.sheet.hasCamera ? "importExport.dubEpisode.holdsSheetCamera" : "importExport.dubEpisode.holdsSheet", {
      count: facts.sheet.rows,
      characters: facts.sheet.characters,
    })
    const dubSheet = plan?.dubSheet
    if (role === "cueSheet" && dubSheet?.from === "sheet" && !dubSheet.fits) {
      return `${what} · ${t("importExport.dubEpisode.cueSheetNoFit", { count: dubSheet.unmatchedRows })}`
    }
    return what
  }
  if (facts.film) {
    return facts.film.durationSec != null
      ? t("importExport.dubEpisode.holdsFilm", { length: episodeClock(facts.film.durationSec) })
      : t("importExport.dubEpisode.holdsFilmUnknown")
  }
  return ""
}

const MAKES_DUB = {
  speakers: "importExport.dubEpisode.makesDub",
  dubSheet: "importExport.dubEpisode.makesDubSheet",
  links: "importExport.dubEpisode.makesDubLinks",
  none: "importExport.dubEpisode.makesDubNone",
} as const

/** Where each file's characters come from, in one plain sentence. */
function charactersKey(plan: EpisodePlan) {
  switch (plan.characters) {
    case "speakers":
      return plan.sheet ? "importExport.dubEpisode.charactersSpeakers" : "importExport.dubEpisode.charactersSpeakersNoSheet"
    case "dubSheet":
      return plan.sheet ? "importExport.dubEpisode.charactersDubSheet" : "importExport.dubEpisode.charactersDubSheetNoSheet"
    case "links":
      return "importExport.dubEpisode.charactersLinks"
    case "none":
      return "importExport.dubEpisode.charactersNone"
  }
}

function iconFor(input: EpisodeInput, role: EpisodeRole) {
  if (input.kind === "film") return Film
  if (input.kind === "sheet") return Sheet
  return role === "cues" ? AudioLines : Captions
}

function Row({ icon: Icon, name, detail, role, testId }: {
  icon: typeof Film
  name: string
  detail: string
  role: ReactNode
  testId: string
}) {
  return (
    <li className="grid grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2.5 border-b border-border px-2.5 py-2 last:border-b-0 sm:grid-cols-[18px_minmax(0,1fr)_180px]"
      data-testid={testId}>
      <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium">{name}</span>
        <span className="text-xs text-muted-foreground">{detail}</span>
      </span>
      {role}
    </li>
  )
}

export interface DubEpisodeImportPreviewProps {
  inputs: readonly EpisodeInput[]
  /** The roles read from the files' contents (`detectEpisodeRoles`). */
  initialRoles: ReadonlyMap<string, EpisodeRole>
  onCancel(): void
  /** "Import 2 files": the plan as it stands, and each file's role. */
  onImport(plan: EpisodePlan, roles: ReadonlyMap<string, EpisodeRole>): void
}

export function DubEpisodeImportPreview({ inputs, initialRoles, onCancel, onImport }: DubEpisodeImportPreviewProps) {
  const t = useT()
  const [roles, setRoles] = useState<ReadonlyMap<string, EpisodeRole>>(initialRoles)
  // D8: the cue file's speakers as the Dub's sheet, or left out.
  const [speakersLeftOut, setSpeakersLeftOut] = useState(false)
  // Review, Dec 7: "Leave out" belongs to the speakers row, which a dropped
  // Dub sheet replaces; once that row is gone the choice no longer applies.
  const leaveOutSpeakers = speakersLeftOut && !inputs.some((i) => roles.get(i.key) === "cueSheet")
  const plan = useMemo(() => planEpisode(inputs, roles, { ignoreSpeakers: leaveOutSpeakers }), [inputs, roles, leaveOutSpeakers])
  // The description names the episode before the roles settle too.
  const subtitleInput = inputs.find((i) => roles.get(i.key) === "subtitles")
    ?? inputs.find((i) => initialRoles.get(i.key) === "subtitles")
  const episode = plan?.episodeName ?? (subtitleInput ? episodeNameFrom(subtitleInput.name) : "")

  const roleMenu = (input: EpisodeInput) => {
    const role = roles.get(input.key) ?? "none"
    const options = roleOptions(input)
    const items = Object.fromEntries(options.map((o) => [o, roleLabel(t, o)]))
    return (
      <Select
        value={role}
        items={items}
        onValueChange={(next) => {
          if (next != null && next !== role) setRoles(changeRole(inputs, roles, input.key, next as EpisodeRole))
        }}
      >
        <SelectTrigger size="sm" className="w-full min-w-0 bg-background"
          aria-label={t("importExport.dubEpisode.roleMenu", { fileName: input.name })}
          data-testid={`dub-episode-role-${input.key}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => <SelectItem key={o} value={o}>{roleLabel(t, o)}</SelectItem>)}
        </SelectContent>
      </Select>
    )
  }

  // Board order: subtitles, cue file, subtitle sheet, dub sheet, film; files
  // left out last. The Dub character sheet is the cue file's own speakers, not
  // a file, so its row has no menu.
  const entries: { order: number; node: ReactNode }[] = inputs.map((input) => {
    const role = roles.get(input.key) ?? "none"
    return {
      order: ROLE_ORDER[role],
      node: <Row key={input.key} icon={iconFor(input, role)} name={input.name} detail={holds(t, input, role, plan)}
        role={roleOptions(input).length > 1
          ? roleMenu(input)
          : <span className="px-2.5 text-sm text-muted-foreground">{t("importExport.dubEpisode.roleNotUsed")}</span>}
        testId={`dub-episode-row-${input.key}`} />,
    }
  })
  // The cue file's speakers, when it has them and no dropped Dub sheet
  // stands in for them: a row of their own, with the same menu (D8, board 78 B:
  // "Dub character sheet ▾"), so they can be left out like any input.
  const speakersFile = inputs.find((i) => roles.get(i.key) === "cues")
  const speakerCount = speakersFile?.heardCues
    ? new Set(speakersFile.heardCues.map((c) => (c.speaker ?? "").trim()).filter(Boolean).map(characterKey)).size
    : 0
  const droppedDubSheet = inputs.some((i) => roles.get(i.key) === "cueSheet")
  if (speakersFile && speakerCount > 0 && !droppedDubSheet) {
    const role: EpisodeRole = speakersLeftOut ? "none" : "cueSheet"
    const items = { cueSheet: roleLabel(t, "cueSheet"), none: roleLabel(t, "none") }
    entries.push({
      order: speakersLeftOut ? ROLE_ORDER.none : DUB_SHEET_ORDER,
      node: <Row key="dub-sheet" icon={Users} name={t("importExport.dubEpisode.dubSheetName", { fileName: speakersFile.name })}
        detail={t("importExport.dubEpisode.holdsDubSheet", { count: speakerCount })}
        role={
          <Select value={role} items={items} onValueChange={(next) => setSpeakersLeftOut(next === "none")}>
            <SelectTrigger size="sm" className="w-full min-w-0 bg-background"
              aria-label={t("importExport.dubEpisode.roleMenu", { fileName: t("importExport.dubEpisode.dubSheetName", { fileName: speakersFile.name }) })}
              data-testid="dub-episode-role-dub-sheet">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="cueSheet">{items.cueSheet}</SelectItem>
              <SelectItem value="none">{items.none}</SelectItem>
            </SelectContent>
          </Select>
        }
        testId="dub-episode-row-dub-sheet" />,
    })
  }
  const rows = entries.sort((a, b) => a.order - b.order).map((e) => e.node)

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancel() }}>
      <DialogContent className="sm:max-w-2xl" data-testid="dub-episode-preview">
        <DialogHeader>
          <DialogTitle>{t("importExport.dubEpisode.title")}</DialogTitle>
          <DialogDescription>{t("importExport.dubEpisode.description", { episode })}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex flex-col gap-4">
            <ul aria-label={t("importExport.dubEpisode.list")} className="overflow-hidden rounded-md border border-border">
              {rows}
            </ul>
            {plan ? (
              <div className="flex flex-col gap-1.5 rounded-lg bg-muted px-3 py-2.5 text-sm" data-testid="dub-episode-makes">
                <span className="font-semibold">{t("importExport.dubEpisode.makesTitle")}</span>
                <span className="flex min-w-0 flex-wrap items-center gap-x-1.5" data-testid="dub-episode-makes-subtitles">
                  <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 truncate">{plan.subtitlesName}</span>
                  <span className="text-muted-foreground">
                    {t(plan.sheet ? "importExport.dubEpisode.makesSubtitles" : "importExport.dubEpisode.makesSubtitlesNoSheet",
                      { count: plan.subtitles.lines })}
                  </span>
                  <FileLinkMark direction="to" otherName={plan.dubName} />
                </span>
                <span className="flex min-w-0 flex-wrap items-center gap-x-1.5" data-testid="dub-episode-makes-dub">
                  <FileAudio className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 truncate">{plan.dubName}</span>
                  <span className="text-muted-foreground">{t(MAKES_DUB[plan.characters], { count: plan.cues.lines })}</span>
                  <FileLinkMark direction="from" otherName={plan.subtitlesName} />
                </span>
                <span className="text-muted-foreground" data-testid="dub-episode-characters">
                  {t(charactersKey(plan))}
                </span>
                <span className="text-muted-foreground" data-testid="dub-episode-line-up">
                  {/* D7: "Both follow the film" only when there is a film. */}
                  {t(plan.film ? "importExport.dubEpisode.lineUp" : "importExport.dubEpisode.lineUpNoFilm", {
                    matched: t("importExport.dubEpisode.lineUpMatched", { count: plan.lineUp.matched }),
                    unmatched: t("importExport.dubEpisode.lineUpUnmatched", { count: plan.lineUp.unmatched }),
                  })}
                </span>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground" data-testid="dub-episode-incomplete">
                {t("importExport.dubEpisode.incomplete")}
              </p>
            )}
            {plan && plan.dubOnly.length > 0 && (
              <div className="flex flex-col gap-1 rounded-lg border border-amber-500 px-3 py-2.5 text-sm" data-testid="dub-episode-dub-only">
                <span className="font-semibold text-amber-700 dark:text-amber-400">
                  {t("importExport.dubEpisode.dubOnlyTitle", { count: plan.dubOnly.length })}
                </span>
                <span className="text-foreground/80">
                  {plan.dubOnly.map((c) => t("importExport.dubEpisode.dubOnlyLines", { name: c.name, count: c.lines })).join(" · ")}
                </span>
                <span className="text-foreground/80">
                  {t("importExport.dubEpisode.dubOnlyNote")}
                  {plan.dubTakesCamera && <> {t("importExport.dubEpisode.dubOnlyCamera")}</>}
                </span>
              </div>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>{t("common.cancel")}</Button>
          <Button disabled={!plan} onClick={() => { if (plan) onImport(plan, roles) }} data-testid="dub-episode-import">
            {t("importExport.dubEpisode.import")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
