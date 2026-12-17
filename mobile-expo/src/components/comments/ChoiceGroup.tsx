// "Pick one" inside a sheet (filters, sort): a labelled group of HeroUI radios, one per row, aligned on the right.

import { ListGroup, Radio, RadioGroup, Separator } from 'heroui-native'
import { Text, View } from 'react-native'
import { GroupLabel } from '../rows'

export function ChoiceGroup<K extends string>({ label, value, options, onChange }: { label: string; value: K; options: [K, string][]; onChange: (k: K) => void }) {
  return (
    <View className="gap-1.5">
      <GroupLabel>{label}</GroupLabel>
      <ListGroup>
        <RadioGroup value={value} onValueChange={(v) => onChange(v as K)} className="gap-0 px-4 py-1">
          {options.map(([k, words], i) => (
            <View key={k}>
              {i > 0 ? <Separator /> : null}
              <RadioGroup.Item value={k} className="min-h-12 py-3">
                <Text className="flex-1 font-sans text-base leading-6 text-foreground">{words}</Text>
                <Radio />
              </RadioGroup.Item>
            </View>
          ))}
        </RadioGroup>
      </ListGroup>
    </View>
  )
}
