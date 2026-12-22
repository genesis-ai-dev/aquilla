// Variant and size data adapted from HeroUI Native (Apache-2.0, see HEROUI-NOTICE.md), from src/styles/components/*.css
// and the components' *.styles.ts. Sizes come from tokens.ts; colours are role names looked up in colors.ts.

import { fontSize, fontWeight, lineHeight, radius, space } from './tokens'
import type { ThemeColors } from './colors'

type Role = keyof ThemeColors

// ---------- Button (button.css) ----------

export type ButtonVariant = 'primary' | 'secondary' | 'tertiary' | 'outline' | 'ghost' | 'danger' | 'danger-soft'
export type ButtonSize = 'sm' | 'md' | 'lg'

/** Fill, label colour and border per variant. `undefined` fill = transparent. */
export const buttonVariants: Record<ButtonVariant, { background?: Role; label: Role; border?: Role }> = {
  primary: { background: 'accent', label: 'accentForeground' },
  secondary: { background: 'default', label: 'accentSoftForeground' },
  tertiary: { background: 'default', label: 'defaultForeground' },
  outline: { label: 'defaultForeground', border: 'border' },
  ghost: { label: 'defaultForeground' },
  danger: { background: 'danger', label: 'dangerForeground' },
  'danger-soft': { background: 'dangerSoft', label: 'dangerSoftForeground' },
}

export const buttonSizes: Record<ButtonSize, { height: number; paddingHorizontal: number; gap: number; cornerRadius: number; fontSize: number; lineHeight: number }> = {
  sm: { height: space(10), paddingHorizontal: space(3.5), gap: space(1.5), cornerRadius: radius['3xl'], fontSize: fontSize.sm, lineHeight: lineHeight.sm },
  md: { height: space(12), paddingHorizontal: space(4), gap: space(2), cornerRadius: radius['3xl'], fontSize: fontSize.base, lineHeight: lineHeight.base },
  lg: { height: space(14), paddingHorizontal: space(5), gap: space(2.5), cornerRadius: radius['4xl'], fontSize: fontSize.lg, lineHeight: lineHeight.lg },
}

export const buttonLabelWeight = fontWeight.medium

// ---------- Card (surface.css + card.css): Card is a Surface with a label and description ----------

export type CardVariant = 'default' | 'secondary' | 'tertiary' | 'transparent'

export const cardVariants: Record<CardVariant, { background?: Role; hasShadow: boolean }> = {
  default: { background: 'surface', hasShadow: true },
  secondary: { background: 'surfaceSecondary', hasShadow: true },
  tertiary: { background: 'surfaceTertiary', hasShadow: true },
  transparent: { hasShadow: false },
}

export const card = {
  padding: space(4),
  cornerRadius: radius['3xl'],
  label: { fontSize: fontSize.lg, lineHeight: lineHeight.lg, fontWeight: fontWeight.medium, color: 'foreground' as Role },
  description: { fontSize: fontSize.base, lineHeight: lineHeight.base, color: 'muted' as Role },
}

// ---------- TextField / Input (input.css, text-field.css) ----------

export type InputVariant = 'primary' | 'secondary'

export const inputVariants: Record<InputVariant, { background: Role; hasShadow: boolean }> = {
  primary: { background: 'field', hasShadow: true },
  secondary: { background: 'default', hasShadow: false },
}

export const input = {
  minHeight: space(12),
  paddingHorizontal: space(3),
  cornerRadius: radius.field,
  // HeroUI's Android input draws a 1.5pt border: transparent at rest, accent when focused, danger when invalid.
  // Aquilla shows the line colour at rest so a field is visible on a white card.
  borderWidth: 1.5,
  border: 'fieldBorder' as Role,
  invalidBorder: 'danger' as Role,
  focusBorder: 'focus' as Role,
}

/** A field's label, help text and error (label.css, description.css, field-error.css). */
export const textField = {
  /** Gap between label, input and help text. */
  gap: space(1.5),
  /** Label and help text sit slightly in from the input's edge. */
  textInset: space(1.5),
  label: { fontSize: fontSize.base, lineHeight: lineHeight.base, fontWeight: fontWeight.medium, color: 'foreground' as Role },
  requiredMark: { color: 'danger' as Role },
  description: { fontSize: fontSize.sm, lineHeight: lineHeight.sm, color: 'muted' as Role },
  error: { fontSize: fontSize.sm, lineHeight: lineHeight.sm, color: 'danger' as Role },
}

// ---------- Switch (switch.css, switch.animation.ts) ----------

export const switchSize = {
  width: 48,
  height: 24,
  thumbWidth: 28,
  thumbHeight: 20,
  thumbInset: 2,
  cornerRadius: radius.full,
  // Track: default colour when off, accent when on. Thumb: white when off, accent-foreground when on.
  trackOff: 'track' as Role,
  trackOn: 'accent' as Role,
  thumbOff: 'thumb' as Role,
  thumbOn: 'accentForeground' as Role,
  /** The whole switch shrinks slightly while pressed. */
  pressedScale: 0.96,
}

