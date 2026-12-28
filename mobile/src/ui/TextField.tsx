// TextField adapted from HeroUI Native's TextField + Label + Input + Description + FieldError
// (Apache-2.0, see design/HEROUI-NOTICE.md). HeroUI builds a field from those child parts; here they are props.

import { Text, TextInput, View, type TextInputProps, type ViewProps } from 'nitro-ui-renderer'
import { shadows, useColors, useScheme } from '../design/colors'
import { disabledOpacity } from '../design/tokens'
import { input, inputVariants, textField, type InputVariant } from '../design/variants'

export type TextFieldProps = {
  label?: string
  /** Help text under the input. Hidden while an error shows. */
  description?: string
  /** Shown under the input, in red, when isInvalid is true. */
  errorMessage?: string
  placeholder?: string
  defaultValue?: string
  /** Called with the full text after every edit. */
  onChangeText?: (text: string) => void
  variant?: InputVariant
  isInvalid?: boolean
  isDisabled?: boolean
  isRequired?: boolean
  multiline?: boolean
  ref?: TextInputProps['ref']
  layout?: ViewProps['layout']
}

export function TextField(props: TextFieldProps) {
  const { label, description, errorMessage, placeholder, defaultValue, onChangeText, variant = 'primary', isInvalid = false, isDisabled = false, isRequired = false, multiline, ref, layout } = props
  const colors = useColors()
  const scheme = useScheme()
  const look = inputVariants[variant]
  const showError = isInvalid && errorMessage !== undefined

  return (
    <View
      isUserInteractionEnabled={!isDisabled}
      style={{ opacity: isDisabled ? disabledOpacity : 1 }}
      layout={{ gap: textField.gap, ...layout }}
    >
      {label !== undefined && (
        <View layout={{ flexDirection: 'row', gap: 2, paddingHorizontal: textField.textInset }}>
          <Text
            fontSize={textField.label.fontSize}
            lineHeight={textField.label.lineHeight}
            fontWeight={textField.label.fontWeight}
            color={colors[isInvalid ? 'danger' : textField.label.color]}
          >
            {label}
          </Text>
          {isRequired && (
            <Text fontSize={textField.label.fontSize} lineHeight={textField.label.lineHeight} color={colors[textField.requiredMark.color]}>*</Text>
          )}
        </View>
      )}
      <View
        style={{
          background: colors[look.background],
          borderColor: colors[isInvalid ? input.invalidBorder : input.border],
          cornerRadius: input.cornerRadius,
          boxShadow: look.hasShadow ? shadows(scheme).field : undefined,
        }}
        layout={{ borderWidth: input.borderWidth, paddingHorizontal: input.paddingHorizontal, minHeight: input.minHeight, justifyContent: 'center' }}
      >
        <TextInput
          ref={ref}
          multiline={multiline}
          placeholder={placeholder}
          defaultValue={defaultValue}
          onTextChanged={onChangeText ? (change) => onChangeText(change.text) : undefined}
          layout={{ height: multiline ? 120 : input.minHeight - input.borderWidth * 2 }}
        />
      </View>
      {showError ? (
        <Text fontSize={textField.error.fontSize} lineHeight={textField.error.lineHeight} color={colors[textField.error.color]} layout={{ paddingHorizontal: textField.textInset }}>
          {errorMessage}
        </Text>
      ) : description !== undefined ? (
        <Text fontSize={textField.description.fontSize} lineHeight={textField.description.lineHeight} color={colors[textField.description.color]} layout={{ paddingHorizontal: textField.textInset }}>
          {description}
        </Text>
      ) : null}
    </View>
  )
}
