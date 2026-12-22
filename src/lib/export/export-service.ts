// Delivery half of export: hand a finished Blob to the browser as a download.
// Every client-side format builds its own bytes (see src/lib/export/exporters/*
// and the per-format branches in ExportDialog) and ends here; server-rendered
// USFM is downloaded by the server and never passes through this module.

import posthog from "@/lib/posthog"

export function downloadBlob(blob: Blob, filename: string, analytics?: ReturnType<typeof posthog.scope>): void {
  const extension = filename.split(".").pop() ?? "unknown"
  // An async caller must supply the lease captured when its export began.
  // Unowned downloads still work, but cannot borrow the current identity.
  analytics?.capture("file exported", { filename, file_type: extension })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
