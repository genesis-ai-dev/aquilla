// The audio pieces' colours. Most come from the theme (HeroUI roles in global.css); the few the theme has no role for
// are the laptop's recorder and timeline colours, as the NitroUI app used them (its screens/audio/parts.tsx DESK):
// a generated voice violet, the source recording blue. A recorded take is plum, Aquilla's audio colour (Sam, Dec 15:
// the NitroUI look; it was the laptop's green). The native views take '#RRGGBB'.

import { useUniwind } from 'uniwind'

const LIGHT = {
  take: '#B55A98',
  takeInk: '#984780',
  takeWash: '#F4E7EF',
  takeEdge: '#DBB8CE',
  ai: '#8E51FF',
  aiWash: '#F1EAFF',
  aiEdge: '#D8C6FF',
  rec: '#E53935',
  head: '#1C2433',
  // the timeline canvas (modules/aquilla-audio TimelineCanvas)
  text: '#1D2430',
  sub: '#6B7280',
  line: '#E3E6EA',
  panel: '#FFFFFF',
  band: '#FAFAFB',
  chipEdge: '#DFE3E8',
  chipSub: '#8A929C',
  takeBody: '#EBCFE0',
  takeEdgeTl: '#C27FAE',
  takeStrip: '#B9689F',
  aiBody: '#E4D8FF',
  aiEdgeTl: '#B79BFF',
  aiStrip: '#9F7AFF',
  aiWave: '#6E3FE0',
  srcBody: '#CFE7F7',
  srcEdge: '#7DB8E3',
  srcWave: '#0E9BD6',
  linesDot: '#8EC3EA',
  filmDot: '#43464E',
  empty: '#B8BFC8',
  onHead: '#FFFFFF',
  red: '#E53935',
  amber: '#D97706',
}

export type AudioColors = typeof LIGHT

const DARK: AudioColors = {
  take: '#D389BA',
  takeInk: '#D389BA',
  takeWash: '#2E1B29',
  takeEdge: '#6B3D5D',
  ai: '#AE97FF',
  aiWash: '#251E3D',
  aiEdge: '#4B3D80',
  rec: '#EF5350',
  head: '#E8EDF5',
  text: '#E8EDF5',
  sub: '#8C98AE',
  line: '#283245',
  panel: '#161D28',
  band: '#1B2432',
  chipEdge: '#2A3446',
  chipSub: '#8C98AE',
  takeBody: '#4A2A40',
  takeEdgeTl: '#9C5A86',
  takeStrip: '#86507A',
  aiBody: '#332A57',
  aiEdgeTl: '#6A55B8',
  aiStrip: '#5C47A8',
  aiWave: '#C7B6FF',
  srcBody: '#173248',
  srcEdge: '#2F6A99',
  srcWave: '#78C6FF',
  linesDot: '#4F86B5',
  filmDot: '#8C98AE',
  empty: '#4A5568',
  onHead: '#0C1118',
  red: '#EF5350',
  amber: '#F0A93B',
}

export function useAudioColors(): AudioColors {
  const { theme } = useUniwind()
  return theme === 'dark' ? DARK : LIGHT
}

export function audioColorsFor(dark: boolean): AudioColors {
  return dark ? DARK : LIGHT
}
