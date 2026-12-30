/** The licences a publisher can choose. A link with none of these says nothing about a licence. */
export const LICENCES = {
  cc0: { name: "CC0 1.0", url: "https://creativecommons.org/publicdomain/zero/1.0/" },
  "cc-by": { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
  "cc-by-sa": { name: "CC BY-SA 4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/" },
  "cc-by-nc-nd": { name: "CC BY-NC-ND 4.0", url: "https://creativecommons.org/licenses/by-nc-nd/4.0/" },
} as const

export type LicenceId = keyof typeof LICENCES
export const LICENCE_IDS = Object.keys(LICENCES) as LicenceId[]
