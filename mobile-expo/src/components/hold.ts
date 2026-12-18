import type { AccessibilityActionEvent } from 'react-native'

/**
 * A row's menu that opens on a long press (q302) also opens for TalkBack and VoiceOver, as a named action
 * ("Options") on the row; spread it next to `onLongPress`.
 */
export function holdMenu(open: () => void) {
  return {
    accessibilityActions: [{ name: 'longpress', label: 'Options' }],
    onAccessibilityAction: (e: AccessibilityActionEvent) => {
      if (e.nativeEvent.actionName === 'longpress') open()
    },
  }
}
