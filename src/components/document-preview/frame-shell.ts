// The empty page a document preview is drawn into (DocumentPreviewFrame,
// PagedIdmlPreview).

// The frame asks no server for anything. A file's own styles can name a URL
// (a background, a font), and fetching it would tell that server someone
// opened the file; the policy lets the page use only what the renderer inlined
// (data: URLs) or holds in memory (blob: URLs). An organization's fonts reach
// the paged preview as bytes in memory, not as a URL, so they need nothing here.
const POLICY = "default-src 'none'; img-src data: blob:; media-src data: blob:; font-src data: blob:; style-src 'unsafe-inline'"

export const PREVIEW_FRAME_SHELL = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><style>
html,body{margin:0}
body{background:#e4e4e7;color:#000;overflow:auto}
.docx-wrapper{background:transparent!important;padding:12px!important}
.docx-wrapper>section.docx{margin-bottom:12px!important}
</style></head><body></body></html>`
