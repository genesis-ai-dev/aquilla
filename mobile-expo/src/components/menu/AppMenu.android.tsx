// The small dropdown menu (q298) on Android: Expo UI's Material 3 menu, as `@expo/ui/community/menu` draws it, but
// its Compose host is themed from the app's tokens (Aquilla blue, its surfaces) rather than the phone's wallpaper,
// which made the chosen row purple. Same props as MenuView; one level of inline groups, no submenus.
import { Box, DropdownMenuGroup, DropdownMenuItem, DropdownMenuPopup, Host, Icon, RNHostView, SelectableDropdownMenuItem, Spacer, Text as ComposeText, type MaterialColors } from '@expo/ui/jetpack-compose'
import { height, verticalScroll } from '@expo/ui/jetpack-compose/modifiers'
import type { MenuAction, MenuComponentProps } from '@expo/ui/community/menu'
import { useThemeColor } from 'heroui-native'
import { Fragment, useCallback, useRef, useState } from 'react'
import { Pressable, View, useColorScheme } from 'react-native'

// eslint-disable-next-line @typescript-eslint/no-require-imports
const CHECK_ICON = require('./check.xml') // Expo UI's own check (its assets folder isn't exported)

/** '#RRGGBB' or '#RRGGBBAA' → '#RRGGBBAA', the form Compose's colour roles take. */
const rgba = (c: string): `#${string}` => (/^#[0-9a-f]{6}$/i.test(c) ? `${c}FF` : c).toUpperCase() as `#${string}`

function useAppMenuColors(): Partial<MaterialColors> {
  const [surface, foreground, muted, accent, accentFg, accentSoft, danger] = useThemeColor(['surface', 'foreground', 'muted', 'accent', 'accent-foreground', 'accent-soft', 'danger'])
  const s = rgba(surface)
  return {
    primary: rgba(accent),
    onPrimary: rgba(accentFg),
    // The chosen row: the app's soft blue with blue text, as a selected row elsewhere
    tertiaryContainer: rgba(accentSoft),
    onTertiaryContainer: rgba(accent),
    secondaryContainer: rgba(accentSoft),
    onSecondaryContainer: rgba(accent),
    surface: s,
    surfaceContainerLowest: s,
    surfaceContainerLow: s,
    surfaceContainer: s,
    surfaceContainerHigh: s,
    surfaceContainerHighest: s,
    onSurface: rgba(foreground),
    onSurfaceVariant: rgba(muted),
    error: rgba(danger),
  }
}

type Group = { key: string; actions: MenuAction[] }

function groupsOf(actions: MenuAction[]): Group[] {
  const groups: Group[] = []
  let run: MenuAction[] = []
  let key = '^'
  for (const a of actions) {
    if (a.attributes?.hidden) continue
    if (a.displayInline && a.subactions?.length) {
      if (run.length) groups.push({ key, actions: run })
      run = []
      groups.push({ key: a.id ?? a.title, actions: a.subactions.filter((x) => !x.attributes?.hidden) })
      key = `${a.id ?? a.title}$`
    } else run.push(a)
  }
  if (run.length) groups.push({ key, actions: run })
  return groups
}

export function AppMenu({ actions, onPressAction, onOpenMenu, onCloseMenu, shouldOpenOnLongPress, style, children, testID }: MenuComponentProps) {
  const colors = useAppMenuColors()
  const dark = useColorScheme() === 'dark'
  const [expanded, setExpanded] = useState(false)
  const open_ = useRef(false)
  const open = useCallback(() => {
    if (open_.current) return
    open_.current = true
    setExpanded(true)
    onOpenMenu?.()
  }, [onOpenMenu])
  const dismiss = useCallback(() => {
    if (!open_.current) return
    open_.current = false
    setExpanded(false)
    onCloseMenu?.()
  }, [onCloseMenu])
  const pick = (a: MenuAction) => {
    onPressAction?.({ nativeEvent: { event: a.id ?? a.title } })
    dismiss()
  }
  const groups = groupsOf(actions)
  return (
    <View style={style} testID={testID}>
      <Host colorScheme={dark ? 'dark' : 'light'} colorOverrides={colors} matchContents>
        <Box>
          <RNHostView matchContents>
            <Pressable onPress={shouldOpenOnLongPress ? undefined : open} onLongPress={shouldOpenOnLongPress ? open : undefined} android_disableSound focusable={false} accessible={false}>
              {children}
            </Pressable>
          </RNHostView>
          <DropdownMenuPopup expanded={expanded} onDismissRequest={dismiss} properties={{ clippingEnabled: false }} modifiers={[verticalScroll()]}>
            {groups.map((g, gi) => (
              <Fragment key={g.key}>
                {gi > 0 ? <Spacer modifiers={[height(2)]} /> : null}
                <DropdownMenuGroup shapes={{ index: gi, count: groups.length }}>
                  {g.actions.map((a, i) =>
                    a.state != null ? (
                      <SelectableDropdownMenuItem key={a.id ?? a.title} selected={a.state === 'on'} enabled={!a.attributes?.disabled} shapes={{ index: i, count: g.actions.length }} onClick={() => pick(a)}>
                        <SelectableDropdownMenuItem.Text>
                          <ComposeText>{a.title}</ComposeText>
                        </SelectableDropdownMenuItem.Text>
                        <SelectableDropdownMenuItem.SelectedLeadingIcon>
                          <Icon source={CHECK_ICON} size={20} />
                        </SelectableDropdownMenuItem.SelectedLeadingIcon>
                      </SelectableDropdownMenuItem>
                    ) : (
                      <DropdownMenuItem key={a.id ?? a.title} enabled={!a.attributes?.disabled} shape={{ index: i, count: g.actions.length }} onClick={() => pick(a)}>
                        <DropdownMenuItem.Text>
                          <ComposeText>{a.title}</ComposeText>
                        </DropdownMenuItem.Text>
                      </DropdownMenuItem>
                    ),
                  )}
                </DropdownMenuGroup>
              </Fragment>
            ))}
          </DropdownMenuPopup>
        </Box>
      </Host>
    </View>
  )
}
