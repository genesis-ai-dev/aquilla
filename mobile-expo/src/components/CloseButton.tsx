// The one X button (meeting Dec 14: "a CloseButton component for every X"). HeroUI's CloseButton with Aquilla's
// label for screen readers; every sheet, dialog and card that closes uses this.

import { CloseButton as HeroCloseButton } from 'heroui-native'
import type { ComponentProps } from 'react'

export function CloseButton(props: ComponentProps<typeof HeroCloseButton>) {
  return <HeroCloseButton accessibilityLabel="Close" {...props} />
}
