// "Pick one" inside a sheet (filters, sort): a labelled group, one row per choice, a checkmark on the chosen one (q296).

import { View } from 'react-native'
import { CheckList } from '../choice'
import { GroupLabel } from '../rows'

export function ChoiceGroup<K extends string>({ label, value, options, onChange }: { label: string; value: K; options: [K, string][]; onChange: (k: K) => void }) {
  return (
    <View className="gap-1.5">
      <GroupLabel>{label}</GroupLabel>
      <CheckList value={value} options={options.map(([key, words]) => ({ key, label: words }))} onChange={onChange} />
    </View>
  )
}
