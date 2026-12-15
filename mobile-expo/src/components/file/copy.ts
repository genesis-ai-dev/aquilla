// Copy (q270): puts the lines' source or translation on the clipboard and says so at the bottom.

import * as Clipboard from 'expo-clipboard'
import { passageText } from '../../data/export'
import type { Line } from '../../data/types'
import { notify } from '../toast'

export function copyLines(lines: Line[], half: 'source' | 'target') {
  const text = passageText(lines, half)
  if (text === '') {
    notify(half === 'target' ? (lines.length === 1 ? 'This line has no translation yet.' : 'These lines have no translation yet.') : 'Nothing to copy.')
    return
  }
  const copied = lines.filter((l) => l[half].trim() !== '').length
  Clipboard.setStringAsync(text).then(
    () => notify(copied === 1 ? 'Copied' : `Copied ${copied} lines`),
    () => notify('Couldn’t reach the phone’s clipboard.'),
  )
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
