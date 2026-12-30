'use no memo'
// The React Compiler would cache what these screens read from the project store, whose object never changes
// identity; they re-render on every store change instead (useProject subscribes), and lists bind rows lazily.

// A function that keeps its place in area 3's menus but whose own screen another area designs (audio, footnotes,
// file details…). The sheet says so plainly instead of pretending.

import { usePalette } from '../../design/aquilla'
import { useNav, useParams } from '../../app/routes'
import { SheetScreen } from '../../ui/sheet'
import { T } from '../../ui/T'

export function ElsewhereSheet() {
  const p = usePalette()
  const nav = useNav()
  const params = useParams('Elsewhere')
  return (
    <SheetScreen title={params.title} onClose={() => nav.goBack()}>
      <T t="body" color={p.slate} layout={{ paddingHorizontal: 22, paddingTop: 4 }}>{params.text}</T>
    </SheetScreen>
  )
}
