'use no memo'
// "Only these people validate / approve": tick project members in a bottom sheet, Save at the bottom. The same list the
// website offers (its MemberMultiSelect): the project's members by username, plus any name already saved that has
// since left the project (kept ticked, so saving never drops someone silently). None ticked = anyone with the role.

import { Button, ListGroup, Separator, type BottomSheetRef } from 'heroui-native'
import { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import { Sheet, SheetText } from '../Sheet'
import { namedChoices, toggleName } from './pick'
import { Tick } from '../choice'

export function usePeoplePick() {
  const ref = useRef<BottomSheetRef>(null)
  const [p, setP] = useState<{ title: string; sub: string; names: string[]; gone: string[]; clearLabel?: string; saveLabel?: string; note?: (n: number) => string; empty?: string } | undefined>(undefined)
  const [ticked, setTicked] = useState<string[]>([])
  const done = useRef<((names: string[]) => void) | undefined>(undefined)
  const [opened, setOpened] = useState(0)
  useEffect(() => {
    if (opened) void ref.current?.present()
  }, [opened])
  /** `clearLabel`, `saveLabel`, `note` and `empty` reword the sheet for another use (who else gets a new language). */
  const open = (o: { title: string; sub: string; members: string[]; saved: string[]; clearLabel?: string; saveLabel?: string; note?: (n: number) => string; empty?: string }, onSave: (names: string[]) => void) => {
    done.current = onSave
    setP({ title: o.title, sub: o.sub, names: namedChoices(o.members, o.saved), gone: o.saved.filter((n) => !o.members.includes(n)), clearLabel: o.clearLabel, saveLabel: o.saveLabel, note: o.note, empty: o.empty })
    setTicked(o.saved)
    setOpened((n) => n + 1)
  }
  const sheet = (
    <Sheet
      sheetRef={ref}
      title={p?.title ?? ''}
      sub={p?.sub}
      detents={[0.6, 1]}
      footer={
        <>
          <Button variant="secondary" className="flex-1" onPress={() => setTicked([])}>
            {p?.clearLabel ?? 'Anyone'}
          </Button>
          <Button
            className="flex-1"
            onPress={() => {
              void ref.current?.dismiss()
              done.current?.(ticked)
            }}
          >
            {p?.saveLabel ?? 'Save'}
          </Button>
        </>
      }
    >
      {p && p.names.length === 0 ? <SheetText>{p.empty ?? 'No members yet. Add people in Members first.'}</SheetText> : null}
      {p && p.names.length ? (
        <ListGroup>
          {p.names.map((n, i) => (
            <View key={n}>
              {i > 0 ? <Separator className="mx-4" /> : null}
              <ListGroup.Item onPress={() => setTicked((t) => toggleName(t, n, !t.includes(n)))} accessibilityRole="checkbox" accessibilityState={{ checked: ticked.includes(n) }}>
                <ListGroup.ItemContent>
                  <ListGroup.ItemTitle>{n}</ListGroup.ItemTitle>
                  {p.gone.includes(n) ? <ListGroup.ItemDescription>No longer a member</ListGroup.ItemDescription> : null}
                </ListGroup.ItemContent>
                <Tick on={ticked.includes(n)} onChange={(on) => setTicked((t) => toggleName(t, n, on))} />
              </ListGroup.Item>
            </View>
          ))}
        </ListGroup>
      ) : null}
      <SheetText>{p?.note ? p.note(ticked.length) : ticked.length ? `${ticked.length} ticked: only they can do this, if their role allows it.` : 'None ticked: anyone with the role can.'}</SheetText>
    </Sheet>
  )
  return { open, sheet }
}
