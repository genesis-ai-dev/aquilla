// What a track is CALLED on screen. Stored names stay English (tracks.ts,
// track-names.ts); only a name nobody has changed is shown translated.

import type { MessageKey } from "@/lib/i18n/messages/en"
import type { TFunction } from "@/lib/i18n/I18nProvider"
import { SOURCE_CUES_TRACK_NAME, TRACK_KIND_LABELS, type TimelineTrack, type TrackKind } from "./tracks"

const DERIVED_NAME_KEYS: Partial<Record<TrackKind, MessageKey>> = {
  "source-subtitles": "editor.source.textAria",
  "source-audio": "editor.timeline.laneSourceAudio",
  "target-subtitles": "editor.timeline.trackTargetText",
  "target-audio": "editor.timeline.laneTargetAudio",
}

export function trackDisplayName(track: Pick<TimelineTrack, "kind" | "name">, t: TFunction): string {
  const derivedKey = DERIVED_NAME_KEYS[track.kind]
  if (derivedKey) {
    if (track.name === TRACK_KIND_LABELS[track.kind]) return t(derivedKey)
    if (track.kind === "source-audio" && track.name === SOURCE_CUES_TRACK_NAME) return t("editor.timeline.trackSourceCues")
    return track.name
  }
  // The names `nextTrackName` and `nextFolderName` hand out.
  const numbered = /^(Track|Folder)(?: ([1-9]\d*))?$/.exec(track.name)
  if (!numbered) return track.name
  const [, stem, number] = numbered
  if (stem === "Track") {
    return number ? t("editor.timeline.trackDefaultNumbered", { number }) : t("editor.timeline.trackDefault")
  }
  return number ? t("editor.timeline.folderDefaultNumbered", { number }) : t("editor.timeline.trackAddFolder")
}
