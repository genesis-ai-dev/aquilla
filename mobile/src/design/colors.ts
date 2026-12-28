// Colour roles adapted from HeroUI Native (Apache-2.0, see HEROUI-NOTICE.md), filled with Aquilla's palette.
//
// HeroUI's role names are kept so its variants read the same. Every value is an Aquilla colour: the brand and
// state colours, plus surfaces, text and lines from the phone prototype (_scratch-keep/phone-app/src/app.css).
// "Soft" fills that Aquilla has no swatch for are the strong colour at low alpha, as HeroUI does it.

import { createContext, useContext, useSyncExternalStore } from 'react'
import { resolveScheme, themeMode } from './theme'
import { Application, useColorScheme, type BoxShadow } from 'nitro-ui-renderer'

export type { ColorScheme } from './theme'
import type { ColorScheme } from './theme'
export { resolveScheme, themeMode, type ThemeChoice } from './theme'

const light = {
  // Page and text
  background: '#EBEFF6', // mist
  foreground: '#16203A', // ink
  foregroundSecondary: '#46536C', // slate
  muted: '#647089', // quiet

  // Cards and other resting surfaces
  surface: '#FFFFFF', // paper
  surfaceSecondary: '#F1F5FC', // wash
  surfaceTertiary: '#DFE5EF', // chip

  // Dialogs (overlay), bottom sheets (sheet) and the dimmed page behind them (backdrop)
  overlay: '#FFFFFF',
  sheet: '#F2F5FA',
  backdrop: 'rgba(12,17,24,0.34)',

  // Neutral buttons and controls
  default: '#DFE5EF', // chip
  defaultForeground: '#16203A',

  // Brand blue (HeroUI "accent", also called primary)
  accent: '#0E6EAC',
  accentForeground: '#FFFFFF', // on-blue
  accentSoft: '#E1F1FF', // tint
  accentSoftForeground: '#0E6EAC',

  // Status: success = validated, warning = pending, danger = danger
  success: '#11804A',
  successForeground: '#FFFFFF',
  successSoft: '#9FD9B8',
  successSoftForeground: '#16203A',
  warning: '#A15F00',
  warningForeground: '#FFFFFF',
  warningSoft: 'rgba(161,95,0,0.15)',
  warningSoftForeground: '#A15F00',
  danger: '#C4312F',
  dangerForeground: '#FFFFFF',
  dangerSoft: 'rgba(196,49,47,0.12)',
  dangerSoftForeground: '#C4312F',

  // Aquilla-only roles (HeroUI has none): AI work and audio
  ai: '#6A44CF',
  aiForeground: '#FFFFFF',
  aiSoft: '#CBBCF5',
  audio: '#984780', // plum
  audioForeground: '#FFFFFF',
  audioSoft: '#DBB8CE',

  // Form fields
  field: '#FFFFFF',
  fieldForeground: '#16203A',
  fieldPlaceholder: '#647089',
  fieldBorder: '#DCE3EE',

  // Lines and focus
  border: '#DCE3EE', // line
  separator: '#D5DCE8', // track
  focus: '#0E6EAC',
  link: '#0E6EAC',

  // Switch track when off
  track: '#D5DCE8',
  thumb: '#FFFFFF',
}

export type ThemeColors = typeof light

