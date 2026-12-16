// The website's CellData (src/hooks/useCells.ts) for the phone's typecheck. The website's exporters and parsers import
// the type from that hook file, which also pulls React, IndexedDB and the website's stores into the program; tsconfig
// points `@/hooks/useCells` here instead. Only the type is used (Metro erases type imports), so nothing runs from it.
// The fields Export's More formats fills (data/exportMore.ts) are named; the rest stay open.
export interface CellData {
  id: string
  fileId: string
  original: string
  originalHtml?: string
  translated: string
  translatedHtml?: string
  context: string
  group: string
  type: string
  status: 'empty' | 'unvalidated' | 'validated'
  startTime?: number
  endTime?: number
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  metadata?: Record<string, any>
  paragraphStart?: boolean
  hidden?: boolean
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  attachments?: Record<string, any>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [field: string]: any
}
