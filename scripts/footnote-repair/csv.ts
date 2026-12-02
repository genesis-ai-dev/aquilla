/** Excel-style CSV (quote when the field contains a comma, quote, or newline). */

export function formatCsv(columns: readonly string[], rows: Array<Record<string, string>>): string {
  const lines = [columns.map(escapeField).join(",")]
  for (const row of rows) lines.push(columns.map((col) => escapeField(row[col] ?? "")).join(","))
  return lines.join("\n") + "\n"
}

function escapeField(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replaceAll('"', '""')}"`
  return value
}

export function parseCsv(text: string): Array<Record<string, string>> {
  const rows = parseRows(text)
  if (rows.length === 0) return []
  const header = rows[0]!
  const out: Array<Record<string, string>> = []
  for (const row of rows.slice(1)) {
    if (row.length === 1 && row[0] === "") continue
    const rec: Record<string, string> = {}
    header.forEach((name, i) => {
      rec[name] = row[i] ?? ""
    })
    out.push(rec)
  }
  return out
}

function parseRows(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let i = 0
  let quoted = false
  const src = text.replace(/^\uFEFF/, "")
  while (i < src.length) {
    const ch = src[i]!
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        quoted = false
        i += 1
        continue
      }
      field += ch
      i += 1
      continue
    }
    if (ch === '"') {
      quoted = true
      i += 1
      continue
    }
    if (ch === ",") {
      row.push(field)
      field = ""
      i += 1
      continue
    }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ""
      i += 1
      continue
    }
    field += ch
    i += 1
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}
