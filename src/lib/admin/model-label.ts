/** The model id without its provider, unless that would make two models look alike. */
export function shortModelLabel(id: string, all: string[]): string {
  const short = id.slice(id.lastIndexOf("/") + 1)
  const clashes = all.filter((m) => m.slice(m.lastIndexOf("/") + 1) === short).length > 1
  return clashes ? id : short
}
