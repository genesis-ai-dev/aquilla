// The eye button at the end of a password field (sign-in): hidden by default, a tap shows the letters. The same
// icons and words as the laptop's RevealableInput (src/components/ui/revealable-input.tsx).

import type { IconName } from './icons'

export type Reveal = { icon: IconName; label: string; kind: 'password' | 'password-shown' }

/** What the eye button shows and says, and how the field draws its letters, while they are shown or hidden. */
export function reveal(shown: boolean): Reveal {
  return shown ? { icon: 'eye-off', label: 'Hide password', kind: 'password-shown' } : { icon: 'eye', label: 'Show password', kind: 'password' }
}