const dark: ThemeColors = {
  background: '#0C1118',
  foreground: '#E8EDF5',
  foregroundSecondary: '#B3BED0',
  muted: '#8C98AE',

  surface: '#161D28',
  surfaceSecondary: '#1B2432',
  surfaceTertiary: '#222C3B',

  overlay: '#161D28',
  sheet: '#121924',
  backdrop: 'rgba(0,0,0,0.5)',

  default: '#222C3B',
  defaultForeground: '#E8EDF5',

  accent: '#92BDE2',
  accentForeground: '#0C1118',
  accentSoft: '#1B354B',
  accentSoftForeground: '#92BDE2',

  success: '#4FC78A',
  successForeground: '#0C1118',
  successSoft: '#2C6A49',
  successSoftForeground: '#E8EDF5',
  warning: '#E7AA45',
  warningForeground: '#0C1118',
  warningSoft: 'rgba(231,170,69,0.16)',
  warningSoftForeground: '#E7AA45',
  danger: '#F27A74',
  dangerForeground: '#0C1118',
  dangerSoft: 'rgba(242,122,116,0.16)',
  dangerSoftForeground: '#F27A74',

  ai: '#AE97FF',
  aiForeground: '#0C1118',
  aiSoft: '#4A3C80',
  audio: '#D389BA',
  audioForeground: '#0C1118',
  audioSoft: '#634057',

  field: '#161D28',
  fieldForeground: '#E8EDF5',
  fieldPlaceholder: '#8C98AE',
  fieldBorder: '#283245',

  border: '#283245',
  separator: '#2A3446',
  focus: '#92BDE2',
  link: '#92BDE2',

  track: '#2A3446',
  thumb: '#E8EDF5',
}

export const colors: Record<ColorScheme, ThemeColors> = { light, dark }

// Shadows from the phone prototype (--sh-card, --sh-float). Android draws shadows only on API 31+ and throws
// below that, so they're empty there.
const cardShadow: Record<ColorScheme, BoxShadow[]> = {
  light: [
    { offsetX: 0, offsetY: 1, blurRadius: 2, color: 'rgba(22,32,58,0.05)' },
    { offsetX: 0, offsetY: 10, blurRadius: 28, spreadDistance: -14, color: 'rgba(22,32,58,0.22)' },
  ],
  dark: [
    { offsetX: 0, offsetY: 1, blurRadius: 0, color: 'rgba(255,255,255,0.03)', inset: true },
    { offsetX: 0, offsetY: 10, blurRadius: 28, spreadDistance: -14, color: 'rgba(0,0,0,0.7)' },
  ],
}
const floatShadow: Record<ColorScheme, BoxShadow[]> = {
  light: [
    { offsetX: 0, offsetY: 2, blurRadius: 6, color: 'rgba(22,32,58,0.08)' },
    { offsetX: 0, offsetY: 18, blurRadius: 40, spreadDistance: -12, color: 'rgba(22,32,58,0.30)' },
  ],
  dark: [
    { offsetX: 0, offsetY: 1, blurRadius: 0, color: 'rgba(255,255,255,0.06)', inset: true },
    { offsetX: 0, offsetY: 18, blurRadius: 40, spreadDistance: -12, color: 'rgba(0,0,0,0.8)' },
  ],
}

/** Shadows by HeroUI's names: surface (cards), overlay (dialogs, sheets), field (inputs, switch thumb). */
export function shadows(scheme: ColorScheme) {
  if (!Application.supportsShadows) return { surface: undefined, overlay: undefined, field: undefined }
  return { surface: cardShadow[scheme], overlay: floatShadow[scheme], field: cardShadow[scheme].slice(0, 1) }
}

/**
 * Forces light or dark for everything inside it (the gallery shows both side by side).
 * Without it, components follow the phone's setting.
 */
export const ColorSchemeOverride = createContext<ColorScheme | undefined>(undefined)

// ------------------------------------------------------------------ Theme in Preferences (Dec 14)
// Preferences → Theme (Follow the phone, Light, Dark) was stored but nothing read it, so "Dark" changed nothing.
// The choice is set here from the preference (app/state.tsx) and every colour goes through useScheme.

/** The colour scheme in use: an override from ColorSchemeOverride, else the app's Theme choice, else the phone's. */
export function useScheme(): ColorScheme {
  const system = useColorScheme()
  const choice = useSyncExternalStore(themeMode.subscribe, themeMode.get)
  return useContext(ColorSchemeOverride) ?? resolveScheme(choice, system)
}

/** The current theme's colours. */
export function useColors(): ThemeColors {
  return colors[useScheme()]
}
