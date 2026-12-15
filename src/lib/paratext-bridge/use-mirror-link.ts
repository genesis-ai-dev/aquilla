// The Aquilla project a Paratext project on this computer was opened as, if any.

import { useEffect, useMemo, useState } from "react"
import { otherCopies } from "./copies"
import { bridgeStore, type MirrorLink } from "./store"
import type { BridgeProject } from "./use-paratext-discovery"

/** Where "Open project" goes: the mirrored project's editor (on `bookCode` when
 *  given and present there), else the import flow. */
export function openTarget(project: BridgeProject, link: MirrorLink | null, bookCode?: string): string {
  if (link) {
    const codes = [...(bookCode ? [bookCode] : []), ...project.books.map((b) => b.code)]
    const fileId = codes.map((code) => link.books[code]?.fileId).find(Boolean)
    return fileId ? `/project/${link.projectId}/editor/file/${fileId}` : `/project/${link.projectId}/editor`
  }
  return `/paratext/open?${new URLSearchParams({ project: project.path }).toString()}`
}

export function useMirrorLink(project: BridgeProject | null, projects: BridgeProject[]) {
  const [link, setLink] = useState<MirrorLink | null>(null)
  const stateId = project?.stateId ?? null
  useEffect(() => {
    if (!stateId) return
    let cancelled = false
    void bridgeStore.link(stateId).then((l) => { if (!cancelled) setLink(l) }).catch(() => undefined)
    return () => { cancelled = true }
  }, [stateId])

  // Other folders holding this project, and the link of whichever of them
  // Aquilla writes to: opening this copy then goes to that Aquilla project.
  const others = useMemo(() => (project ? otherCopies(project, projects) : []), [project, projects])
  const [otherLink, setOtherLink] = useState<MirrorLink | null>(null)
  useEffect(() => {
    let cancelled = false
    void (async () => {
      let found: MirrorLink | null = null
      for (const o of others) found ??= await bridgeStore.link(o.stateId).catch(() => null)
      if (!cancelled) setOtherLink(found)
    })()
    return () => { cancelled = true }
  }, [others])

  const onMoved = (moved: MirrorLink) => { setLink(moved); setOtherLink(null) }
  return { link, otherLink, liveLink: link ?? otherLink, others, onMoved }
}
