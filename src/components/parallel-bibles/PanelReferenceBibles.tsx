// The reference Bibles inside the Parallels panel, for the verse the panel is
// on, else the one the editor tracks.
//
// Its own component so that the workspace does not read which verse the panel
// is on: that changes on every click and every keystroke in the verse, and the
// workspace is far too large to render that often.

import type { ComponentProps } from "react"
import { useActiveParallelLabel } from "@/lib/parallels/parallels-store"
import { ReferenceBibles, parseCanonicalRef } from "./ReferenceBibles"

export function PanelReferenceBibles(props: ComponentProps<typeof ReferenceBibles>) {
  const label = useActiveParallelLabel()
  const trackedRef = label && parseCanonicalRef(label) ? label : props.trackedRef
  return <ReferenceBibles {...props} trackedRef={trackedRef} />
}