// ---------- Chip sizes (chip.css). Data only: Aquilla doesn't use pills, so there is no Chip component. ----------

export type ChipSize = 'sm' | 'md' | 'lg'

export const chipSizes: Record<ChipSize, { paddingHorizontal: number; paddingVertical: number; cornerRadius: number; gap: number; fontSize: number; lineHeight: number }> = {
  sm: { paddingHorizontal: space(2), paddingVertical: space(0.5), cornerRadius: radius.xl, gap: space(1), fontSize: fontSize.xs, lineHeight: lineHeight.xs },
  md: { paddingHorizontal: space(3), paddingVertical: space(1), cornerRadius: radius['2xl'], gap: space(1), fontSize: fontSize.sm, lineHeight: lineHeight.sm },
  lg: { paddingHorizontal: space(4), paddingVertical: space(1.5), cornerRadius: radius['3xl'], gap: space(1), fontSize: fontSize.base, lineHeight: lineHeight.base },
}

/** Chip colour states (HeroUI "color" prop) mapped to roles, for any small status marker that needs them. */
export const chipColors = {
  accent: { strong: 'accent', soft: 'accentSoft', softLabel: 'accentSoftForeground' },
  default: { strong: 'default', soft: 'default', softLabel: 'defaultForeground' },
  success: { strong: 'success', soft: 'successSoft', softLabel: 'successSoftForeground' },
  warning: { strong: 'warning', soft: 'warningSoft', softLabel: 'warningSoftForeground' },
  danger: { strong: 'danger', soft: 'dangerSoft', softLabel: 'dangerSoftForeground' },
} as const satisfies Record<string, { strong: Role; soft: Role; softLabel: Role }>

// ---------- Dialog (dialog.css) ----------

export const dialog = {
  /** Space between the dialog and the screen edges. */
  screenPadding: space(5),
  padding: space(5),
  cornerRadius: radius['3xl'],
  background: 'overlay' as Role,
  backdrop: 'backdrop' as Role,
  label: { fontSize: fontSize.lg, lineHeight: lineHeight.lg, fontWeight: fontWeight.medium, color: 'foreground' as Role },
  description: { fontSize: fontSize.base, lineHeight: lineHeight.base, color: 'muted' as Role },
}

// ---------- Bottom sheet (bottom-sheet.css) ----------

export const bottomSheet = {
  paddingHorizontal: space(5),
  paddingTop: space(5),
  /** Top padding when a grabber is drawn over the content. */
  paddingTopWithGrabber: space(8),
  paddingBottom: space(5),
  background: 'sheet' as Role,
  label: { fontSize: fontSize.lg, lineHeight: lineHeight.lg, fontWeight: fontWeight.medium, color: 'foreground' as Role },
  description: { fontSize: fontSize.base, lineHeight: lineHeight.base, color: 'muted' as Role },
}

// ---------- Text presets (text.css) ----------

export type TextType = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'body' | 'body-sm' | 'body-xs' | 'code'

type Weight = (typeof fontWeight)[keyof typeof fontWeight]

export const textTypes: Record<TextType, { fontSize: number; lineHeight: number; fontWeight: Weight }> = {
  h1: { fontSize: fontSize['4xl'], lineHeight: lineHeight['4xl'], fontWeight: fontWeight.semibold },
  h2: { fontSize: fontSize['3xl'], lineHeight: lineHeight['3xl'], fontWeight: fontWeight.semibold },
  h3: { fontSize: fontSize['2xl'], lineHeight: lineHeight['2xl'], fontWeight: fontWeight.semibold },
  h4: { fontSize: fontSize.xl, lineHeight: lineHeight.xl, fontWeight: fontWeight.semibold },
  h5: { fontSize: fontSize.lg, lineHeight: lineHeight.lg, fontWeight: fontWeight.semibold },
  h6: { fontSize: fontSize.base, lineHeight: lineHeight.base, fontWeight: fontWeight.semibold },
  body: { fontSize: fontSize.base, lineHeight: space(7), fontWeight: fontWeight.normal },
  'body-sm': { fontSize: fontSize.sm, lineHeight: space(6), fontWeight: fontWeight.normal },
  'body-xs': { fontSize: fontSize.xs, lineHeight: space(5), fontWeight: fontWeight.normal },
  code: { fontSize: fontSize.sm, lineHeight: lineHeight.sm, fontWeight: fontWeight.normal },
}

/** The grey box behind `code` text. */
export const codeBox = { background: 'default' as Role, cornerRadius: radius.md, paddingHorizontal: space(1.5), paddingVertical: space(0.5) }
