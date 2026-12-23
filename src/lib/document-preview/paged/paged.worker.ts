/// <reference lib="webworker" />

// The paged IDML preview's worker: one package, read once and kept for as long
// as the preview is open, so an edit costs one paragraph and not the file.

import { servePagedPreview, type PagedWorkerPort } from "./worker-host"

servePagedPreview(self as unknown as PagedWorkerPort)
